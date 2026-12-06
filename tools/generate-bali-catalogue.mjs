#!/usr/bin/env node
/**
 * Builds the Bali Satu Data public CCTV fallback catalogue.
 *
 *   node tools/generate-bali-catalogue.mjs
 *
 * balisatudata.baliprov.go.id publishes the province-wide public camera index
 * at /api/v1/report-cctv. The same site's regency KMZ is read here only so
 * each pin can carry its regency/city name; the runtime fetcher refreshes the
 * index and falls back to src/app/api/cctv/bali.generated.ts if the upstream
 * is unavailable.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const API_URL = 'https://balisatudata.baliprov.go.id/api/v1/report-cctv';
const KMZ_URL = 'https://balisatudata.baliprov.go.id/new-kmz/bali-kabupaten.kmz';
const BULELENG_URL = 'https://satudata.bulelengkab.go.id/cctv';
const OUT = fileURLToPath(new URL('../src/app/api/cctv/bali.generated.ts', import.meta.url));
const UA = 'TALOS/1.0 (+https://osirisai.live)';
const BOUNDS = { minLat: -8.95, maxLat: -7.95, minLng: 114.35, maxLng: 115.85 };

async function request(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res;
}

/** Read the first file in a simple zip/KMZ archive with no dependency. */
function unzipFirst(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('KMZ: end of central directory not found');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('KMZ: bad central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const localNameLen = buffer.readUInt16LE(local + 26);
    const localExtraLen = buffer.readUInt16LE(local + 28);
    const start = local + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(start, start + compressedSize);
    const data = method === 8 ? inflateRawSync(compressed) : method === 0 ? compressed : null;
    if (!data) throw new Error(`KMZ: unsupported compression method ${method}`);
    return data.toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('KMZ: empty archive');
}

function parseRegions(kml) {
  const regions = [];
  for (const pm of kml.match(/<Placemark[\s\S]*?<\/Placemark>/g) ?? []) {
    const name = pm.match(/<SimpleData name="NAME_2">([^<]+)<\/SimpleData>/)?.[1];
    if (!name) continue;
    const polygons = [];
    for (const m of pm.matchAll(/<outerBoundaryIs>\s*<LinearRing>\s*<coordinates>([\s\S]*?)<\/coordinates>/g)) {
      const pts = m[1].trim().split(/\s+/).map(tok => {
        const [lng, lat] = tok.split(',').map(Number);
        return [lng, lat];
      }).filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat));
      if (pts.length >= 3) polygons.push(pts);
    }
    regions.push({ name, polygons });
  }
  return regions;
}

function inside(lng, lat, poly) {
  let yes = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) yes = !yes;
  }
  return yes;
}

function planar(lng, lat) {
  return [lng * 111320 * Math.cos((lat * Math.PI) / 180), lat * 111320];
}

function segmentDistanceMeters(lng, lat, a, b) {
  const [px, py] = planar(lng, lat);
  const [ax, ay] = planar(a[0], lat);
  const [bx, by] = planar(b[0], lat);
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function regionFor(regions, lng, lat) {
  for (const r of regions) if (r.polygons.some(poly => inside(lng, lat, poly))) return r.name;
  // Coastal cameras sit just seaward of the land polygons; attach those to the
  // nearest coastline when it is unambiguously close (all current cases < 1 km).
  let best = { name: 'Bali', distance: Infinity };
  for (const r of regions) {
    for (const poly of r.polygons) {
      for (let i = 0; i < poly.length; i++) {
        const d = segmentDistanceMeters(lng, lat, poly[i], poly[(i + 1) % poly.length]);
        if (d < best.distance) best = { name: r.name, distance: d };
      }
    }
  }
  return best.distance <= 2000 ? best.name : 'Bali';
}

function streamKey(row) {
  if (/^[a-z0-9][a-z0-9-]{1,80}$/.test(row?.ch_id ?? '')) return row.ch_id;
  try {
    const id = new URL(row?.streaming_url ?? '').searchParams.get('id') ?? '';
    return /^[a-z0-9][a-z0-9-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Buleleng's official map (satudata.bulelengkab.go.id/cctv) embeds more
 * markers than the province index carries; parse the JS literals directly.
 */
function readBulelengMarkers(html) {
  const block = html.match(/const\s+theDatax\s*=\s*\[([\s\S]*?)\];/);
  if (!block) return [];
  const markers = [];
  for (const m of block[1].matchAll(/\{\s*id:\s*"(\d+)"[\s\S]*?loc:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*,\s*title:\s*"([^"]+)"[\s\S]*?src:\s*"([^"]+)"/g)) {
    const id = Number(m[1]);
    const lat = Number(m[2]);
    const lng = Number(m[3]);
    if (!Number.isInteger(id) || !(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) continue;
    let url;
    try {
      url = new URL(m[5]);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'shinobi.bulelengkab.go.id' || !/\/mp4\/admin\/[A-Za-z0-9]+\/s\.mp4$/.test(url.pathname)) continue;
    markers.push({ id, lat, lng, name: cleanName(m[4], `CCTV Buleleng ${id}`), src: url.toString() });
  }
  return markers;
}

function bulelengMarkersToCameras(markers) {
  return markers.map(m => ({
    id: `bali-buleleng-${m.id}`,
    lat: Math.round(m.lat * 1e6) / 1e6,
    lng: Math.round(m.lng * 1e6) / 1e6,
    name: m.name,
    city: 'Buleleng',
    country: 'Indonesia',
    external_url: m.src,
    stream_url: m.src,
    stream_type: 'mp4',
    source: 'Buleleng Satu Data (Pemkab Buleleng)',
  }));
}

/** Prefer the regency's own row for a stream the province index also carries. */
function mergeBuleleng(cameras, regency) {
  return [...regency, ...cameras.filter(c => !regency.some(r => r.external_url === c.external_url))];
}

function cleanName(value, fallback) {
  return String(value ?? '').replace(/\s+/g, ' ').trim() || fallback;
}

async function playsMp4(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Range: 'bytes=0-63' },
      signal: AbortSignal.timeout(6000),
    });
    if (![200, 206].includes(res.status)) return false;
    const reader = res.body?.getReader();
    if (!reader) return false;
    const first = await reader.read();
    await reader.cancel().catch(() => {});
    return !!first.value?.byteLength;
  } catch {
    return false;
  }
}

async function main() {
  const [apiRes, kmzRes, bulelengRes] = await Promise.all([
    request(API_URL),
    request(KMZ_URL),
    request(BULELENG_URL).catch(() => null),
  ]);
  const body = await apiRes.json();
  const rows = Array.isArray(body?.data) ? body.data : Object.values(body?.data ?? {});
  const regions = parseRegions(unzipFirst(Buffer.from(await kmzRes.arrayBuffer())));
  if (!rows.length) throw new Error('Bali CCTV API returned no cameras');
  if (!regions.length) throw new Error('Bali regency KMZ returned no regions');

  const seen = new Set();
  let cameras = [];
  for (const row of rows) {
    const id = Number(row?.cctv_id);
    const lat = Number(row?.lat);
    const lng = Number(row?.lng);
    const key = streamKey(row);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    if (!(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) continue;
    let viewer;
    try {
      viewer = new URL(row.streaming_url);
    } catch {
      continue;
    }
    const transcodePlayer = viewer.protocol === 'https:' && viewer.hostname === 'transcode.baliprov.go.id' && viewer.pathname === '/cctv-player.html';
    const bulelengMp4 = viewer.protocol === 'https:' && viewer.hostname === 'shinobi.bulelengkab.go.id' && /\/mp4\/admin\/[A-Za-z0-9]+\/s\.mp4$/.test(viewer.pathname);
    if (!transcodePlayer && !bulelengMp4) continue;
    if (transcodePlayer && !key) continue;
    seen.add(id);
    cameras.push({
      id: `bali-cctv-${id}`,
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      name: cleanName(row.ch_name, `Bali CCTV ${id}`),
      city: regionFor(regions, lng, lat),
      country: 'Indonesia',
      external_url: viewer.toString(),
      ...(bulelengMp4 ? { stream_url: viewer.toString(), stream_type: 'mp4' } : {}),
      source: bulelengMp4 ? 'Bali Satu Data / Pemkab Buleleng' : 'Bali Satu Data (Pemprov Bali)',
    });
  }
  // Prefer Buleleng's own official map rows over the province index duplicates.
  if (bulelengRes?.ok) {
    const markers = readBulelengMarkers(await bulelengRes.text());
    cameras = mergeBuleleng(cameras, bulelengMarkersToCameras(markers));
  }
  // MP4 rows are only direct streams when the Buleleng media host answers
  // now; otherwise they remain official access markers rather than dead embeds.
  await Promise.all(cameras.map(async cam => {
    if (cam.stream_type === 'mp4' && !(await playsMp4(cam.stream_url))) {
      delete cam.stream_url;
      delete cam.stream_type;
    }
  }));
  cameras.sort((a, b) => Number(a.id.split('-').pop()) - Number(b.id.split('-').pop()));

  const bodyOut = `import type { CctvCamera } from './types';\n\n/**\n * TALOS — Bali Satu Data public CCTV fallback catalogue (GENERATED).\n *\n * Built by tools/generate-bali-catalogue.mjs from the official province-wide\n * public index. Do not edit by hand; run the generator after the upstream\n * catalogue changes. Runtime playback is attached by ./bali only when a\n * camera's transcoded HLS playlist is currently answering.\n */\n\nexport const BALI_SATU_DATA_CAMERAS: CctvCamera[] = ${JSON.stringify(cameras, null, 2)};\n`;
  writeFileSync(OUT, bodyOut);
  const counts = cameras.reduce((acc, c) => ({ ...acc, [c.city]: (acc[c.city] ?? 0) + 1 }), {});
  console.log(`wrote ${cameras.length} Bali CCTV markers`, counts);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

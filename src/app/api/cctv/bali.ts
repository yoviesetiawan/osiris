import { cachedSource } from '@/lib/sourceCache';
import { BALI_SATU_DATA_CAMERAS } from './bali.generated';
import type { CctvCamera } from './types';

/**
 * TALOS — Bali province public CCTV cameras.
 *
 * Bali Satu Data, the provincial government's open-data portal, publishes the
 * geographically distributed public CCTV index at /api/v1/report-cctv. The
 * index covers all nine regencies/cities: Denpasar, Badung, Gianyar, Tabanan,
 * Buleleng, Jembrana, Karangasem, Klungkung and Bangli.
 *
 * Most pins point at the province's official transcode player. Their HLS
 * endpoints are often offline while integration work is underway, so a player
 * is embedded only when its playlist answers now; otherwise the pin remains a
 * one-click link to the official viewer. Buleleng's rows are public MP4 URLs
 * and are carried directly.
 */

const UA = 'TALOS/1.0 (+https://osirisai.live)';
export const API_URL = 'https://balisatudata.baliprov.go.id/api/v1/report-cctv';
export const MAP_URL = 'https://balisatudata.baliprov.go.id/peta-cctv';
export const BULELENG_MAP_URL = 'https://satudata.bulelengkab.go.id/cctv';
const REFRESH_MS = 2 * 60 * 60_000;
const BOUNDS = { minLat: -8.95, maxLat: -7.95, minLng: 114.35, maxLng: 115.85 };

const fallbackCityById = new Map(BALI_SATU_DATA_CAMERAS.map(c => [c.id, c.city]));

/** One row of the public province index (only the fields we read). */
export interface BaliCctvRow {
  cctv_id?: number | string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  ch_id?: string | null;
  ch_name?: string | null;
  streaming_url?: string | null;
}

function cleanName(value: unknown, fallback: string): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim() || fallback;
}

/** The transcode channel id, when this is one of the province player rows. Exported for tests. */
export function transcodeKey(row: BaliCctvRow): string | null {
  if (/^[a-z0-9][a-z0-9-]{1,80}$/.test(row?.ch_id ?? '')) return row.ch_id!;
  try {
    const id = new URL(row?.streaming_url ?? '').searchParams.get('id') ?? '';
    return /^[a-z0-9][a-z0-9-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function viewerUrl(row: BaliCctvRow): { url: string; kind: 'transcode' | 'mp4' } | null {
  try {
    const url = new URL(row?.streaming_url ?? '');
    if (url.protocol === 'https:' && url.hostname === 'transcode.baliprov.go.id' && url.pathname === '/cctv-player.html' && transcodeKey(row)) {
      return { url: url.toString(), kind: 'transcode' };
    }
    if (url.protocol === 'https:' && url.hostname === 'shinobi.bulelengkab.go.id' && /\/mp4\/admin\/[A-Za-z0-9]+\/s\.mp4$/.test(url.pathname)) {
      return { url: url.toString(), kind: 'mp4' };
    }
  } catch { /* invalid upstream row */ }
  return null;
}

/** Map one public index row to a camera marker. Exported for tests. */
export function mapBaliCamera(row: BaliCctvRow): CctvCamera[] {
  const id = Number(row?.cctv_id);
  const lat = Number(row?.lat);
  const lng = Number(row?.lng);
  if (!Number.isInteger(id) || id <= 0) return [];
  if (!(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) return [];
  const viewer = viewerUrl(row);
  if (!viewer) return [];

  const camId = `bali-cctv-${id}`;
  const cam: CctvCamera = {
    id: camId,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    name: cleanName(row.ch_name, `Bali CCTV ${id}`),
    city: fallbackCityById.get(camId) ?? (viewer.kind === 'mp4' ? 'Buleleng' : 'Bali'),
    country: 'Indonesia',
    external_url: viewer.url,
    source: viewer.kind === 'mp4' ? 'Bali Satu Data / Pemkab Buleleng' : 'Bali Satu Data (Pemprov Bali)',
  };
  if (viewer.kind === 'mp4') {
    cam.stream_url = viewer.url;
    cam.stream_type = 'mp4';
  }
  return [cam];
}

/** Rows come back as an object keyed by id on the current API, but accept an array too. Exported for tests. */
export function readBaliRows(body: unknown): BaliCctvRow[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (Array.isArray(data)) return data as BaliCctvRow[];
  if (data && typeof data === 'object') return Object.values(data) as BaliCctvRow[];
  return [];
}

/** One camera embedded in Buleleng Satu Data's public /cctv page. Exported for tests. */
export interface BulelengCctvMarker {
  id: number;
  lat: number;
  lng: number;
  name: string;
  src: string;
}

/**
 * Buleleng publishes its own official map at satudata.bulelengkab.go.id/cctv
 * with more cameras than the province index carries. Its 17 markers are
 * embedded as plain JS literals, so the page is parsed without a browser.
 */
export function readBulelengMarkers(html: string): BulelengCctvMarker[] {
  const block = html.match(/const\s+theDatax\s*=\s*\[([\s\S]*?)\];/);
  if (!block) return [];
  const markers: BulelengCctvMarker[] = [];
  for (const m of block[1].matchAll(/\{\s*id:\s*"(\d+)"[\s\S]*?loc:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*,\s*title:\s*"([^"]+)"[\s\S]*?src:\s*"([^"]+)"/g)) {
    const id = Number(m[1]);
    const lat = Number(m[2]);
    const lng = Number(m[3]);
    if (!Number.isInteger(id) || !(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) continue;
    let url: URL;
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

/** Turn Buleleng's own official markers into camera rows (added after the province rows). */
export function bulelengMarkersToCameras(markers: BulelengCctvMarker[]): CctvCamera[] {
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

/** Prefer the regency's own row for a stream the province index also carries, then append the rest. */
export function mergeBulelengCameras(listed: CctvCamera[], regency: CctvCamera[]): CctvCamera[] {
  const merged = listed.filter(c => !regency.some(r => r.external_url === c.external_url));
  return [...regency, ...merged];
}

async function fetchBulelengCameras(): Promise<CctvCamera[]> {
  try {
    const res = await fetch(BULELENG_MAP_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Buleleng CCTV page HTTP ${res.status}`);
    const markers = readBulelengMarkers(await res.text());
    if (!markers.length) throw new Error('Buleleng CCTV page had no markers');
    return bulelengMarkersToCameras(markers);
  } catch (e) {
    console.warn('[TALOS] Buleleng Satu Data CCTV page unavailable — using province rows only:', e instanceof Error ? e.message : e);
    return [];
  }
}

function playlistFor(cam: CctvCamera): string | null {
  try {
    const id = new URL(cam.external_url ?? '').searchParams.get('id') ?? '';
    return /^[a-z0-9][a-z0-9-]{1,80}$/.test(id)
      ? `https://transcode.baliprov.go.id/cctv/${id}/index.m3u8`
      : null;
  } catch {
    return null;
  }
}

async function playsMp4(url: string): Promise<boolean> {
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

async function plays(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6000) });
    return res.ok && (await res.text()).startsWith('#EXTM3U');
  } catch {
    return false;
  }
}

/**
 * Attach the official iframe player only to transcode rows whose HLS playlist
 * answers now. The marker remains either way, so offline integration work does
 * not erase coverage of the regency.
 */
export async function attachLivePlayers(cams: CctvCamera[], atOnce = 8): Promise<CctvCamera[]> {
  const queue = cams.filter(c => !c.stream_url && c.external_url?.includes('transcode.baliprov.go.id/cctv-player.html'));
  const mp4Queue = cams.filter(c => c.stream_type === 'mp4' && c.stream_url);
  await Promise.all([
    ...Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let cam = queue.shift(); cam; cam = queue.shift()) {
        const playlist = playlistFor(cam);
        if (playlist && await plays(playlist)) {
          cam.stream_url = cam.external_url;
          cam.stream_type = 'iframe';
        }
      }
    }),
    ...Array.from({ length: Math.min(atOnce, mp4Queue.length) }, async () => {
      for (let cam = mp4Queue.shift(); cam; cam = mp4Queue.shift()) {
        if (!(await playsMp4(cam.stream_url!))) {
          delete cam.stream_url;
          delete cam.stream_type;
        }
      }
    }),
  ]);
  return cams;
}

async function loadBaliCameras(): Promise<CctvCamera[]> {
  try {
    const [res, buleleng] = await Promise.all([
      fetch(API_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }),
      fetchBulelengCameras(),
    ]);
    if (!res.ok) throw new Error(`Bali CCTV API HTTP ${res.status}`);
    const seen = new Set<string>();
    const listed = readBaliRows(await res.json())
      .flatMap(mapBaliCamera)
      .filter(c => !seen.has(c.id) && !!seen.add(c.id));
    if (!listed.length) throw new Error('Bali CCTV API returned no usable cameras');
    const cams = await attachLivePlayers(mergeBulelengCameras(listed, buleleng));
    console.log(`[TALOS] Bali cameras: ${cams.length} (${cams.filter(c => c.stream_url).length} playable)`);
    return cams;
  } catch (e) {
    console.warn(`[TALOS] Bali cameras refresh failed — using ${BALI_SATU_DATA_CAMERAS.length} generated markers:`, e instanceof Error ? e.message : e);
    return BALI_SATU_DATA_CAMERAS;
  }
}

export const fetchBaliCameras = cachedSource('bali', loadBaliCameras, REFRESH_MS);

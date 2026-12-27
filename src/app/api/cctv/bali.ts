import { cachedSource } from '@/lib/sourceCache';
import { haversine } from '@/lib/geo';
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
 * and are carried directly. Desa Punggul (Badung) publishes its own public
 * CCTV map-data API with open HLS streams, carried directly as well. Diskominfo
 * Jembrana runs a public CCTV map backed by go2rtc iframe players; its pins
 * replace the matching offline province rows nearby. The Bali Weather webcam
 * on Bukit Jimbaran (Badung) is embedded via its official channel live stream,
 * which the operator also embeds at bali-weather.com/webcam.
 */

const UA = 'TALOS/1.0 (+https://osirisai.live)';
export const API_URL = 'https://balisatudata.baliprov.go.id/api/v1/report-cctv';
export const MAP_URL = 'https://balisatudata.baliprov.go.id/peta-cctv';
export const BULELENG_MAP_URL = 'https://satudata.bulelengkab.go.id/cctv';
export const PUNGGUL_API_URL = 'https://cctv.punggul.desa.id/api/map-data';
export const PUNGGUL_PAGE_URL = 'https://cctv.punggul.desa.id/';
export const JEMBRANA_API_URL = 'https://cctv.jembranakab.go.id/api/cctvs';
export const JEMBRANA_PAGE_URL = 'https://cctv.jembranakab.go.id/';
export const JEMBRANA_PLAYER_URL = 'https://api-cctv.jembranakab.go.id/stream.html';
const REFRESH_MS = 2 * 60 * 60_000;
const BOUNDS = { minLat: -8.95, maxLat: -7.95, minLng: 114.35, maxLng: 115.85 };

/**
 * The Bali Weather webcam sits on Bukit Jimbaran (~170 m ASL) and scans a
 * 160° panorama over South Bali. The operator embeds the same channel live
 * stream at bali-weather.com/webcam, so the pin always resolves to whatever
 * the channel is broadcasting now.
 */
export const BALI_EXTRA_CAMERAS: CctvCamera[] = [
  {
    id: 'bali-jimbaran-weather',
    lat: -8.8271087,
    lng: 115.1570907,
    name: 'Bukit Jimbaran — Bali Weather Panorama',
    city: 'Badung',
    country: 'Indonesia',
    external_url: 'https://bali-weather.com/webcam/',
    stream_url: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCjc3XanPPTV1Ar1ec6ElXTg&autoplay=1&mute=1',
    stream_type: 'iframe',
    source: 'Bali Weather (bali-weather.com)',
  },
];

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

/** One camera row of Desa Punggul's public map-data API (only the fields we read). */
export interface PunggulCctvRow {
  type?: string | null;
  id?: number | string | null;
  name?: string | null;
  location_name?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  status?: string | null;
  is_streaming?: boolean | null;
  hls_url?: string | null;
  public_url?: string | null;
}

/** Rows come back under { cctvs: [...] }; non-camera entries share the list. Exported for tests. */
export function readPunggulRows(body: unknown): PunggulCctvRow[] {
  const data = (body as { cctvs?: unknown } | null)?.cctvs;
  return Array.isArray(data) ? (data as PunggulCctvRow[]) : [];
}

/** Map one Punggul API row to a camera marker. Exported for tests. */
export function mapPunggulCamera(row: PunggulCctvRow): CctvCamera[] {
  if (row?.type !== 'cctv') return [];
  const id = Number(row?.id);
  const lat = Number(row?.latitude);
  const lng = Number(row?.longitude);
  if (!Number.isInteger(id) || id <= 0) return [];
  if (!(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) return [];
  let hls: string | null = null;
  try {
    const url = new URL(row?.hls_url ?? '');
    if (url.protocol === 'https:' && url.hostname === 'stream.punggul.desa.id' && /^\/camera\d+\/index\.m3u8$/.test(url.pathname)) hls = url.toString();
  } catch { /* no usable stream url */ }
  const cam: CctvCamera = {
    id: `bali-punggul-${id}`,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    name: cleanName(row.location_name, cleanName(row.name, `Punggul CCTV ${id}`)),
    city: 'Badung',
    country: 'Indonesia',
    external_url: cleanName(row.public_url, PUNGGUL_PAGE_URL),
    source: 'CCTV Desa Punggul (Pemdes Punggul)',
  };
  if (hls && row.is_streaming === true && row.status === 'online') {
    cam.stream_url = hls;
    cam.stream_type = 'hls';
  }
  return [cam];
}

async function fetchPunggulCameras(): Promise<CctvCamera[]> {
  try {
    const res = await fetch(PUNGGUL_API_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Punggul CCTV API HTTP ${res.status}`);
    const cams = readPunggulRows(await res.json()).flatMap(mapPunggulCamera);
    if (!cams.length) throw new Error('Punggul CCTV API had no usable cameras');
    return cams;
  } catch (e) {
    console.warn('[TALOS] Desa Punggul CCTV API unavailable:', e instanceof Error ? e.message : e);
    return [];
  }
}

/** One camera row of Diskominfo Jembrana's public /api/cctvs (only the fields we read). */
export interface JembranaCctvRow {
  id?: number | string | null;
  name?: string | null;
  description?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  stream_key?: string | null;
}

/** Rows come back as a bare array. Exported for tests. */
export function readJembranaRows(body: unknown): JembranaCctvRow[] {
  return Array.isArray(body) ? (body as JembranaCctvRow[]) : [];
}

/** Map one Jembrana API row to a camera marker. The public go2rtc page is iframe-embeddable. Exported for tests. */
export function mapJembranaCamera(row: JembranaCctvRow): CctvCamera[] {
  const id = Number(row?.id);
  const lat = Number(row?.latitude);
  const lng = Number(row?.longitude);
  const key = cleanName(row?.stream_key, '');
  if (!Number.isInteger(id) || id <= 0) return [];
  if (!(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) return [];
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(key)) return [];
  const player = `${JEMBRANA_PLAYER_URL}?src=${key}`;
  return [{
    id: `bali-jembrana-${id}`,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    name: cleanName(row?.name, `CCTV Jembrana ${id}`),
    city: 'Jembrana',
    country: 'Indonesia',
    external_url: player,
    stream_url: player,
    stream_type: 'iframe',
    source: 'CCTV Diskominfo Jembrana',
  }];
}

/**
 * Diskominfo Jembrana's pins are the live versions of province rows that lost
 * their transcode stream (same physical cameras, slightly different survey
 * coordinates). A live regency pin supersedes any province pin within 2km.
 */
export function mergeJembranaCameras(listed: CctvCamera[], regency: CctvCamera[]): CctvCamera[] {
  const merged = listed.filter(c => !regency.some(r => haversine([r.lng, r.lat], [c.lng, c.lat]) < 2));
  return [...regency, ...merged];
}

async function fetchJembranaCameras(): Promise<CctvCamera[]> {
  try {
    const res = await fetch(JEMBRANA_API_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Jembrana CCTV API HTTP ${res.status}`);
    const cams = readJembranaRows(await res.json()).flatMap(mapJembranaCamera);
    if (!cams.length) throw new Error('Jembrana CCTV API had no usable cameras');
    return cams;
  } catch (e) {
    console.warn('[TALOS] Diskominfo Jembrana CCTV API unavailable:', e instanceof Error ? e.message : e);
    return [];
  }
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
    const [res, buleleng, punggul, jembrana] = await Promise.all([
      fetch(API_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }),
      fetchBulelengCameras(),
      fetchPunggulCameras(),
      fetchJembranaCameras(),
    ]);
    if (!res.ok) throw new Error(`Bali CCTV API HTTP ${res.status}`);
    const seen = new Set<string>();
    const listed = readBaliRows(await res.json())
      .flatMap(mapBaliCamera)
      .filter(c => !seen.has(c.id) && !!seen.add(c.id));
    if (!listed.length) throw new Error('Bali CCTV API returned no usable cameras');
    const cams = await attachLivePlayers([
      ...mergeBulelengCameras(mergeJembranaCameras(listed, jembrana), buleleng),
      ...punggul,
      ...BALI_EXTRA_CAMERAS,
    ]);
    console.log(`[TALOS] Bali cameras: ${cams.length} (${cams.filter(c => c.stream_url).length} playable)`);
    return cams;
  } catch (e) {
    console.warn(`[TALOS] Bali cameras refresh failed — using ${BALI_SATU_DATA_CAMERAS.length} generated markers:`, e instanceof Error ? e.message : e);
    return BALI_SATU_DATA_CAMERAS;
  }
}

export const fetchBaliCameras = cachedSource('bali', loadBaliCameras, REFRESH_MS);

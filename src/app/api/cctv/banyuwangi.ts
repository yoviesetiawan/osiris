import { cachedSource } from '@/lib/sourceCache';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Banyuwangi regency cameras (live.banyuwangikab.go.id, Pemkab BWI)
 *
 * The regency's public camera portal exposes its catalogue at
 * /api/v1/cameras?public=true (~330 cameras: ASDP Ketapang ferries, town
 * crossings, tourist sites). Its playback sessions are origin-locked behind a
 * SameSite=Strict cookie, so /api/cctv/banyuwangi-stream performs the portal's
 * own session flow server-side and relays the public streams to the map.
 * external_url keeps the official viewer one click away regardless.
 *
 * Records flagged public_enabled=false are dropped on purpose: the catalogue
 * honours the flag client-side, which would otherwise expose internal
 * cameras. Thumbnails come from the partner site's public snapshot CDN.
 */

// The portal sits behind Cloudflare and 403s non-browser user agents, so the
// catalogue fetch presents the same headers a visitor's browser would.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const PAGE_URL = 'https://live.banyuwangikab.go.id/';
export const CATALOG_URL = 'https://live.banyuwangikab.go.id/api/v1/cameras?public=true';
/** The partner site's public catalogue; carries each camera's snapshot slug. */
export const PARTNER_CATALOG_URL = 'https://cctvbanyuwangi.24hour.id/data-cctv.json';
const REFRESH_MS = 6 * 60 * 60_000;

/** The regency, padded; a row outside it is mis-geocoded. */
const BOUNDS = { minLat: -8.9, maxLat: -7.6, minLng: 113.7, maxLng: 114.7 };

/** One row of the portal's camera catalogue (only the fields we read). */
export interface BwiCamera {
  id?: number | string | null;
  name?: string | null;
  public_enabled?: boolean | null;
  metadata?: { kategori?: string | null } | null;
  location?: { latitude?: string | number | null; longitude?: string | number | null } | null;
}

/** One row of the partner catalogue (only the fields we read). */
export interface BwiPartnerCam {
  cam_id?: number | string | null;
  numeric_id?: number | string | null;
  img?: string | null;
}

/** Map one catalogue row to a viewer-link marker. Exported for tests. */
export function mapBwiCamera(c: BwiCamera): CctvCamera[] {
  if (c?.public_enabled !== true) return [];
  const id = Number(c.id);
  if (!Number.isInteger(id) || id <= 0) return [];
  const lat = Number(c.location?.latitude);
  const lng = Number(c.location?.longitude);
  if (!(lat > BOUNDS.minLat && lat < BOUNDS.maxLat && lng > BOUNDS.minLng && lng < BOUNDS.maxLng)) return [];
  return [{
    id: `bwi-cam-${id}`,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    name: c.name?.replace(/\s+/g, ' ').trim() || `Banyuwangi camera ${id}`,
    city: c.metadata?.kategori === 'ASDP' ? 'Ketapang' : 'Banyuwangi',
    country: 'Indonesia',
    stream_url: `/api/cctv/banyuwangi-stream?cam=${id}&path=index.m3u8`,
    stream_type: 'hls',
    external_url: `https://live.banyuwangikab.go.id/cctv/${id}`,
    source: 'Pemkab Banyuwangi CCTV',
  }];
}

/** cam_id → public snapshot URL, from the partner catalogue. Exported for tests. */
export function partnerThumbnails(rows: BwiPartnerCam[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const r of rows) {
    const id = Number(r?.cam_id ?? r?.numeric_id);
    if (Number.isInteger(id) && r?.img?.startsWith('https://')) out.set(id, r.img);
  }
  return out;
}

export const fetchBanyuwangiCameras = cachedSource('banyuwangi', async (): Promise<CctvCamera[]> => {
  const res = await fetch(CATALOG_URL, { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: PAGE_URL }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Banyuwangi cameras HTTP ${res.status}`);
  const listed = ((await res.json()) as BwiCamera[]).flatMap(mapBwiCamera);

  try {
    const p = await fetch(PARTNER_CATALOG_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (p.ok) {
      const thumbs = partnerThumbnails(await p.json() as BwiPartnerCam[]);
      for (const cam of listed) {
        const img = thumbs.get(Number(cam.id.slice(8)));
        if (img) cam.feed_url = img;
      }
    }
  } catch { /* thumbnails are a bonus, not a requirement */ }

  console.log(`[OSIRIS] Banyuwangi cameras: ${listed.length}`);
  return listed;
}, REFRESH_MS);

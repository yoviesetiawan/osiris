import { stealthFetch } from '@/lib/stealthFetch';
import { cachedSource } from '@/lib/sourceCache';
import { proxiedImageUrl, type CctvCamera, type CctvStreamType } from './types';
import { HCMC_WINDY_IDS, HCMC_POS_KEYS } from './hcmc';

/**
 * OSIRIS — Asian cameras via the OpenCCTV directory.
 *
 * Source: https://opencctv.org — an aggregator carrying ~145,000 cameras, of
 * which ~30,000 sit inside the Asian boxes below, most of them republished
 * from official city and prefectural operators (Busan and Ansan's ITS, Seoul,
 * Hong Kong's Observatory, Japan's river and road bureaus). It fills the
 * region the traffic-authority feeds cannot: South Korea, Indonesia, Vietnam
 * and the Philippines publish no open machine-readable CCTV index of their
 * own — every national portal checked (Korea's UTIC and ITS, Taiwan's TDX)
 * gates its camera list behind an API key.
 *
 * Two endpoints, both the ones the site's own map calls:
 *
 *   GET  /api/cameras/markers   the whole index as parallel arrays — id, lat,
 *                               lng — and nothing else. 7.3 MB, and it ignores
 *                               every filter parameter tried, so the shape of
 *                               this module is set by having to take all of it
 *                               and narrow locally.
 *   POST /api/cameras/batch     {ids:[…]} → full records. It answers with at
 *                               most 50 rows however many ids are sent, which
 *                               is what BATCH_SIZE encodes and why the region
 *                               is sampled rather than taken whole: 24,000
 *                               cameras would be 483 round trips.
 */

const MARKERS = 'https://opencctv.org/api/cameras/markers';
const BATCH = 'https://opencctv.org/api/cameras/batch';

/** The server truncates a batch response to 50 rows regardless of ids sent. */
const BATCH_SIZE = 50;
/**
 * Asia is split rather than taken whole so a viewport over Jakarta does not
 * pay for Japan. Each sub-region carries its own ceiling on cameras
 * materialised, which is what keeps this to tens of round trips, not 600.
 */
interface Bounds { minLat: number; maxLat: number; minLng: number; maxLng: number }

const REGIONS: Record<string, { bounds: Bounds; cap: number }> = {
  /* China, Japan, the Koreas and Taiwan — ~24,000 candidates. */
  eastasia: { bounds: { minLat: 18, maxLat: 46, minLng: 73.5, maxLng: 146 }, cap: 1200 },
  /* Indochina, Indonesia, the Philippines — ~7,700 candidates. */
  seasia: { bounds: { minLat: -11, maxLat: 24, minLng: 92, maxLng: 130 }, cap: 800 },
  /* The Gulf, Iran, Central Asia and the subcontinent — ~950 between them, so
     the cap is never the binding constraint here; it is a guard, not a quota. */
  westasia: { bounds: { minLat: 5, maxLat: 56, minLng: 25, maxLng: 92 }, cap: 600 },
};

/**
 * Turkey takes every camera OpenCCTV has inside its box, not a share of the
 * West Asia sample. Most are the cities' own streams (Balıkesir, Konya, Ankara
 * and Istanbul's districts), and a stride across all of West and Central Asia
 * left about 80 of them. This is the box the route uses to decide a viewer is
 * over Turkey, so it also holds the edges of its neighbours; westasia skips it,
 * so no camera lands twice (the route does not dedupe across regions).
 */
export const TURKEY_BOX: Bounds = { minLat: 35.5, maxLat: 42.5, minLng: 25.5, maxLng: 45 };
const TURKEY_CAP = 2000;

function inside(b: Bounds, lat: number, lng: number): boolean {
  return lat > b.minLat && lat < b.maxLat && lng > b.minLng && lng < b.maxLng;
}

/**
 * Hosts another module already fetches in full. The westasia box reaches west
 * to 25°E, which takes in eastern Lithuania, and OpenCCTV republishes Via
 * Lietuva's cameras — so without this each one lands on the map twice: once
 * here, and once from lithuania.ts, which carries the whole live set. Japan's
 * river cameras are the same: japan-rivers.ts takes every one river.go.jp lists.
 * So are MLIT's road cameras (./japan-roads), whose rows here carry a
 * `{timestamp}` that only OpenCCTV's own site fills in, and the live cameras of
 * Seoul, Daegu and Semarang.
 */
const COVERED_ELSEWHERE = [
  'eismoinfo.lt', 'cam.river.go.jp', 'www.road-info-prvs.mlit.go.jp',
  'topiscctv1.eseoul.go.kr', 'carcctv.daegu.go.kr', 'livepantau.semarangkota.go.id',
];

function coveredElsewhere(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return COVERED_ELSEWHERE.some(h => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

/** The index, as three parallel arrays. */
interface MarkerIndex {
  ids?: string[];
  lats?: number[];
  lngs?: number[];
}

/** One row from /api/cameras/batch (only the fields we consume). */
export interface OpenCctvRecord {
  id?: string;
  name?: string | null;
  city?: string | null;
  country?: string | null;
  lat?: number;
  lng?: number;
  feed_url?: string | null;
  feed_type?: string | null;
  source?: string | null;
  active?: number;
  /** Set when appending a query string to feed_url returns an error instead. */
  cache_buster_breaks_url?: boolean;
}

/** OpenCCTV's `feed_type` in OSIRIS's vocabulary; null means unusable. */
export function streamKind(feedType?: string | null): CctvStreamType | 'jpg' | null {
  switch ((feedType || '').toLowerCase()) {
    case 'm3u8':
    case 'hls': return 'hls';
    case 'mjpeg': return 'mjpeg';
    case 'image': return 'jpg';
    case 'iframe': return 'iframe';
    default: return null;
  }
}

/** Map one record to a camera, or null if it should be skipped. */
export function mapRecord(rec: OpenCctvRecord): CctvCamera | null {
  if (!rec?.id || rec.active === 0) return null;

  const url = rec.feed_url?.trim();
  if (!url) return null;
  /* Some rows carry OpenCCTV's own link schemes (singapore://4712,
     jma-volcam://20301, ipcamlive://…) that only its site can resolve. A
     browser cannot load them, so the pin could only ever show a dead feed. */
  if (!/^https?:\/\//i.test(url)) return null;
  if (coveredElsewhere(url)) return null;
  /* Malaysia's LLM cameras point at the operator's own "camera offline"
     placeholder while a camera is down, and that path 404s. A pin that can
     only ever show a broken image is worse than no pin. */
  if (/\/offcam\//i.test(url)) return null;

  const kind = streamKind(rec.feed_type);
  if (!kind) return null;

  const { lat, lng } = rec;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  /* A snapshot tile re-requests with `?_t=` on every refresh. Where the source
     has recorded that a query string breaks the URL, that tile would turn into
     a broken box the moment it refreshed, so it never gets one. */
  if (kind === 'jpg' && rec.cache_buster_breaks_url) return null;

  const name = rec.name?.trim() || rec.city?.trim() || 'Camera';

  return {
    id: `occ-${rec.id}`,
    lat,
    lng,
    name,
    city: rec.city?.trim() || '',
    country: rec.country?.trim() || '',
    /* A still is a feed_url; everything else is a stream the player picks up. */
    ...(kind === 'jpg' ? { feed_url: proxiedImageUrl(url) } : { stream_url: url, stream_type: kind }),
    source: rec.source?.trim() ? `OpenCCTV / ${rec.source.trim()}` : 'OpenCCTV',
  };
}

/**
 * Thin the candidates down to MAX_CAMERAS by walking the list at a fixed
 * stride. The index is ordered by id, which groups cameras by operator and so
 * by place — taking the first N would return one city and call it a region.
 */
export function sample<T>(items: T[], cap: number): T[] {
  return sampleSpatial(items, cap);
}

/* Even-stride sampling preserves the index's order but starves sparse areas:
   a province holding 3 markers out of 6,000 loses all of them at cap 800.
   Guaranteeing one marker per occupied ~1.5° cell first keeps every populated
   area on the map; the remaining slots stay proportional. */
export function sampleSpatial<T>(
  items: T[],
  cap: number,
  cellOf?: (item: T) => string | undefined,
): T[] {
  if (items.length <= cap) return items;
  if (!cellOf) {
    const stride = items.length / cap;
    const out: T[] = [];
    for (let i = 0; out.length < cap && Math.floor(i) < items.length; i += stride) {
      out.push(items[Math.floor(i)]);
    }
    return out;
  }
  const cells = new Map<string, T[]>();
  for (const item of items) {
    const key = cellOf(item) ?? '';
    const arr = cells.get(key);
    if (arr) arr.push(item); else cells.set(key, [item]);
  }
  const out = new Set<T>();
  for (const arr of cells.values()) {
    if (out.size >= cap) break;
    out.add(arr[0]);
  }
  const stride = items.length / (cap - out.size || 1);
  for (let i = 0; out.size < cap && Math.floor(i) < items.length; i += stride) {
    out.add(items[Math.floor(i)]);
  }
  for (const item of items) {
    if (out.size >= cap) break;
    out.add(item);
  }
  return [...out];
}

async function fetchBatch(ids: string[]): Promise<OpenCctvRecord[]> {
  const res = await stealthFetch(BATCH, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Referer: 'https://opencctv.org/',
    },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data.filter(Boolean) : [];
}

/** The marker index, fetched once and shared by every Asian sub-region. */
const markerIndex = cachedSource('opencctv-index', async (): Promise<MarkerIndex[]> => {
  const res = await stealthFetch(MARKERS, {
    signal: AbortSignal.timeout(30000),
    headers: { Accept: 'application/json', Referer: 'https://opencctv.org/' },
  });
  if (!res.ok) throw new Error(`OpenCCTV markers HTTP ${res.status}`);

  const index = (await res.json()) as MarkerIndex;
  if (!Array.isArray(index.ids) || !Array.isArray(index.lats) || !Array.isArray(index.lngs)) {
    throw new Error('OpenCCTV markers returned no index');
  }
  /* Wrapped in an array because the cache stores lists; it is one 7.3 MB
     download shared by all three regions rather than one download each. */
  return [index];
});

/** The index's ids inside `bounds`, leaving out any inside `skip`. */
export function idsInBox(index: MarkerIndex | undefined, bounds: Bounds, skip?: Bounds): string[] {
  const ids = index?.ids ?? [];
  const lats = index?.lats ?? [];
  const lngs = index?.lngs ?? [];

  const out: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (!inside(bounds, lats[i], lngs[i])) continue;
    if (skip && inside(skip, lats[i], lngs[i])) continue;
    out.push(ids[i]);
  }
  return out;
}

function loader(region: string, bounds: Bounds, cap: number, skip?: Bounds) {
  return async (): Promise<CctvCamera[]> => {
    const [index] = await markerIndex();
    const inRegion = idsInBox(index, bounds, skip);

    /* hcmc.ts re-publishes these HCMC cameras from the operator's own index
       with fresher frames — keeping the windy duplicates would double-pin.
       Position keys catch the windy markers whose embed page never named
       the CamId yet sit exactly on an official camera's junction. */
    const posOf = new Map<string, { lat: number; lng: number }>();
    {
      const wanted = new Set(inRegion);
      const { ids = [], lats = [], lngs = [] } = index ?? {};
      for (let i = 0; i < ids.length; i++) {
        if (wanted.has(ids[i])) posOf.set(ids[i], { lat: lats[i], lng: lngs[i] });
      }
    }
    const cellOf = (id: string) => {
      const p = posOf.get(id);
      return p ? `${Math.floor(p.lat / 1.5)},${Math.floor(p.lng / 1.5)}` : undefined;
    };
    const deduped = region === 'Southeast Asia'
      ? inRegion.filter(id => {
        const p = posOf.get(id);
        return !HCMC_WINDY_IDS.has(id) &&
          !HCMC_POS_KEYS.has(p ? `${p.lat.toFixed(5)},${p.lng.toFixed(5)}` : '');
      })
      : inRegion;

    const wanted = sampleSpatial(deduped, cap, cellOf);
    const chunks: string[][] = [];
    for (let i = 0; i < wanted.length; i += BATCH_SIZE) {
      chunks.push(wanted.slice(i, i + BATCH_SIZE));
    }

    const results = await Promise.allSettled(chunks.map(fetchBatch));
    const seen = new Map<string, CctvCamera>();
    for (const r of results) {
      if (r.status !== 'fulfilled') continue;
      for (const rec of r.value) {
        const cam = mapRecord(rec);
        if (cam) seen.set(cam.id, cam);
      }
    }

    const cams = [...seen.values()];
    console.log(`[OSIRIS] ${region} cameras — OpenCCTV: ${cams.length} of ${deduped.length} in region`);
    return cams;
  };
}

export const fetchEastAsiaCameras = cachedSource('eastasia', loader('East Asia', REGIONS.eastasia.bounds, REGIONS.eastasia.cap));
export const fetchSeAsiaCameras = cachedSource('seasia', loader('Southeast Asia', REGIONS.seasia.bounds, REGIONS.seasia.cap));
export const fetchWestAsiaCameras = cachedSource('westasia', loader('West & Central Asia', REGIONS.westasia.bounds, REGIONS.westasia.cap, TURKEY_BOX));
export const fetchTurkeyBoxCameras = cachedSource('opencctv-turkey', loader('Turkey', TURKEY_BOX, TURKEY_CAP));

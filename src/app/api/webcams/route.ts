import { NextResponse } from 'next/server';

/**
 * OSIRIS — Windy Webcams v3 map clusters (viewport-scoped).
 * Free tier key in WINDY_API_KEY. The /map/clusters endpoint returns
 * representative webcams plus clusterSize counts for the requested
 * viewport/zoom — the same call windy.com makes for its own map.
 *
 * Zoom/span limits are upstream-enforced (maxLat 22.5/2^(z-4),
 * maxLng 45/2^(z-4)); we step the requested zoom down until the
 * viewport fits, floor z3, and skip wider-than-world views.
 */

const API = 'https://api.windy.com/webcams/api/v3/map/clusters';
const TTL = 3 * 60_000;

let cache = new Map<string, { data: any; at: number }>();
let stale = new Map<string, any>();
const inflight = new Map<string, Promise<any>>();

function effectiveZoom(zoom: number, latSpan: number, lngSpan: number): number | null {
  let z = Math.max(3, Math.min(15, Math.floor(zoom)));
  while (z > 3) {
    const maxLat = 22.5 / Math.pow(2, z - 4);
    const maxLng = 45 / Math.pow(2, z - 4);
    if (latSpan <= maxLat && lngSpan <= maxLng) return z;
    z--;
  }
  const maxLat = 22.5 / Math.pow(2, z - 4);
  const maxLng = 45 / Math.pow(2, z - 4);
  return latSpan <= maxLat && lngSpan <= maxLng ? z : null;
}

async function build(bbox: string, zoom: number) {
  const key = process.env.WINDY_API_KEY;
  if (!key) return { webcams: [], no_key: true };
  const [w, s, e, n] = bbox.split(',').map(Number);
  const latSpan = n - s;
  const lngSpan = e - w;
  const z = effectiveZoom(zoom, latSpan, lngSpan);
  if (z == null) return { webcams: [], reason: 'viewport_too_wide' };
  const url = `${API}?northLat=${n}&eastLon=${e}&southLat=${s}&westLon=${w}&zoom=${z}&limit=200&include=location,images`;
  const res = await fetch(url, {
    headers: { 'x-windy-api-key': key, 'User-Agent': 'OSIRIS/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Windy ${res.status}`);
  const items = await res.json();
  const webcams = (Array.isArray(items) ? items : []).map((wc: any) => {
    const loc = wc.location ?? {};
    const img = wc.images?.current ?? {};
    return {
      id: `wc-${wc.webcamId}`,
      webcam_id: wc.webcamId,
      title: wc.title || 'Webcam',
      lat: loc.latitude,
      lng: loc.longitude,
      city: loc.city || null,
      region: loc.region || null,
      country: loc.country || null,
      country_code: loc.country_code || null,
      cluster_size: wc.clusterSize ?? 1,
      thumb: img.thumbnail || img.icon || null,
      preview: img.preview || img.thumbnail || null,
      views: wc.viewCount ?? null,
      updated: wc.lastUpdatedOn || null,
      status: wc.status || 'active',
    };
  }).filter((c: any) => Number.isFinite(c.lat) && Number.isFinite(c.lng));
  return { webcams, total: webcams.length, zoom: z, timestamp: new Date().toISOString() };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.get('probe') === '1') {
    return NextResponse.json({ configured: !!process.env.WINDY_API_KEY });
  }
  const bbox = url.searchParams.get('bbox');
  const zoom = Number(url.searchParams.get('z') ?? 10);
  if (!bbox) return NextResponse.json({ error: 'bbox required (w,s,e,n)' }, { status: 400 });
  const parts = bbox.split(',').map(Number);
  if (parts.length !== 4 || parts.some((x) => !Number.isFinite(x))) {
    return NextResponse.json({ error: 'bad bbox' }, { status: 400 });
  }
  const [w, s, e, n] = parts;
  if (w < -180 || e > 180 || s < -85 || n > 85 || e <= w || n <= s || e - w > 180 || n - s > 85) {
    return NextResponse.json({ error: 'bad bbox' }, { status: 400 });
  }
  const key = `${bbox}|${Math.round(zoom)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.data);
  let p = inflight.get(key);
  if (!p) {
    p = build(bbox, zoom)
      .then((d) => { cache.set(key, { data: d, at: Date.now() }); stale.set(key, d); return d; })
      .catch((e) => { if (stale.get(key)) return stale.get(key); throw e; })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  try {
    const data = await p;
    if ((data as any).no_key) {
      return NextResponse.json({ error: 'no_key', detail: 'WINDY_API_KEY not set — free key at https://api.windy.com' }, { status: 503 });
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

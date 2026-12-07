import { NextRequest, NextResponse } from 'next/server';

/**
 * OSIRIS — Radiation Monitoring API (Safecast)
 *
 * The previous incarnation of this route was reverted for serving synthetic
 * readings pinned to hardcoded stations. This one only returns real Safecast
 * measurements (CC-BY-SA citizen-science network) in the station shape the
 * map already expects: { stations: [{id,name,city,country,lat,lng,reading,...}] }.
 *
 *   GET /api/radiation                 → latest global page (~1000 pts)
 *   GET /api/radiation?bbox=w,s,e,n    → points nearest the bbox centre
 *   GET /api/radiation?limit=2000
 */

const SAFECAST = 'https://api.safecast.org/measurements.json';
const MAX_LIMIT = 2000;
const TTL_MS = 5 * 60_000;

interface SafecastRow {
  id: number;
  latitude?: string;
  longitude?: string;
  value?: string;
  unit?: string;
  captured_at?: string;
  location_name?: string;
}

let cache: { body: unknown; at: number } | null = null;

// Safecast stores values in CPM. Rough gamma conversion for the common
// pancake/LND-7317 tube is ~334 CPM per µSv/h — used only for the status
// thresholds the map colours by; the raw CPM goes out untouched.
const CPM_PER_USVH = 334;
function statusFor(usvh: number): 'normal' | 'elevated' | 'high' | 'critical' {
  if (usvh >= 10) return 'critical';
  if (usvh >= 0.5) return 'high';
  if (usvh >= 0.15) return 'elevated';
  return 'normal';
}

async function build(lat?: number, lon?: number, distanceM?: number) {
  const params = new URLSearchParams({ per_page: '1000', order: 'desc' });
  if (lat != null && lon != null && distanceM) {
    params.set('latitude', String(lat));
    params.set('longitude', String(lon));
    params.set('distance', String(distanceM));
  }
  const res = await fetch(`${SAFECAST}?${params}`, {
    signal: AbortSignal.timeout(20_000),
    next: { revalidate: 300 },
  });
  if (!res.ok) throw new Error(`safecast ${res.status}`);
  const rows: SafecastRow[] = await res.json();

  const stations = rows
    .filter((r) => Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude)))
    .map((r) => {
      const cpm = r.value != null ? Number(r.value) : null;
      const usvh = cpm != null ? cpm / CPM_PER_USVH : null;
      return {
        id: `sc-${r.id}`,
        name: r.location_name || `Safecast #${r.id}`,
        city: r.location_name ?? '',
        country: '',
        lat: Number(r.latitude),
        lng: Number(r.longitude),
        reading: usvh != null ? Math.round(usvh * 1000) / 1000 : null,
        cpm,
        timestamp: r.captured_at ?? null,
        status: usvh != null ? statusFor(usvh) : 'normal',
        network: 'Safecast',
        source: 'Safecast (CC-BY-SA)',
      };
    });

  return { stations, total: stations.length, source: 'api.safecast.org', timestamp: new Date().toISOString() };
}

export async function GET(req: NextRequest) {
  const bbox = req.nextUrl.searchParams.get('bbox');
  const limit = Math.min(Number(req.nextUrl.searchParams.get('limit')) || 1000, MAX_LIMIT);

  let lat: number | undefined, lon: number | undefined, dist: number | undefined;
  if (bbox) {
    const p = bbox.split(',').map(Number);
    if (p.length !== 4 || p.some(Number.isNaN)) {
      return NextResponse.json({ error: 'invalid bbox' }, { status: 400 });
    }
    lat = (p[1] + p[3]) / 2;
    lon = (p[0] + p[2]) / 2;
    dist = Math.min(100_000, Math.max(10_000, ((p[2] - p[0]) * 111_000) / 2));
  }

  try {
    // bbox queries are uncached (viewport varies); the global page shares a 5m cache.
    const body = bbox
      ? await build(lat, lon, dist)
      : (cache && Date.now() - cache.at < TTL_MS ? cache.body : (cache = { body: await build(), at: Date.now() }).body);
    const sliced = { ...(body as { stations: unknown[] }), stations: (body as { stations: unknown[] }).stations.slice(0, limit) };
    return NextResponse.json(sliced, {
      headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
    });
  } catch (err) {
    if (!bbox && cache) return NextResponse.json(cache.body);
    return NextResponse.json(
      { error: 'radiation fetch failed', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

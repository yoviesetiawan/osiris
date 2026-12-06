import { NextRequest, NextResponse } from 'next/server';
import { aqiCategory } from '../route';

/**
 * OpenAQ stations — real PM2.5 monitors inside a map viewport.
 *
 * v3 has no global /latest, so stations resolve in two upstream steps:
 * locations for the bbox, then each location's latest sensor values.
 * Bboxes are rounded to whole degrees so moving the map a little keeps
 * the cache hot; results cap at 120 stations — the densest cities
 * still get their real monitors.
 */

const ROOT = 'https://api.openaq.org/v3';
const KEY = () => process.env.OPENAQ_API_KEY;
const CACHE_MS = 15 * 60_000;
const MAX_STATIONS = 24; // /latest is one call per station — keep well under OpenAQ's 60/min quota
const MAX_SPAN = 40; // degrees — below this zoom the grid layer carries the view
const CONCURRENCY = 20;

const cache = new Map<string, { at: number; stations: any[] }>();

/** US EPA PM2.5 → AQI (µg/m³, truncated to 0.1 before banding). */
export function pm25ToAqi(c: number): number | null {
  if (!Number.isFinite(c) || c < 0) return null;
  const bp: [number, number, number, number][] = [
    [0.0, 9.0, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150],
    [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500],
  ];
  const t = Math.floor(c * 10) / 10;
  for (const [lo, hi, ilo, ihi] of bp) {
    if (t <= hi) return Math.round(((ihi - ilo) / (hi - lo)) * (t - lo) + ilo);
  }
  return 500;
}

async function fetchStations(w: number, s: number, e: number, n: number) {
  const key = KEY();
  if (!key) throw new Error('no_key');

  const locUrl = `${ROOT}/locations?parameters_id=2&bbox=${w},${s},${e},${n}&limit=200`;
  const locRes = await fetch(locUrl, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(15000) });
  if (!locRes.ok) throw new Error(`OpenAQ ${locRes.status}`);
  // Take the stations nearest the view center — the quota allows ~25 calls,
  // so a dense metro must not spend them on the far edge of the box.
  const cx = (w + e) / 2, cy = (s + n) / 2;
  const locs = ((await locRes.json()).results ?? [])
    .sort((a: any, b: any) =>
      (Math.abs(a.coordinates?.longitude - cx) + Math.abs(a.coordinates?.latitude - cy)) -
      (Math.abs(b.coordinates?.longitude - cx) + Math.abs(b.coordinates?.latitude - cy)))
    .slice(0, MAX_STATIONS);

  // sensor id → pm25 flag, per location, for matching latest rows
  const pm25Sensors = new Map<number, Set<number>>();
  for (const l of locs) {
    pm25Sensors.set(l.id, new Set(
      (l.sensors ?? []).filter((s: any) => s.parameter?.id === 2).map((s: any) => s.id),
    ));
  }

  const stations: any[] = [];
  for (let i = 0; i < locs.length; i += CONCURRENCY) {
    const chunk = await Promise.allSettled(
      locs.slice(i, i + CONCURRENCY).map(async (l: any) => {
        const r = await fetch(`${ROOT}/locations/${l.id}/latest?limit=100`, {
          headers: { 'x-api-key': key }, signal: AbortSignal.timeout(12000),
        });
        if (!r.ok) return null;
        const rows = (await r.json()).results ?? [];
        const ids = pm25Sensors.get(l.id);
        const row = rows
          .filter((x: any) => ids?.has(x.sensorsId) && Number.isFinite(x.value))
          .sort((a: any, b: any) => Date.parse(b.datetime?.utc ?? 0) - Date.parse(a.datetime?.utc ?? 0))[0];
        if (!row) return null;
        const aqi = pm25ToAqi(row.value);
        if (aqi === null) return null;
        return {
          id: l.id, name: l.name ?? `Station ${l.id}`,
          lat: l.coordinates?.latitude, lng: l.coordinates?.longitude,
          pm25: Math.round(row.value * 10) / 10, aqi, cat: aqiCategory(aqi),
          time: row.datetime?.utc ?? null,
          provider: l.provider?.name ?? null,
          country: l.country?.name ?? null,
        };
      }),
    );
    for (const r of chunk) if (r.status === 'fulfilled' && r.value) stations.push(r.value);
  }
  return stations;
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get('bbox') ?? '';
  const a = raw.split(',').map(Number);
  if (a.length !== 4 || a.some(x => !Number.isFinite(x)) ||
      Math.abs(a[0]) > 180 || Math.abs(a[2]) > 180 || Math.abs(a[1]) > 85 || Math.abs(a[3]) > 85 ||
      a[0] >= a[2] || a[1] >= a[3]) {
    return NextResponse.json({ error: 'Invalid bbox' }, { status: 400 });
  }
  if (a[2] - a[0] > MAX_SPAN || a[3] - a[1] > MAX_SPAN) {
    return NextResponse.json({ count: 0, stations: [] }); // too zoomed out — the grid layer covers it
  }

  // round the view so small pans reuse the cached answer
  const key = a.map(x => Math.round(x * 2) / 2).join(',');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return respond(hit.stations, false);

  try {
    const stations = await fetchStations(a[0], a[1], a[2], a[3]);
    // Empty reads are usually transient (an upstream gap), so they only
    // get a short leash instead of the full window.
    cache.set(key, { at: Date.now() - (stations.length ? 0 : CACHE_MS - 60_000), stations });
    if (cache.size > 40) {
      const oldest = [...cache.entries()].sort((x, y) => x[1].at - y[1].at)[0][0];
      cache.delete(oldest);
    }
    return respond(stations, false);
  } catch (e: any) {
    if (hit) return respond(hit.stations, true);
    const status = e.message === 'no_key' ? 503 : 502;
    return NextResponse.json({ error: e.message ?? 'upstream failed' }, { status });
  }
}

function respond(stations: any[], stale: boolean) {
  return NextResponse.json(
    { count: stations.length, stale, stations },
    { headers: { 'Cache-Control': `public, s-maxage=${CACHE_MS / 1000}, stale-while-revalidate=300` } },
  );
}

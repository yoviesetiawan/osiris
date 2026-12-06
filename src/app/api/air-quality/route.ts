import { NextResponse } from 'next/server';

/**
 * Air quality — a global AQI grid from Open-Meteo's CAMS model.
 *
 * One upstream call carries the whole grid (paired lat/lon lists), so the
 * layer costs a single request per cache window instead of one per cell.
 * The model forecast is what this layer is for: plumes and haze zones,
 * not individual monitors. (OpenAQ's station feed needs an account key;
 * the modeled field reads better at global zoom anyway.)
 */

const UPSTREAM = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const CACHE_MS = 30 * 60_000;
const STEP = 6; // degrees — ~25x30 ≈ 750 cells, still one comma-joined call

let cache: { at: number; points: any[] } | null = null;
let inflight: Promise<any[]> | null = null;

export function aqiCategory(aqi: number): string {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  if (aqi <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

const CHUNK = 350; // coord pairs per call — past ~400 the URL is too long (414)

async function fetchChunk(lats: number[], lngs: number[]): Promise<any[]> {
  const url = `${UPSTREAM}?latitude=${lats.join(',')}&longitude=${lngs.join(',')}` +
    `&current=us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone&timezone=UTC`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const data = await res.json();
  return Array.isArray(data) ? data : [data];
}

async function fetchGrid(): Promise<any[]> {
  const lats: number[] = [];
  const lngs: number[] = [];
  for (let lat = -72; lat <= 72; lat += STEP)
    for (let lng = -174; lng <= 174; lng += STEP) { lats.push(lat); lngs.push(lng); }

  const chunks: Promise<any[]>[] = [];
  for (let i = 0; i < lats.length; i += CHUNK) chunks.push(fetchChunk(lats.slice(i, i + CHUNK), lngs.slice(i, i + CHUNK)));
  const rows = (await Promise.all(chunks)).flat();

  const points = rows
    .map((r: any) => {
      const c = r.current ?? {};
      const aqi = c.us_aqi;
      if (!Number.isFinite(aqi)) return null;
      return {
        lat: r.latitude, lng: r.longitude,
        aqi, cat: aqiCategory(aqi),
        pm25: c.pm2_5 ?? null, pm10: c.pm10 ?? null,
        no2: c.nitrogen_dioxide ?? null, o3: c.ozone ?? null,
        time: c.time ?? null,
      };
    })
    .filter(Boolean);
  if (points.length === 0) throw new Error('Open-Meteo returned no cells');
  return points;
}

export async function GET() {
  try {
    if (cache && Date.now() - cache.at < CACHE_MS) return respond(cache.points, false);
    if (!inflight) {
      inflight = fetchGrid()
        .then(points => { cache = { at: Date.now(), points }; return points; })
        .finally(() => { inflight = null; });
    }
    const points = await inflight;
    return respond(points, false);
  } catch (e: any) {
    if (cache) return respond(cache.points, true);
    return NextResponse.json({ error: e.message ?? 'upstream failed' }, { status: 502 });
  }
}

function respond(points: any[], stale: boolean) {
  return NextResponse.json(
    { count: points.length, stale, points },
    { headers: { 'Cache-Control': `public, s-maxage=${CACHE_MS / 1000}, stale-while-revalidate=600` } },
  );
}

import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — Active tropical cyclones (NOAA NHC).
 *
 * CurrentStorms.json carries every active named storm (position, intensity,
 * motion, advisory link). The NHC ArcGIS MapServer carries the forecast
 * track line (layer 6), forecast uncertainty cone (layer 7) and the past
 * track (layer 11), keyed to a storm by its `idp_source` property
 * ("al052025-022_5day_lin" → storm "al052025").
 *
 *   GET /api/cyclones → { storms: [{ id, name, basin, classification,
 *     intensityKt, pressureMb, lat, lng, motionDir, motionKt, updatedAt,
 *     advisoryUrl, track, pastTrack, cone }] }
 */

const STATUS_URL = 'https://www.nhc.noaa.gov/CurrentStorms.json';
const GIS =
  'https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather_summary/MapServer';

const CACHE_TTL = 10 * 60_000;
let cache: { data: any; ts: number } | null = null;

const gisLayer = (id: number) =>
  `${GIS}/${id}/query?where=1%3D1&outFields=idp_source,advisnum,tau,maxwind,gust&f=geojson`;

async function fetchJson(url: string) {
  const res = await stealthFetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) { await res.body?.cancel(); return null; }
  return res.json();
}

function normCoords(geom: any): [number, number][][] | null {
  if (!geom) return null;
  const toRing = (r: any): [number, number][] =>
    r.filter((p: any) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (geom.type === 'LineString') return [toRing(geom.coordinates)];
  if (geom.type === 'MultiLineString') return geom.coordinates.map(toRing);
  if (geom.type === 'Polygon') return geom.coordinates.map(toRing);
  if (geom.type === 'MultiPolygon') return geom.coordinates.flat().map(toRing);
  return null;
}

function featuresByStorm(payload: any) {
  // idp_source "al052025-022_5day_lin" → storm id "al052025"
  const out = new Map<string, any[]>();
  for (const f of payload?.features || []) {
    const m = /^((?:al|ep|cp)\d{6})-\d{1,3}[a-z]?_5day_(?:pts|lin|pgn)$/i.exec(
      f?.properties?.idp_source || '',
    );
    if (!m) continue;
    const id = m[1].toLowerCase();
    const list = out.get(id) || [];
    list.push(f);
    out.set(id, list);
  }
  return out;
}

async function build() {
  const [status, trackGj, coneGj, pastGj] = await Promise.all([
    fetchJson(STATUS_URL),
    fetchJson(gisLayer(6)),
    fetchJson(gisLayer(7)),
    fetchJson(gisLayer(11)),
  ]);
  const trackBy = featuresByStorm(trackGj);
  const coneBy = featuresByStorm(coneGj);
  const pastBy = featuresByStorm(pastGj);

  const storms = (status?.activeStorms || []).map((s: any) => ({
    id: s.id,
    name: s.name,
    basin: s.basin,
    classification: s.classification,
    intensityKt: s.intensity,
    intensityMph: s.intensitySpeed,
    pressureMb: s.pressure,
    lat: s.latitude,
    lng: s.longitude,
    motionDir: s.movementDir,
    motionKt: s.movementSpeed ? Math.round(s.movementSpeed * 0.868976) : null,
    updatedAt: s.lastUpdate,
    advisoryUrl: s.forecastAdvisory?.url || s.publicAdvisory?.url || null,
    advisoryNum: s.forecastAdvisory?.advNum || null,
    track: normCoords(trackBy.get(s.id)?.[0]?.geometry),
    cone: normCoords(coneBy.get(s.id)?.[0]?.geometry),
    pastTrack: normCoords(pastBy.get(s.id)?.[0]?.geometry),
  }));
  return { storms, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET() {
  if (cache && Date.now() - cache.ts < CACHE_TTL) return NextResponse.json(cache.data);
  try {
    const data = await build();
    cache = { data, ts: Date.now() };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=600' } });
  } catch {
    return NextResponse.json({ storms: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

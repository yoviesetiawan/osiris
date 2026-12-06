import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — FAA Special Use Airspace: prohibited (P) and restricted (R) zones.
 * Public keyless ArcGIS FeatureServer. These are the areas a drone — or any
 * civilian aircraft — may not enter: bombing ranges, test areas, military
 * operating zones over the US.
 *
 *   GET /api/drone-airspace → { zones: [{id,name,type,upperFt,lowerFt,...}], fetchedAt }
 */

const API_URL =
  'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/' +
  'Special_Use_Airspace/FeatureServer/0/query?' +
  new URLSearchParams({
    where: "TYPE_CODE IN ('P','R')",
    outFields: [
      'NAME', 'TYPE_CODE',
      'UPPER_VAL', 'UPPER_UOM', 'LOWER_VAL', 'LOWER_UOM',
      'TIMESOFUSE', 'CONT_AGENT', 'CITY', 'STATE', 'OBJECTID',
    ].join(','),
    maxAllowableOffset: '0.001',
    outSR: '4326',
    f: 'geojson',
  }).toString();

const MAX_PAGES = 5;
const CACHE_TTL = 6 * 60 * 60_000; // airspace changes on NOTAM timescales, not minutes

let cache: { data: any; ts: number } | null = null;
let inFlight: Promise<any> | null = null;

async function build() {
  const features: any[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = page === 0 ? API_URL : `${API_URL}&resultOffset=${features.length}`;
    const res = await stealthFetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) { await res.body?.cancel(); throw new Error(`upstream_${res.status}`); }
    const payload = await res.json();
    if (!Array.isArray(payload?.features)) throw new Error('invalid_snapshot');
    features.push(...payload.features);
    const more = payload.exceededTransferLimit === true || payload?.properties?.exceededTransferLimit === true;
    if (!more || !payload.features.length) break;
  }
  const zones = features
    .filter(f => f.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'))
    .map(f => {
      const p = f.properties ?? {};
      return {
        id: p.OBJECTID ?? p.NAME ?? 'unknown',
        name: p.NAME ?? 'Unnamed',
        type: p.TYPE_CODE === 'P' ? 'prohibited' : 'restricted',
        upperFt: p.UPPER_VAL ?? null,
        lowerFt: p.LOWER_VAL ?? null,
        timesOfUse: p.TIMESOFUSE ?? null,
        agent: p.CONT_AGENT ?? null,
        city: p.CITY ?? null,
        state: p.STATE ?? null,
        geometry: f.geometry,
      };
    });
  return { zones, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET() {
  if (cache && Date.now() - cache.ts < CACHE_TTL) {
    return NextResponse.json(cache.data, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  }
  try {
    inFlight ??= build().finally(() => { inFlight = null; });
    const data = await inFlight;
    cache = { data, ts: Date.now() };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  } catch {
    if (cache) return NextResponse.json({ ...cache.data, stale: true });
    return NextResponse.json({ zones: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

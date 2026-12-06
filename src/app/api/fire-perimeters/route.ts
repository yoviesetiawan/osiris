import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — wildfire perimeters (NIFC WFIGS current interagency perimeters).
 * Public, keyless ArcGIS FeatureServer. Unlike the FIRMS point layer this
 * returns the actual burn-boundary polygons, so a big fire reads as an area.
 *
 *   GET /api/fire-perimeters → { fires: [{id,name,acres,pctContained,...}], fetchedAt }
 *
 * maxAllowableOffset 0.001° (~100 m) trims the polygons to a payload small
 * enough to refresh continuously; a peak season can exceed the service's
 * 2000-record page cap, so pagination follows exceededTransferLimit.
 */

const FIELDS = [
  'poly_IncidentName',
  'attr_UniqueFireIdentifier',
  'attr_IncidentSize',
  'attr_PercentContained',
  'attr_POOState',
  'attr_IncidentTypeCategory',
  'attr_FireDiscoveryDateTime',
  'poly_DateCurrent',
  'attr_FireCause',
  'attr_TotalIncidentPersonnel',
  'attr_POOCounty',
].join(',');

const API_URL =
  'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/' +
  'WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query?' +
  new URLSearchParams({
    where: '1=1',
    outFields: FIELDS,
    maxAllowableOffset: '0.001',
    outSR: '4326',
    f: 'geojson',
  }).toString();

const MAX_PAGES = 5;
const CACHE_TTL = 15 * 60_000;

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
  const fires = features
    .filter(f => f.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'))
    .map(f => {
      const p = f.properties ?? {};
      return {
        id: p.attr_UniqueFireIdentifier ?? p.poly_IncidentName ?? 'unknown',
        name: p.poly_IncidentName ?? 'Unnamed fire',
        acres: p.attr_IncidentSize ?? null,
        pctContained: p.attr_PercentContained ?? null,
        state: p.attr_POOState ?? null,
        county: p.attr_POOCounty ?? null,
        type: p.attr_IncidentTypeCategory ?? null,
        cause: p.attr_FireCause ?? null,
        personnel: p.attr_TotalIncidentPersonnel ?? null,
        discovered: p.attr_FireDiscoveryDateTime ?? null,
        updated: p.poly_DateCurrent ?? null,
        geometry: f.geometry,
      };
    });
  return { fires, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET() {
  if (cache && Date.now() - cache.ts < CACHE_TTL) {
    return NextResponse.json(cache.data, { headers: { 'Cache-Control': 'public, max-age=300' } });
  }
  try {
    inFlight ??= build().finally(() => { inFlight = null; });
    const data = await inFlight;
    cache = { data, ts: Date.now() };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=300' } });
  } catch {
    if (cache) return NextResponse.json({ ...cache.data, stale: true });
    return NextResponse.json({ fires: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

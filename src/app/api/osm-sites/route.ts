import { NextRequest, NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * OSIRIS — OpenStreetMap site datasets (dams, data centres, military sites).
 *
 * The files themselves live in public/data, copied from the God's Eye View
 * project's local_data bundles (OpenStreetMap / ODbL). Polygons are served as
 * their centroid point — that's all the map layer draws.
 *
 *   GET /api/osm-sites?kind=dams | datacenters | military | airports | cities
 */

const DATA_DIR = path.join(process.cwd(), 'public', 'data');

interface Site {
  id: string;
  name: string;
  lng: number;
  lat: number;
  kind: string;
  operator?: string;
  detail?: string;
}

const cache = new Map<string, Site[]>();

/** Centroid of the first ring of a (multi)polygon, or the point itself. */
function centroid(geometry: any): [number, number] | null {
  if (!geometry) return null;
  if (geometry.type === 'Point') return geometry.coordinates;
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates[0]?.[0] : null;
  if (!Array.isArray(ring) || !ring.length) return null;
  let x = 0, y = 0;
  for (const [lng, lat] of ring) { x += lng; y += lat; }
  return [x / ring.length, y / ring.length];
}

async function loadGeojsonl(file: string, pick: (f: any, c: [number, number]) => Site | null): Promise<Site[]> {
  const text = await readFile(path.join(DATA_DIR, file), 'utf8');
  const out: Site[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      const c = centroid(f.geometry);
      if (!c) continue;
      const s = pick(f, c);
      if (s) out.push(s);
    } catch { /* skip malformed line */ }
  }
  return out;
}

async function loadDams(): Promise<Site[]> {
  return loadGeojsonl('dams.geojsonl', (f, [lng, lat]) => {
    const p = f.properties ?? {};
    return {
      id: `dam-${p.osm_id ?? f.id}`,
      name: p.name ?? 'Unnamed dam',
      lng, lat,
      kind: 'dam',
      operator: p.tags?.operator,
      detail: [p.source, p.output].filter(Boolean).join(' · ') || undefined,
    };
  });
}

async function loadDatacenters(): Promise<Site[]> {
  return loadGeojsonl('datacenters.geojsonl', (f, [lng, lat]) => {
    const p = f.properties ?? {};
    return {
      id: `dc-${p.osm_id ?? f.id}`,
      name: p.tags?.name ?? p.name ?? 'Data centre',
      lng, lat,
      kind: 'datacenter',
      operator: p.tags?.operator,
    };
  });
}

async function loadMilitary(): Promise<Site[]> {
  // military-bases.json: { records: [[id, name, lng, lat, w, s, e, n, flag, osm_id], ...] }
  const json = JSON.parse(await readFile(path.join(DATA_DIR, 'military-bases.json'), 'utf8'));
  const classes: string[] = json.classes ?? [];
  void classes;
  const out: Site[] = [];
  for (const r of json.records ?? []) {
    if (!Array.isArray(r) || r.length < 4) continue;
    out.push({
      id: `mil-${r[0]}`,
      name: String(r[1] ?? 'Military site'),
      lng: Number(r[2]),
      lat: Number(r[3]),
      kind: 'military',
    });
  }
  return out;
}

async function loadAirports(): Promise<Site[]> {
  // airports-ourairports.json: { rows: [[ident, iata, name, lat, lon, size, city, country, elevFt, runways, icao], ...] }
  const json = JSON.parse(await readFile(path.join(DATA_DIR, 'airports-ourairports.json'), 'utf8'));
  const out: Site[] = [];
  for (const r of json.rows ?? []) {
    if (!Array.isArray(r) || r.length < 8) continue;
    out.push({
      id: `air-${r[0]}`,
      name: String(r[2] ?? r[0]),
      lng: Number(r[4]),
      lat: Number(r[3]),
      kind: 'airport',
      detail: [r[5] && `${r[5]} airport`, [r[6], r[7]].filter(Boolean).join(', '), r[10] && `ICAO ${r[10]}`].filter(Boolean).join(' · ') || undefined,
    });
  }
  return out;
}

async function loadCities(): Promise<Site[]> {
  // wikidata-cities.json: { rows: [[name, lat, lon, population, country, wikidata], ...] }
  const json = JSON.parse(await readFile(path.join(DATA_DIR, 'wikidata-cities.json'), 'utf8'));
  const out: Site[] = [];
  for (const r of json.rows ?? []) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const pop = Number(r[3]);
    out.push({
      id: `city-${r[5] ?? r[0]}`,
      name: String(r[0]),
      lng: Number(r[2]),
      lat: Number(r[1]),
      kind: 'city',
      detail: `${Number.isFinite(pop) ? `pop. ${pop.toLocaleString()}` : ''}${r[4] ? ` · ${r[4]}` : ''}`.trim() || undefined,
    });
  }
  return out;
}

const LOADERS: Record<string, () => Promise<Site[]>> = {
  dams: loadDams,
  datacenters: loadDatacenters,
  military: loadMilitary,
  airports: loadAirports,
  cities: loadCities,
};

export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get('kind') ?? '';
  const loader = LOADERS[kind];
  if (!loader) {
    return NextResponse.json({ error: `unknown kind "${kind}" — use ${Object.keys(LOADERS).join('|')}` }, { status: 400 });
  }
  try {
    let sites = cache.get(kind);
    if (!sites) {
      sites = await loader();
      cache.set(kind, sites);
    }
    return NextResponse.json({ kind, count: sites.length, sites });
  } catch (err) {
    return NextResponse.json({ error: `failed to load ${kind}: ${err instanceof Error ? err.message : err}` }, { status: 500 });
  }
}

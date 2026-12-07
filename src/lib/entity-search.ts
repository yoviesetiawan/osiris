/**
 * Entity search over whatever the map has loaded.
 *
 * `data` in page.tsx is a flat object: every fetchEndpoint / loadLayerOnce
 * merge drops a dataset under a key (`earthquakes`, `cctv`, `airport_sites`,
 * …). Datasets are plain-object arrays, occasionally GeoJSON collections.
 * This module flattens them into a name index so the search box can fly the
 * operator straight to a camera, a launch pad, a military base, an earthquake
 * — not just places the geocoder knows.
 */

export interface EntityHit {
  key: string;
  name: string;
  /** Display group shown next to the match ("CCTV", "Airport", …). */
  group: string;
  /** The `data` key it came from. */
  layer: string;
  lat: number;
  lng: number;
  zoom: number;
  detail?: string;
  raw: unknown;
}

interface LayerSpec {
  group: string;
  zoom: number;
  /** Property names tried in order for the display name. */
  names?: string[];
  detail?: (o: any) => string | undefined;
}

const join = (...parts: Array<unknown>) =>
  parts.filter((p) => typeof p === 'string' && p.trim()).join(' · ') || undefined;

/**
 * Per-dataset display metadata. Anything not listed falls back to generic
 * name/coordinate detection — datasets without a usable name (FIRMS points,
 * GNSS cells, market rows) simply never index.
 */
const LAYERS: Record<string, LayerSpec> = {
  cameras: { group: 'CCTV', zoom: 14, detail: (o) => join(o.city, o.country) },
  cctv: { group: 'CCTV', zoom: 14, detail: (o) => join(o.city, o.country) },
  earthquakes: { group: 'Earthquake', zoom: 7, names: ['place'], detail: (o) => join(`M${o.magnitude}`, `${o.depth}km deep`, o.source) },
  airport_sites: { group: 'Airport', zoom: 12, detail: (o) => o.detail },
  city_sites: { group: 'City', zoom: 11, detail: (o) => o.detail },
  place_sites: { group: 'Place', zoom: 10, detail: (o) => o.detail },
  military_bases: { group: 'Military', zoom: 12, detail: (o) => o.detail },
  dams_sites: { group: 'Dam', zoom: 12, detail: (o) => o.detail },
  datacenter_sites: { group: 'Datacenter', zoom: 13, detail: (o) => o.detail },
  radio_stations: { group: 'Radio', zoom: 11, detail: (o) => join(o.cat, o.country) },
  launch_pads: { group: 'Launch', zoom: 9, detail: (o) => join(o.pad, o.location) },
  satellites: { group: 'Satellite', zoom: 6, names: ['name', 'satname', 'callsign'], detail: (o) => join(o.country, o.norad_id && `NORAD ${o.norad_id}`) },
  maritime_ports: { group: 'Port', zoom: 11, detail: (o) => o.country },
  maritime_chokepoints: { group: 'Chokepoint', zoom: 8, detail: (o) => o.detail },
  maritime_ships: { group: 'Ship', zoom: 10, detail: (o) => join(o.flag, o.ship_type) },
  gdelt_events: { group: 'Incident', zoom: 10, detail: (o) => join(o.quad_label, o.date?.slice(0, 10)) },
  gdelt: { group: 'Incident', zoom: 10, detail: (o) => join(o.quad_label, o.date?.slice(0, 10)) },
  ghostmaps: { group: 'Intel', zoom: 12, detail: (o) => join(o.product, o.date) },
  pb_reports: { group: 'Report', zoom: 13, names: ['disaster_type', 'title'], detail: (o) => join(o.region_code, o.created_at?.slice(0, 10)) },
  aq_stations: { group: 'Air Monitor', zoom: 12, names: ['name'], detail: (o) => join(o.country, o.aqi != null ? `AQI ${o.aqi}` : null) },
  pw_chokepoints: { group: 'Chokepoint', zoom: 4, names: ['name'], detail: (o) => join(o.date, o.n_total != null && `${o.n_total} transits`) },
  squawk_aircraft: { group: 'Emergency', zoom: 8, names: ['flight', 'registration', 'hex'], detail: (o) => join(o.emergency, o.type) },
  don_events: { group: 'Outbreak', zoom: 4, names: ['disease', 'title'], detail: (o) => o.published?.slice(0, 10) },
  ucdp_events: { group: 'Conflict', zoom: 6, names: ['side_a', 'side_b', 'where'], detail: (o) => join(o.deaths_total != null && `${o.deaths_total} deaths`, o.date_start) },
  dtm_events: { group: 'Displacement', zoom: 6, names: ['admin1', 'country'], detail: (o) => join(o.figures != null && `${o.figures} displaced`, o.event_type) },
  windy_webcams: { group: 'Webcam', zoom: 14, names: ['title'], detail: (o) => join(o.city, o.country) },
  ukmto_incidents: { group: 'Incident', zoom: 7, names: ['place', 'type'], detail: (o) => join(o.type, o.ts && new Date(o.ts).toISOString().slice(0, 10)) },
  advisory_countries: { group: 'Advisory', zoom: 4, names: ['country'], detail: (o) => join(o.level_label, o.alerts > 0 ? `${o.alerts} alerts` : undefined) },
  sanctioned_countries: { group: 'Sanctioned', zoom: 4, names: ['country'], detail: (o) => o.count != null ? `${o.count} SDN entities` : undefined },
  sanc_assets: { group: 'Sanctioned Asset', zoom: 6, detail: (o) => join(o.tail ?? o.mmsi != null ? `MMSI ${o.mmsi}` : undefined, o.live ? 'LIVE' : o.approx ? 'approx' : undefined) },
  tv_channels: { group: 'TV', zoom: 6, detail: (o) => join(o.country, Array.isArray(o.categories) ? o.categories[0] : undefined) },
  fire_perimeters: { group: 'Fire', zoom: 10, detail: (o) => join(o.acres && `${Math.round(o.acres).toLocaleString()} ac`, o.containment != null && `${o.containment}% contained`) },
  airspace_zones: { group: 'Airspace', zoom: 9, detail: (o) => join(o.type, o.altitude) },
  cyclone_storms: { group: 'Cyclone', zoom: 6, detail: (o) => join(o.basin, o.wind_kt && `${o.wind_kt} kt`) },
  balloons: { group: 'Balloon', zoom: 8, detail: (o) => join(o.country, o.launch_site) },
  radiation: { group: 'Radiation', zoom: 11, detail: (o) => join(o.value != null && `${o.value} ${o.unit ?? 'nSv/h'}`, o.country) },
  infrastructure: { group: 'Infrastructure', zoom: 12, detail: (o) => o.kind },
  cyber_attacks: { group: 'Threat', zoom: 8, detail: (o) => join(o.kind ?? o.type, o.country) },
  weather_events: { group: 'Alert', zoom: 8, names: ['title', 'event', 'name'], detail: (o) => join(o.provider, o.severity) },
  conflict_zones: { group: 'Conflict', zoom: 8, detail: (o) => o.detail },
  disputed_areas: { group: 'Disputed', zoom: 6, detail: (o) => o.detail },
  country_borders: { group: 'Country', zoom: 5 },
  province_borders: { group: 'Region', zoom: 7 },
  military_flights: { group: 'Mil flight', zoom: 9, names: ['callsign', 'name', 'hex'], detail: (o) => join(o.aircraft, o.country) },
  live_feeds: { group: 'Live feed', zoom: 10, detail: (o) => o.country },
};

/** Name property candidates, in order, for datasets without a spec. Opaque
 * ids are deliberately not a name — a sensor id is not searchable text. */
const GENERIC_NAMES = ['name', 'label', 'title', 'place', 'callsign'];

const coordsOf = (o: any): [number, number] | null => {
  if (Number.isFinite(o?.lat) && Number.isFinite(o?.lng)) return [o.lat, o.lng];
  if (Number.isFinite(o?.latitude) && Number.isFinite(o?.longitude)) return [o.latitude, o.longitude];
  const c = o?.geometry?.coordinates;
  if (Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])) return [c[1], c[0]];
  return null;
};

const featuresOf = (set: any): any[] => {
  if (Array.isArray(set)) return set;
  if (Array.isArray(set?.features)) return set.features;
  return [];
};

const pretty = (key: string) =>
  key.replace(/_sites$|_borders$/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Flatten every named entity in `data` into a searchable index. */
export function collectEntities(data: Record<string, any>): EntityHit[] {
  const hits: EntityHit[] = [];
  for (const [layer, set] of Object.entries(data)) {
    const spec = LAYERS[layer];
    const names = spec?.names ?? GENERIC_NAMES;
    const items = featuresOf(set);
    for (const item of items) {
      const o = item?.properties && item.geometry ? { ...item.properties, geometry: item.geometry } : item;
      const coords = coordsOf(o);
      if (!coords) continue;
      const name = names.map((k) => o?.[k]).find((v) => typeof v === 'string' && v.trim());
      if (!name) continue;
      hits.push({
        key: `${layer}:${o.id ?? name}:${coords[0].toFixed(3)},${coords[1].toFixed(3)}`,
        name: String(name),
        group: spec?.group ?? pretty(layer),
        layer,
        lat: coords[0],
        lng: coords[1],
        zoom: spec?.zoom ?? 10,
        detail: spec?.detail?.(o) ?? join(o.detail, o.city, o.country),
        raw: o,
      });
    }
  }
  return hits;
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/**
 * Rank matches: exact name > prefix > word boundary > substring. Ties go to
 * shorter names (the more specific match) then alphabetically.
 */
export function searchEntities(index: EntityHit[], query: string, limit = 8): EntityHit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const scored: Array<[number, EntityHit]> = [];
  for (const hit of index) {
    const n = norm(hit.name);
    let score = -1;
    if (n === q) score = 100;
    else if (n.startsWith(q)) score = 80;
    else if (n.split(/[\s,()\-/]+/).some((w) => w.startsWith(q))) score = 60;
    else if (n.includes(q)) score = 40;
    if (score < 0) continue;
    scored.push([score - Math.min(hit.name.length, 60) * 0.1, hit]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name));
  const seen = new Set<string>();
  const out: EntityHit[] = [];
  for (const [, hit] of scored) {
    const sig = `${norm(hit.name)}|${hit.lat.toFixed(2)},${hit.lng.toFixed(2)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

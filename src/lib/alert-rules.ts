/**
 * Global watch rules — "tell me when", no polygon required.
 *
 * Where AOI tripwires diff the contents of a drawn area, rules test every
 * entity in a dataset on each refresh and fire once per entity per rule
 * (the seen-set is the trip memory). Everything runs client-side against the
 * same `data` object the map renders.
 */

export interface AlertRule {
  id: string;
  label: string;
  /** One line on what trips it. */
  desc: string;
  /** The `data` key watched. */
  layer: string;
  test: (o: any) => boolean;
}

export interface AlertHit {
  key: string;
  rule: AlertRule;
  name: string;
  detail?: string;
  lat?: number;
  lng?: number;
  zoom: number;
  at: number;
  raw: unknown;
}

export const ALERT_RULES: AlertRule[] = [
  {
    id: 'eq-major', label: 'Major earthquake', desc: 'Magnitude ≥ 6.0 anywhere on Earth',
    layer: 'earthquakes', test: (o) => (o.magnitude ?? 0) >= 6,
  },
  {
    id: 'eq-tsunami', label: 'Tsunami potential', desc: 'USGS/BMKG flagged tsunami risk',
    layer: 'earthquakes', test: (o) => Boolean(o.tsunami),
  },
  {
    id: 'eq-felt', label: 'Felt earthquake', desc: 'People reported shaking (MMI/USGS felt)',
    layer: 'earthquakes', test: (o) => (o.felt ?? 0) >= 100 || o.mmi != null,
  },
  {
    id: 'fire-perimeter', label: 'Fire perimeter posted', desc: 'New wildfire boundary from NIFC',
    layer: 'fire_perimeters', test: () => true,
  },
  {
    id: 'cyclone', label: 'Tropical cyclone active', desc: 'Named storm on the NHC board',
    layer: 'cyclone_storms', test: () => true,
  },
  {
    id: 'pb-report', label: 'Indonesia disaster report', desc: 'PetaBencana crowdsourced report',
    layer: 'pb_reports', test: () => true,
  },
  {
    id: 'gnss-high', label: 'GPS jamming — high', desc: 'New hex where >10% of aircraft degraded',
    layer: 'gnss_cells', test: (o) => o.band === 'high',
  },
  {
    id: 'launch-soon', label: 'Launch inside 6 h', desc: 'Pad countdown crossing T-6 hours',
    layer: 'launch_pads', test: (o) => {
      const t = Date.parse(o.windowStart ?? o.net ?? '');
      return Number.isFinite(t) && t > Date.now() && t - Date.now() <= 6 * 3600_000;
    },
  },
];

export const DEFAULT_RULE_IDS = ['eq-major', 'eq-tsunami', 'fire-perimeter', 'cyclone', 'pb-report'];

const itemsOf = (set: any): any[] =>
  Array.isArray(set) ? set : Array.isArray(set?.features) ? set.features : [];

const coordsOf = (o: any): [number, number] | null => {
  if (Number.isFinite(o?.lat) && Number.isFinite(o?.lng)) return [o.lat, o.lng];
  const c = o?.geometry?.coordinates;
  if (Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])) return [c[1], c[0]];
  return null;
};

const nameOf = (o: any) =>
  ['name', 'place', 'label', 'title', 'disaster_type'].map((k) => o?.[k]).find((v) => typeof v === 'string' && v.trim()) as string | undefined;

/**
 * Test every entity of every enabled rule's dataset against the seen-set and
 * return the hits that are new. `seen` is mutated in place with the keys that
 * fired, so persistence is just serialising the set.
 */
export function evalRules(
  rules: AlertRule[],
  data: Record<string, any>,
  seen: Set<string>,
  now = Date.now(),
): AlertHit[] {
  const hits: AlertHit[] = [];
  for (const rule of rules) {
    for (const raw of itemsOf(data[rule.layer])) {
      const o = raw?.properties && raw.geometry ? { ...raw.properties, geometry: raw.geometry } : raw;
      const id = o?.id ?? nameOf(o);
      if (id == null) continue;
      const key = `${rule.id}:${id}`;
      if (seen.has(key)) continue;
      let fired = false;
      try { fired = rule.test(o); } catch { fired = false; }
      if (!fired) continue;
      seen.add(key);
      const coords = coordsOf(o);
      hits.push({
        key,
        rule,
        name: nameOf(o) ?? String(id),
        detail: [o.city, o.country, o.magnitude != null ? `M${o.magnitude}` : null, o.band].filter(Boolean).join(' · ') || undefined,
        lat: coords?.[0],
        lng: coords?.[1],
        zoom: 8,
        at: now,
        raw: o,
      });
      if (hits.length >= 20) return hits;
    }
  }
  return hits;
}

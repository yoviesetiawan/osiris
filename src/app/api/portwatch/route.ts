import { NextResponse } from 'next/server';

/**
 * OSIRIS — IMF PortWatch daily chokepoint transits.
 * Per-chokepoint vessel counts by class (container, tanker, dry bulk,
 * general cargo, roro) + carrying capacity, refreshed daily by the IMF.
 * Free, no key. Chokepoints are a fixed 28-member set — centroids are
 * hardcoded because the FeatureServer table carries no geometry.
 */

const FS = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query';
const TTL = 6 * 3600_000; // upstream updates once daily

const CHOKEPOINTS: Record<string, [number, number]> = {
  'Bab el-Mandeb Strait': [43.4, 12.6], 'Balabac Strait': [117.0, 7.6],
  'Bering Strait': [-169.0, 65.8], 'Bohai Strait': [121.0, 38.4],
  'Bosporus Strait': [29.1, 41.1], 'Cape of Good Hope': [18.5, -34.9],
  'Dover Strait': [1.5, 51.0], 'Gibraltar Strait': [-5.5, 35.9],
  'Kerch Strait': [36.5, 45.3], 'Korea Strait': [129.3, 34.4],
  'Lombok Strait': [115.7, -8.7], 'Luzon Strait': [121.0, 21.0],
  'Magellan Strait': [-70.9, -53.5], 'Makassar Strait': [117.5, -1.5],
  'Malacca Strait': [100.5, 3.5], 'Mindoro Strait': [121.0, 12.3],
  'Mona Passage': [-67.5, 18.3], 'Ombai Strait': [125.0, -9.7],
  'Oresund Strait': [12.7, 55.8], 'Panama Canal': [-79.7, 9.1],
  'Strait of Hormuz': [56.4, 26.5], 'Suez Canal': [32.4, 30.5],
  'Sunda Strait': [105.8, -6.1], 'Taiwan Strait': [119.6, 24.5],
  'Torres Strait': [142.4, -9.9], 'Tsugaru Strait': [140.4, 41.3],
  'Windward Passage': [-73.8, 19.9], 'Yucatan Channel': [-85.9, 21.8],
};

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  // Latest calendar day per chokepoint — ask for the newest 40 rows sorted by
  // date, then collapse to first-seen portname.
  const url = `${FS}?where=1%3D1&orderByFields=date%20DESC&resultRecordCount=40&outFields=*&f=json`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`PortWatch ${res.status}`);
  const json = await res.json();
  const rows = (json.features ?? []).map((f: any) => f.attributes);
  const latest = new Map<string, any>();
  for (const r of rows) {
    if (!latest.has(r.portname)) latest.set(r.portname, r);
  }
  const chokepoints = [...latest.values()].map((r) => {
    const [lng, lat] = CHOKEPOINTS[r.portname] ?? [NaN, NaN];
    return {
      id: `pw-${r.portid}`,
      name: r.portname,
      lat, lng,
      date: r.date,
      n_total: r.n_total ?? 0,
      n_container: r.n_container ?? 0,
      n_tanker: r.n_tanker ?? 0,
      n_dry_bulk: r.n_dry_bulk ?? 0,
      n_general_cargo: r.n_general_cargo ?? 0,
      n_roro: r.n_roro ?? 0,
      n_cargo: r.n_cargo ?? 0,
      capacity_mt: r.capacity ?? null,
      indonesia_adjacent: /Malacca|Sunda|Lombok|Makassar|Balabac|Mindoro|Ombai|Torres/.test(r.portname),
    };
  }).filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng));
  return { chokepoints, total: chokepoints.length, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => {
      if (stale) return stale;
      throw e;
    }).finally(() => { inflight = null; });
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

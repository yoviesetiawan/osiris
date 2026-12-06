import { NextResponse } from 'next/server';

/**
 * OSIRIS — PetaBencana (CogniCity / BNPB) crowdsourced disaster reports.
 * Real-time Indonesian incident feed: flood, fire, haze, wind, volcano,
 * earthquake, road damage — each report carries a photo, confirmation
 * status and timestamp. No key required; covers Jabodetabek, Bandung,
 * Semarang, Surabaya and partner cities.
 */

const API = 'https://api.petabencana.id';
const WINDOW_S = 7 * 86400; // 7 days — the feed is event-driven, sparse when quiet
const TTL = 10 * 60_000;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

function parseReports(data: any) {
  const geoms = data?.result?.objects?.output?.geometries ?? [];
  const reports: any[] = [];
  for (const g of geoms) {
    if (g.type !== 'Point' || !Array.isArray(g.coordinates)) continue;
    const p = g.properties ?? {};
    if (p.is_training) continue;
    const [lng, lat] = g.coordinates;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const rd = p.report_data ?? {};
    reports.push({
      id: `pb-${p.pkey}`,
      lat, lng,
      disaster_type: p.disaster_type || rd.report_type || 'other',
      status: p.status || 'unconfirmed',
      source: p.source || 'cognicity',
      text: (p.text || rd.text || '').slice(0, 400),
      image_url: p.image_url || null,
      report_url: p.url ? `${API}/reports/${p.url}` : null,
      created_at: p.created_at || null,
      flood_depth: rd.flood_depth ?? null,
      impact: rd.impact ?? null,
      region: p.tags?.region_code || p.tags?.district_id || null,
    });
  }
  return reports;
}

async function build() {
  const res = await fetch(`${API}/reports?timeperiod=${WINDOW_S}&limit=400&geoformat=topojson`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`PetaBencana ${res.status}`);
  const reports = parseReports(await res.json());
  return { reports, total: reports.length, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then(d => {
    cache = { data: d, at: Date.now() };
    stale = d;
    return d;
  }).catch(e => {
    if (stale) return { ...stale, stale: true };
    throw e;
  }).finally(() => { inflight = null; });

  try {
    const data = await inflight;
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
    });
  } catch (e: any) {
    return NextResponse.json({ reports: [], total: 0, error: e.message }, { status: 502 });
  }
}

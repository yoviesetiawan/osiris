import { NextResponse } from 'next/server';
import { isoForCountryName } from '@/lib/country-names';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — Active severe weather alerts, worldwide.
 *
 * Two sources, merged:
 * 1. NWS api.weather.gov — US alerts with real polygon geometry (centroided).
 * 2. WMO Severe Weather Information Centre (severeweather.wmo.int) — one JSON
 *    covering every member country's met agency. Items carry no coordinates;
 *    each `mid` resolves to a member row with a country lat/lng fallback.
 *    US/CA are skipped here because NWS already covers them with polygons.
 *
 *   GET /api/weather-alerts → { alerts, countries, timestamp }
 */

const NWS_URL = 'https://api.weather.gov/alerts/active';
const SWIC_ALERTS = 'https://severeweather.wmo.int/json/wmo_all.json';
const SWIC_MEMBERS = 'https://severeweather.wmo.int/json/wmo_member.json';
const UA = 'OSIRIS/1.0 (osint dashboard)';
const TTL = 10 * 60_000;
const MAX_PER_SOURCE = 250;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

const SEVERITY = ['Unknown', 'Minor', 'Moderate', 'Severe', 'Extreme'];
const URGENCY = ['Unknown', 'Past', 'Future', 'Expected', 'Immediate'];
const CERTAINTY = ['Unknown', 'Unlikely', 'Possible', 'Likely', 'Observed'];
const SEV_RANK: Record<string, number> = { Minor: 1, Moderate: 2, Severe: 3, Extreme: 4 };

interface Alert {
  id: string; event: string; headline: string; area: string;
  severity: string; urgency: string; certainty: string;
  lat: number; lng: number; iso: string | null;
  onset: string | null; expires: string | null; source: string;
  precision: 'polygon' | 'country';
}

function centroidOf(geom: any): [number, number] | null {
  // GeoJSON [lng,lat]; take the outer ring of the first polygon/multipolygon part.
  const ring =
    geom?.type === 'Polygon' ? geom.coordinates?.[0]
    : geom?.type === 'MultiPolygon' ? geom.coordinates?.[0]?.[0]
    : null;
  if (!Array.isArray(ring) || ring.length === 0) return null;
  let sx = 0, sy = 0;
  for (const p of ring) { sx += p[0]; sy += p[1]; }
  const lng = sx / ring.length, lat = sy / ring.length;
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lng, lat] : null;
}

function nwsAlerts(features: any[]): Alert[] {
  const out: Alert[] = [];
  for (const f of features || []) {
    const p = f.properties || {};
    const c = centroidOf(f.geometry);
    if (!c) continue;
    if (p.status !== 'Actual' || p.messageType === 'Cancel') continue;
    out.push({
      id: String(p.id || f.id || ''),
      event: String(p.event || 'Weather Alert'),
      headline: String(p.headline || '').slice(0, 300),
      area: String(p.areaDesc || '').slice(0, 200),
      severity: String(p.severity || 'Unknown'),
      urgency: String(p.urgency || 'Unknown'),
      certainty: String(p.certainty || 'Unknown'),
      lat: c[1], lng: c[0], iso: 'US',
      onset: p.onset || p.effective || p.sent || null,
      expires: p.expires || null,
      source: 'nws', precision: 'polygon',
    });
  }
  return out;
}

function indexMembers(regions: any[]): Map<string, any> {
  const byMid = new Map<string, any>();
  for (const r of regions || []) {
    for (const m of r?.members || []) {
      if (m?.mid != null) byMid.set(String(m.mid), m);
    }
  }
  return byMid;
}

function swicAlerts(items: any[], members: Map<string, any>): Alert[] {
  const out: Alert[] = [];
  for (const it of items || []) {
    // capURL "us-noaa-nws-en/..." → US; fall back to member ISO3 name → iso2
    const cc = /^([a-z]{2})-/i.exec(String(it.capURL || it.url || ''))?.[1]?.toUpperCase() || null;
    const member = members.get(String(it.mid ?? ''));
    const iso = cc || (member ? isoForCountryName(member.name) : null);
    if (!iso || iso === 'US' || iso === 'CA') continue;
    let lat: number | null = null, lng: number | null = null;
    if (Number.isFinite(it.lat) && Number.isFinite(it.lon)) { lat = it.lat; lng = it.lon; }
    else if (member && Number.isFinite(member.lat) && Number.isFinite(member.lng)) { lat = member.lat; lng = member.lng; }
    else if (iso) { const c = centroidFor(iso); if (c) { lat = c[1]; lng = c[0]; } }
    if (lat == null || lng == null) continue;
    const sev = SEVERITY[Number(it.s)] || 'Unknown';
    const urg = URGENCY[Number(it.u)] || 'Unknown';
    if (sev === 'Unknown' || urg === 'Past') continue;
    out.push({
      id: String(it.id || ''),
      event: String(it.event || 'Weather Alert'),
      headline: String(it.headline || it.event || '').slice(0, 300),
      area: String(it.areaDesc || '').slice(0, 200),
      severity: sev, urgency: urg,
      certainty: CERTAINTY[Number(it.c)] || 'Unknown',
      lat, lng, iso,
      onset: it.effective || it.sent || null,
      expires: it.expires || null,
      source: 'swic',
      precision: it.lat != null ? 'polygon' : 'country',
    });
  }
  return out;
}

async function build() {
  const [nwsRes, swicRes, memRes] = await Promise.all([
    fetch(NWS_URL, { headers: { 'User-Agent': UA, Accept: 'application/geo+json' }, signal: AbortSignal.timeout(20000) }),
    fetch(SWIC_ALERTS, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }),
    fetch(SWIC_MEMBERS, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }),
  ]);
  if (!nwsRes.ok && !swicRes.ok) throw new Error(`upstream nws=${nwsRes.status} swic=${swicRes.status}`);
  const nwsJson = nwsRes.ok ? await nwsRes.json() : { features: [] };
  const swicJson = swicRes.ok ? await swicRes.json() : { items: [] };
  const memJson = memRes.ok ? await memRes.json() : [];

  const alerts = [
    ...nwsAlerts(nwsJson.features || []).slice(0, MAX_PER_SOURCE),
    ...swicAlerts(swicJson.items || [], indexMembers(memJson)).slice(0, MAX_PER_SOURCE),
  ].sort((a, b) => (SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0));

  const countries = new Map<string, { iso: string; count: number; worst: string }>();
  for (const a of alerts) {
    if (!a.iso) continue;
    const cur = countries.get(a.iso);
    const rank = SEV_RANK[a.severity] || 0;
    if (!cur) countries.set(a.iso, { iso: a.iso, count: 1, worst: a.severity });
    else { cur.count++; if (rank > (SEV_RANK[cur.worst] || 0)) cur.worst = a.severity; }
  }

  return {
    alerts,
    countries: [...countries.values()].sort((a, b) => (SEV_RANK[b.worst] || 0) - (SEV_RANK[a.worst] || 0) || b.count - a.count),
    total: alerts.length,
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  if (!inflight) {
    inflight = build()
      .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
      .catch((e) => { if (stale) return stale; throw e; })
      .finally(() => { inflight = null; });
  }
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

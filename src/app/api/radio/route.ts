import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — broadcast radio directory (radio-browser.info, public, keyless).
 * Geo-tagged internet radio stations: the global top by clicks plus the
 * specialist "signals" categories (scanner, police, aviation, marine,
 * emergency) that fit an intel map. Stations keep their stream URL so a
 * click can tune in straight from the card.
 *
 *   GET /api/radio → { stations: [{id,name,url,lat,lng,cat,tags,country,...}] }
 */

const SERVER_LIST = 'https://all.api.radio-browser.info/json/servers';
const CACHE_TTL = 6 * 60 * 60_000;

const SPECIALIST_TAGS = ['scanner', 'police', 'aviation', 'marine', 'emergency', 'military', 'news', 'talk'];
const GLOBAL_LIMIT = 1600;
const TAG_LIMIT = 160;
const MAX_STATIONS = 2400;

let cache: { data: any; ts: number } | null = null;
let inFlight: Promise<any> | null = null;
let mirrors: { list: string[]; ts: number } | null = null;

async function fetchJson(url: string, timeout = 20000) {
  const res = await stealthFetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`upstream_${res.status}`); }
  return res.json();
}

/** radio-browser runs volunteer mirrors; ask DNS for the current pool. */
async function mirror(): Promise<string> {
  if (mirrors && Date.now() - mirrors.ts < 60 * 60_000 && mirrors.list.length) return mirrors.list[0];
  const servers = await fetchJson(SERVER_LIST, 15000);
  const list = (Array.isArray(servers) ? servers : [])
    .map((s: any) => s?.name)
    .filter((n: any) => typeof n === 'string' && n.includes('.'));
  if (!list.length) throw new Error('no_mirrors');
  mirrors = { list, ts: Date.now() };
  return list[0];
}

function classify(tags: string[]): string {
  const t = tags.join(' ');
  if (/\b(scanner|police|sheriff|fire department|dispatch)\b/i.test(t)) return 'scanner';
  if (/\b(airband|aviation|atc|airport)\b/i.test(t)) return 'aviation';
  if (/\b(marine|maritime|vhf|coast guard|sail)\b/i.test(t)) return 'marine';
  if (/\b(emergency|weather|noaa|ham)\b/i.test(t)) return 'emergency';
  if (/\b(news|talk|current affairs)\b/i.test(t)) return 'news';
  return 'music';
}

function normalize(row: any) {
  const url = row.url_resolved || row.url;
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  // radio-browser stores coords as number-or-null — Number(null) would sneak
  // an unlocated station through as (0, 0).
  const lat = row.geo_lat;
  const lng = row.geo_long;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const tags = String(row.tags ?? '').split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
  return {
    id: row.stationuuid,
    name: String(row.name ?? 'Unknown').trim().slice(0, 80),
    url,
    homepage: typeof row.homepage === 'string' && row.homepage.startsWith('http') ? row.homepage : null,
    lat, lng,
    country: row.country ?? null,
    countryCode: row.countrycode ?? null,
    cat: classify(tags),
    tags: tags.slice(0, 6),
    codec: row.codec ?? null,
    bitrate: row.bitrate || null,
    clicks: row.clickcount ?? 0,
  };
}

async function build() {
  const host = await mirror();
  const params = (extra: Record<string, string>) => new URLSearchParams({
    has_geo_info: 'true', is_https: 'true', hidebroken: 'true',
    order: 'clickcount', reverse: 'true', ...extra,
  }).toString();

  const queries: Record<string, string>[] = [{ limit: String(GLOBAL_LIMIT) }];
  for (const tag of SPECIALIST_TAGS) queries.push({ limit: String(TAG_LIMIT), tag });

  const seen = new Set<string>();
  const stations: any[] = [];
  const results = await Promise.allSettled(
    queries.map(q => fetchJson(`https://${host}/json/stations/search?${params(q)}`)),
  );
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
    for (const row of r.value) {
      const s = normalize(row);
      if (!s || !s.id || seen.has(s.id)) continue;
      seen.add(s.id);
      stations.push(s);
      if (stations.length >= MAX_STATIONS) break;
    }
    if (stations.length >= MAX_STATIONS) break;
  }
  const cats: Record<string, number> = {};
  for (const s of stations) cats[s.cat] = (cats[s.cat] ?? 0) + 1;
  return { stations, fetchedAt: Date.now(), stats: { total: stations.length, cats } };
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
    return NextResponse.json({ stations: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

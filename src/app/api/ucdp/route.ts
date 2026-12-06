import { NextResponse } from 'next/server';

/**
 * OSIRIS — UCDP Georeferenced Event Dataset (armed conflict events).
 * Free with registration; needs UCDP_TOKEN env (x-ucdp-access-token).
 */

const TTL = 6 * 3600_000;
const API = 'https://ucdpapi.pcr.uu.se/api/gedevents/24.1';

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const token = process.env.UCDP_TOKEN;
  if (!token) return { events: [], no_key: true };
  const res = await fetch(`${API}?pagesize=500&StartDate=${encodeURIComponent(new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10))}`, {
    headers: { 'x-ucdp-access-token': token },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`UCDP ${res.status}`);
  const json = await res.json();
  const events = (json.Result ?? json.result ?? []).map((e: any) => ({
    id: `ucdp-${e.id}`,
    lat: e.latitude,
    lng: e.longitude,
    country: e.country,
    region: e.region,
    date_start: e.date_start,
    date_end: e.date_end,
    deaths_total: e.deaths_total ?? e.best ?? 0,
    deaths_a: e.deaths_a ?? 0,
    deaths_b: e.deaths_b ?? 0,
    deaths_civilians: e.deaths_civilians ?? 0,
    side_a: e.side_a,
    side_b: e.side_b,
    where: e.where_description || e.where_prec || null,
    source: 'ucdp',
  })).filter((e: any) => Number.isFinite(e.lat) && Number.isFinite(e.lng));
  return { events, total: events.length, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => {
      if (stale) return stale;
      throw e;
    }).finally(() => { inflight = null; });
  try {
    const data = await inflight;
    if ((data as any).no_key) {
      return NextResponse.json({ error: 'no_key', detail: 'UCDP_TOKEN not set — register free at https://ucdpapi.pcr.uu.se' }, { status: 503 });
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

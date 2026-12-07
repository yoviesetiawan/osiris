import { NextResponse } from 'next/server';

/**
 * OSIRIS — ACLED protest / civil unrest events, last 30 days.
 *
 * Free with registration (developer.acleddata.com); needs ACLED_KEY +
 * ACLED_EMAIL env vars. Without them the route returns 503 no_key like the
 * other gated feeds.
 *
 *   GET /api/unrest → { events, total, timestamp }
 */

const TTL = 3 * 3600_000;
const API = 'https://api.acleddata.com/acled/read';

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const key = process.env.ACLED_KEY;
  const email = process.env.ACLED_EMAIL;
  if (!key || !email) return { events: [], no_key: true };

  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const url = `${API}?key=${encodeURIComponent(key)}&email=${encodeURIComponent(email)}`
    + `&event_type=Protests|Riots&event_date=${since}|&event_date_where=>=&limit=1000`
    + `&fields=event_id_cnty|event_date|disorder_type|event_type|sub_event_type|actor1|country|admin1|location|latitude|longitude|fatalities|notes`;
  const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`acled ${res.status}`);
  const json = await res.json();
  const events = (json.data ?? []).map((e: any) => ({
    id: `acled-${e.event_id_cnty}`,
    lat: Number(e.latitude), lng: Number(e.longitude),
    country: e.country, admin1: e.admin1, location: e.location,
    date: e.event_date,
    type: e.event_type, sub_type: e.sub_event_type,
    actor: e.actor1 || null,
    fatalities: Number(e.fatalities) || 0,
    notes: String(e.notes || '').slice(0, 300),
    source: 'acled',
  })).filter((e: any) => Number.isFinite(e.lat) && Number.isFinite(e.lng));
  return { events, total: events.length, timestamp: new Date().toISOString() };
}

export async function GET(req: Request) {
  if (new URL(req.url).searchParams.get('probe') === '1') {
    return NextResponse.json({ configured: !!(process.env.ACLED_KEY && process.env.ACLED_EMAIL) });
  }
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build()
    .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => { if (stale) return stale; throw e; })
    .finally(() => { inflight = null; });
  try {
    const data = await inflight;
    if ((data as any).no_key) {
      return NextResponse.json(
        { error: 'no_key', detail: 'ACLED_KEY + ACLED_EMAIL not set — register free at https://developer.acleddata.com' },
        { status: 503 },
      );
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

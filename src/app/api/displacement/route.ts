import { NextResponse } from 'next/server';

/**
 * OSIRIS — IOM Displacement Tracking Matrix (DTM).
 * Internal displacement events by admin-1 region. Free with DTM_API_KEY.
 */

const TTL = 12 * 3600_000;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const key = process.env.DTM_API_KEY;
  if (!key) return { events: [], no_key: true };
  const res = await fetch('https://dtmapi.iom.int/v3/displacement?pageNumber=0&pageSize=200', {
    headers: { 'Ocp-Apim-Subscription-Key': key },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`DTM ${res.status}`);
  const json = await res.json();
  const items = json.result ?? json.data ?? [];
  const events = items
    .map((d: any) => ({
      id: `dtm-${d.id ?? d.displacementEventId}`,
      lat: d.locationCoordinates?.latitude ?? d.lat,
      lng: d.locationCoordinates?.longitude ?? d.lon ?? d.lng,
      country: d.countryName ?? d.country,
      admin1: d.admin1Name ?? d.admin1,
      figures: d.numberOfIdpIndividuals ?? d.figure ?? null,
      event_type: d.typeOfDisplacement ?? d.type ?? 'displacement',
      reason: d.displacementReason ?? d.reason ?? null,
      date: d.dateOfEvent ?? d.date,
    }))
    .filter((e: any) => Number.isFinite(e.lat) && Number.isFinite(e.lng));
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
      return NextResponse.json({ error: 'no_key', detail: 'DTM_API_KEY not set — free key at https://dtmapi.iom.int' }, { status: 503 });
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

import { NextResponse } from 'next/server';

/**
 * OSIRIS — live squawk emergencies from adsb.lol (free, no key).
 * 7700 general emergency, 7600 radio failure, 7500 hijack.
 */

const TTL = 60_000;
const SQUAWKS = ['7700', '7600', '7500'] as const;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const out: any[] = [];
  const results = await Promise.allSettled(
    SQUAWKS.map((sq) =>
      fetch(`https://api.adsb.lol/v2/squawk/${sq}`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json())
    )
  );
  results.forEach((res, i) => {
    if (res.status !== 'fulfilled') return;
    for (const ac of res.value?.ac ?? []) {
      if (!Number.isFinite(ac.lat) || !Number.isFinite(ac.lon)) continue;
      out.push({
        id: `squawk-${ac.hex}`,
        hex: ac.hex,
        flight: (ac.flight || '').trim() || null,
        registration: ac.r || null,
        type: ac.t || null,
        squawk: SQUAWKS[i],
        emergency: ac.emergency || 'general',
        alt_baro: ac.alt_baro,
        gs: ac.gs ?? null,
        lat: ac.lat,
        lng: ac.lon,
        seen_s: ac.seen_pos ?? null,
      });
    }
  });
  return { aircraft: out, total: out.length, timestamp: new Date().toISOString() };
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

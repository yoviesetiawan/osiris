import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — Upcoming orbital launches (Launch Library 2 / thespacedevs).
 *
 * Keyless, rate-limited to ~15 req/hour anonymous — hence the 30-minute
 * server cache and last-good fallback.
 *
 *   GET /api/launches → { launches: [{ id, name, lat, lng, pad, location,
 *     provider, rocket, mission, missionType, windowStart, windowEnd,
 *     status, live, country }] }
 */

const LL2 = 'https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=60&mode=normal&ordering=net';
const CACHE_TTL = 30 * 60_000;
let cache: { data: any; ts: number } | null = null;

async function build() {
  const res = await stealthFetch(LL2, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`ll2_${res.status}`); }
  const data = await res.json();
  const launches = (data.results || [])
    .filter((l: any) => Number.isFinite(parseFloat(l?.pad?.latitude)) && Number.isFinite(parseFloat(l?.pad?.longitude)))
    .map((l: any) => ({
      id: l.id,
      name: l.name,
      lat: parseFloat(l.pad.latitude),
      lng: parseFloat(l.pad.longitude),
      pad: l.pad?.name || null,
      location: l.pad?.location?.name || null,
      country: l.pad?.country?.name || l.pad?.location?.country_name || null,
      provider: l.launch_service_provider?.name || null,
      rocket: l.rocket?.configuration?.full_name || null,
      mission: l.mission?.name || null,
      missionType: l.mission?.type || null,
      missionDesc: l.mission?.description || null,
      windowStart: l.window_start,
      windowEnd: l.window_end,
      status: l.status?.abbrev || l.status?.name || null,
      live: Boolean(l.webcast_live),
      image: l.image?.image_url || l.pad?.image?.image_url || null,
    }));
  return { launches, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET() {
  if (cache && Date.now() - cache.ts < CACHE_TTL) return NextResponse.json(cache.data);
  try {
    const data = await build();
    cache = { data, ts: Date.now() };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=1800' } });
  } catch {
    if (cache) return NextResponse.json(cache.data);
    return NextResponse.json({ launches: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

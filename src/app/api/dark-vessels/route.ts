import { NextResponse } from 'next/server';
import { allEntries } from '@/lib/sanctions';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — Dark vessels
 *
 * Parity for ARGOS /api/dark-vessels. An SDN-listed vessel that carries an
 * MMSI but is NOT present in the live AIS cache is, as far as public AIS can
 * tell, not broadcasting — either dark, or simply outside receiver coverage.
 * We report the honest version: `status: "not_broadcasting"` with the flag
 * centroid as an approximate position, plus how the determination was made.
 *
 *   GET /api/dark-vessels → { vessels, stats }
 */

const TTL_MS = 120_000;
let cache: { body: unknown; at: number } | null = null;

function mmsiOf(identifiers: string[] | undefined): number | null {
  for (const t of identifiers ?? []) {
    const s = t.trim();
    if (/^\d{9}$/.test(s)) return Number(s);
  }
  return null;
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL_MS) {
    return NextResponse.json(cache.body);
  }
  try {
    const entries = await allEntries();
    const live = (globalThis as { shipsCache?: Map<number, { timestamp?: number }> }).shipsCache ?? new Map();

    const vessels = [];
    let noMmsi = 0;
    for (const e of entries) {
      if (e.schema !== 'Vessel') continue;
      const mmsi = mmsiOf(e.identifiers);
      if (mmsi == null) { noMmsi++; continue; }
      const fix = live.get(mmsi);
      const fresh = fix?.timestamp != null && Date.now() - fix.timestamp < 10 * 60_000;
      if (fresh) continue; // broadcasting → not dark
      const centroid = centroidFor(e.countries[0] ?? null);
      vessels.push({
        id: e.id,
        name: e.name,
        mmsi,
        flag: e.countries[0] ?? null,
        programs: e.programs,
        status: 'not_broadcasting',
        ...(centroid ? { lat: centroid[1], lng: centroid[0], approx: true } : {}),
      });
    }

    const body = {
      vessels,
      stats: {
        sdn_vessels: entries.filter((e) => e.schema === 'Vessel').length,
        without_mmsi: noMmsi,
        not_broadcasting: vessels.length,
        ais_cache_size: live.size,
        caveat: 'Absent from live AIS — dark or out of coverage. Positions are flag-country centroids, not observations.',
      },
      source: 'US OFAC SDN via OpenSanctions + live AIS join',
      timestamp: new Date().toISOString(),
    };
    cache = { body, at: Date.now() };
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=300' },
    });
  } catch (e) {
    return NextResponse.json(
      { error: 'dark-vessels failed', detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}

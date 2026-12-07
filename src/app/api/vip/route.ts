import { NextResponse } from 'next/server';

/**
 * OSIRIS — VIP / government transport aircraft
 *
 * Parity for ARGOS /api/vip. Flags aircraft in the live flights snapshot
 * whose callsign is a government/VIP-transport prefix — the same public
 * signals trackers like dictatoralert use. Detection is callsign-based and
 * labeled as such; no private manifests.
 *
 *   GET /api/vip → { aircraft, total }
 */

// Government / state-transport callsign prefixes (public, well documented):
// RSD Rossiya (RU govt), CTM Cotam (FR), GAF German AF, IAM Italian AF,
// RRR RAF, AME Ejército del Aire (ES), BAF Belgian AF, NAF Dutch AF,
// PLF Polish AF, SVF Swedish AF, DAF Danish AF, NOW Norwegian AF,
// CFC Canadian, ASY Australian, MHV Moldova, FNY French Navy, HUAF
// Hungarian AF, AIO US Army C-20/C-37, PAT US Army Priority Air Transport,
// SAM USAF Special Air Mission, AF1/AF2, EXEC US executive fleet, JAF.
// Civil airline ICAO codes (HVN, SVA, KAC, UAE…) are deliberately excluded —
// they are scheduled passenger flights, not state transport.
const VIP_CALLSIGN = /^(RSD|CTM|GAF|IAM|RRR|AME|BAF|NAF|PLF|SVF|DAF|NOW|CFC|ASY|MHV|FNY|HUAF|AIO|PAT|SAM|EXEC|JAF)\d{0,5}$|^AF[12]$|^EXEC[12]F?$/i;

// Head-of-state / royal flight callsigns that appear verbatim.
const VIP_EXACT = new Set(['AF1', 'AF2', 'EXEC1F', 'EXEC2F', 'SAM1', 'SAM2']);

interface FlightFix {
  callsign?: string;
  registration?: string;
  icao24?: string;
  lat?: number;
  lng?: number;
  alt?: number;
  heading?: number;
  speed_knots?: number;
  model?: string;
  grounded?: boolean;
  category?: string;
}

const TTL_MS = 90_000;
let cache: { body: unknown; at: number } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < TTL_MS) {
    return NextResponse.json(cache.body);
  }
  try {
    const data = (globalThis as { __osirisFlights?: Record<string, unknown> }).__osirisFlights;
    const aircraft: Record<string, unknown>[] = [];
    if (data) {
      for (const group of ['commercial_flights', 'private_flights', 'private_jets', 'military_flights']) {
        const rows = data[group];
        if (!Array.isArray(rows)) continue;
        for (const f of rows as FlightFix[]) {
          const cs = (f.callsign ?? '').trim().toUpperCase();
          if (!cs || f.grounded) continue;
          if (!VIP_EXACT.has(cs) && !VIP_CALLSIGN.test(cs)) continue;
          aircraft.push({
            callsign: cs,
            registration: f.registration && f.registration !== 'N/A' ? f.registration : null,
            icao24: f.icao24 ?? null,
            model: f.model ?? null,
            lat: f.lat ?? null,
            lng: f.lng ?? null,
            alt: f.alt ?? null,
            heading: f.heading ?? null,
            speed_knots: f.speed_knots ?? null,
            feed_group: group,
            detection: 'callsign_prefix',
          });
        }
      }
    }
    const body = {
      aircraft,
      total: aircraft.length,
      detection: 'Government/VIP transport callsign prefixes over the live ADS-B snapshot — heuristic, not a manifest.',
      source: 'OSIRIS flights feed (adsb.lol / OpenSky / tar1090)',
      timestamp: new Date().toISOString(),
    };
    cache = { body, at: Date.now() };
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' },
    });
  } catch (e) {
    return NextResponse.json(
      { error: 'vip failed', detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}

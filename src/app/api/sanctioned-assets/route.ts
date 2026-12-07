import { NextResponse } from 'next/server';
import { allEntries, type SanctionEntry } from '@/lib/sanctions';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — Sanctioned Assets (vessels + aircraft)
 *
 * OFAC SDN Vessel/Airplane entries carry MMSI, IMO and registration tokens in
 * their identifiers. Vessels are joined onto the live AIS cache by MMSI and
 * aircraft onto the flights snapshot by tail number / ICAO24 — sanctioned
 * assets that are actively broadcasting show up at their real position; the
 * rest are listed position-less in `unlocated`.
 *
 *   GET /api/sanctioned-assets → { vessels, aircraft, stats }
 */

const TTL_MS = 60_000;
let cached: { body: unknown; at: number } | null = null;

interface VesselAsset {
  id: string;
  name: string;
  mmsi: number | null;
  imo: string | null;
  callsign: string | null;
  flag: string | null;
  programs: string[];
  sanctions: string;
  lat?: number;
  lng?: number;
  live?: boolean;
  approx?: boolean;
}

interface AircraftAsset {
  id: string;
  name: string;
  tail: string | null;
  icao24: string | null;
  countries: string[];
  programs: string[];
  sanctions: string;
  lat?: number;
  lng?: number;
  live?: boolean;
  approx?: boolean;
}

/** OFAC packs "MMSI;CALLSIGN;IMOxxx" style tokens; sometimes just IMO. */
function vesselIds(e: SanctionEntry) {
  let mmsi: number | null = null;
  let imo: string | null = null;
  let callsign: string | null = null;
  for (const t of e.identifiers ?? []) {
    const s = t.trim();
    if (/^IMO\d{7}$/i.test(s)) imo = s.toUpperCase();
    else if (/^\d{9}$/.test(s) && !mmsi) mmsi = Number(s);
    else if (!callsign && /^[A-Z0-9]{3,9}$/.test(s) && /\D/.test(s)) callsign = s;
  }
  return { mmsi, imo, callsign };
}

/** Tail numbers come through as identifiers like "RA-76533", "EP-SIB". */
function aircraftIds(e: SanctionEntry) {
  let tail: string | null = null;
  let icao24: string | null = null;
  for (const t of e.identifiers ?? []) {
    const s = t.trim();
    if (/^[0-9a-f]{6}$/i.test(s) && /[a-f]/i.test(s)) icao24 ??= s.toLowerCase();
    else if (/^[A-Z0-9]{1,3}-[A-Z0-9]{2,7}$/.test(s) && /\D/.test(s.replace('-', ''))) tail ??= s.toUpperCase();
    else if (/^[A-Z]{1,2}\d{3,6}[A-Z]?$/.test(s)) tail ??= s;
    else if (/^N\d[A-Z0-9]{0,5}$/.test(s)) tail ??= s;
  }
  return { tail, icao24 };
}

interface ShipFix { lat?: number; lng?: number; lon?: number; timestamp?: number }
interface FlightFix { lat?: number; lng?: number; lon?: number; registration?: string; icao24?: string }

function liveVesselPositions(): Map<number, ShipFix> {
  const cache = (globalThis as { shipsCache?: Map<number, ShipFix> }).shipsCache;
  return cache ?? new Map();
}

function liveFlightIndex(): { byTail: Map<string, FlightFix>; byIcao: Map<string, FlightFix> } {
  const data = (globalThis as { __osirisFlights?: Record<string, unknown> }).__osirisFlights;
  const byTail = new Map<string, FlightFix>();
  const byIcao = new Map<string, FlightFix>();
  if (!data) return { byTail, byIcao };
  const groups = ['commercial_flights', 'private_flights', 'private_jets', 'military_flights'];
  for (const g of groups) {
    const rows = data[g];
    if (!Array.isArray(rows)) continue;
    for (const f of rows as FlightFix[]) {
      if (f.registration && f.registration !== 'N/A') byTail.set(f.registration.toUpperCase(), f);
      if (f.icao24) byIcao.set(f.icao24.toLowerCase(), f);
    }
  }
  return { byTail, byIcao };
}

async function build() {
  const entries = await allEntries();
  const ships = liveVesselPositions();
  const flights = liveFlightIndex();
  const now = Date.now();

  const vessels: VesselAsset[] = [];
  const aircraft: AircraftAsset[] = [];
  let vesselsLive = 0, aircraftLive = 0;

  for (const e of entries) {
    if (e.schema === 'Vessel') {
      const ids = vesselIds(e);
      const fix = ids.mmsi != null ? ships.get(ids.mmsi) : undefined;
      const lat = fix?.lat;
      const lng = fix?.lng ?? fix?.lon;
      const live = typeof lat === 'number' && typeof lng === 'number'
        && (!fix?.timestamp || now - fix.timestamp < 10 * 60_000);
      if (live) vesselsLive++;
      // No live fix → park the asset on its flag-country centroid so the map
      // still shows it; `approx` marks the position as derived, not observed.
      const centroid = !live ? centroidFor(e.countries[0] ?? null) : null;
      vessels.push({
        id: e.id, name: e.name, mmsi: ids.mmsi, imo: ids.imo, callsign: ids.callsign,
        flag: e.countries[0] ?? null, programs: e.programs, sanctions: e.sanctions,
        ...(live ? { lat, lng, live: true } : centroid ? { lat: centroid[1], lng: centroid[0], approx: true } : {}),
      });
    } else if (e.schema === 'Airplane') {
      const ids = aircraftIds(e);
      // OFAC puts the registration in the name itself ("EP-MOF", "EX-301",
      // "YV3033") and leaves identifiers to serial numbers. Fall back to
      // name-as-tail covering dashed and compact formats.
      if (!ids.tail && /^(?:[A-Z0-9]{1,3}-[A-Z0-9]{2,7}|[A-Z]{1,3}\d{3,6}[A-Z]?|N\d[A-Z0-9]{0,5})$/.test(e.name)) {
        ids.tail = e.name.toUpperCase();
      }
      const fix = (ids.tail ? flights.byTail.get(ids.tail) : undefined)
        ?? (ids.icao24 ? flights.byIcao.get(ids.icao24) : undefined);
      const lat = fix?.lat;
      const lng = fix?.lng ?? fix?.lon;
      const live = typeof lat === 'number' && typeof lng === 'number';
      if (live) aircraftLive++;
      const centroid = !live ? centroidFor(e.countries[0] ?? null) : null;
      aircraft.push({
        id: e.id, name: e.name, tail: ids.tail, icao24: ids.icao24,
        countries: e.countries, programs: e.programs, sanctions: e.sanctions,
        ...(live ? { lat, lng, live: true } : centroid ? { lat: centroid[1], lng: centroid[0], approx: true } : {}),
      });
    }
  }

  return {
    vessels,
    aircraft,
    stats: {
      vessels_total: vessels.length,
      vessels_live: vesselsLive,
      aircraft_total: aircraft.length,
      aircraft_live: aircraftLive,
      ais_cache_size: ships.size,
    },
    source: 'US OFAC SDN via OpenSanctions (CC-BY 4.0) + live AIS/ADS-B join',
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (!cached || Date.now() - cached.at > TTL_MS) {
    try {
      cached = { body: await build(), at: Date.now() };
    } catch (e) {
      return NextResponse.json(
        { error: 'sanctioned-assets build failed', detail: e instanceof Error ? e.message : String(e) },
        { status: 502 },
      );
    }
  }
  return NextResponse.json(cached.body, {
    headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' },
  });
}

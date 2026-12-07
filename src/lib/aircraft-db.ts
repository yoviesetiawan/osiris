/**
 * Offline ICAO24 aircraft registry, for filling in what the live feeds omit.
 *
 * OpenSky's state vector carries no type code and no registration, which is
 * why most flights arrive with `model: "Unknown"` while adsb.fi's feeds only
 * have them for the aircraft they choose to include. wiedehopf's tar1090-db
 * is the registry the readsb/tar1090 ecosystem itself ships with: ~650K
 * airframes keyed by ICAO24, each with registration, ICAO type designator,
 * full model name and operator. A lookup turns an anonymous hex into
 * "N628TS · G650 · Gulfstream Aerospace G650 ER" without a per-aircraft call.
 *
 * The file is a gzipped semicolon CSV (~9 MB on the wire). It is fetched once,
 * parsed into a Map keyed by lowercase hex, and refreshed lazily every 24h —
 * the same single-flight, keep-the-stale-copy pattern as the sanctions list.
 */

import zlib from 'zlib';

const DB_URL =
  'https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz';

const TTL_MS = 24 * 60 * 60 * 1000;

export interface AircraftIdentity {
  registration: string | null;
  /** ICAO type designator, e.g. "B738", "G650", "H60". */
  typeCode: string | null;
  /** Full model name, e.g. "BOEING 737-800". */
  typeName: string | null;
  owner: string | null;
}

interface Cache {
  map: Map<string, AircraftIdentity>;
  fetchedAt: number;
}

const FAIL_BACKOFF_MS = 10 * 60 * 1000;

let cache: Cache | null = null;
let inflight: Promise<Map<string, AircraftIdentity>> | null = null;
let failedAt = 0;

function parse(text: string): Map<string, AircraftIdentity> {
  // Columns: icao24 ; registration ; type ; dbFlags ; name ; year ; owner ;
  const map = new Map<string, AircraftIdentity>();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const c = line.split(';');
    const hex = c[0]?.trim().toLowerCase();
    if (!hex) continue;
    const typeCode = c[2]?.trim() || null;
    const typeName = c[4]?.trim() || null;
    const registration = c[1]?.trim() || null;
    // The last column is a flag like "Miscode - BOTSWANA" on many rows, not a
    // real operator — keep it only when it doesn't carry that marker.
    const rawOwner = c[6]?.trim() || '';
    const owner = rawOwner && !rawOwner.startsWith('Miscode') ? rawOwner : null;
    if (!typeCode && !typeName && !registration && !owner) continue;
    map.set(hex, { registration, typeCode, typeName, owner });
  }
  return map;
}

async function load(): Promise<Map<string, AircraftIdentity>> {
  if (cache && Date.now() - cache.fetchedAt < TTL_MS) return cache.map;
  if (inflight) return inflight;
  if (Date.now() - failedAt < FAIL_BACKOFF_MS) return cache?.map ?? new Map();

  inflight = (async () => {
    try {
      const res = await fetch(DB_URL, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`tar1090-db HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const text = zlib.gunzipSync(buf).toString('utf8');
      const map = parse(text);
      if (map.size < 100_000) throw new Error(`tar1090-db parse gave ${map.size} rows`);
      cache = { map, fetchedAt: Date.now() };
    } catch (e) {
      console.warn('[aircraft-db]', e);
      failedAt = Date.now();
    } finally {
      inflight = null;
    }
    return cache?.map ?? new Map();
  })();

  return inflight;
}

/** The registry row for one ICAO24 hex, or null when the DB is unavailable. */
export async function aircraftIdentity(icao24: string): Promise<AircraftIdentity | null> {
  const map = await load();
  return map.get(icao24.trim().toLowerCase()) ?? null;
}

/**
 * Enrich a flights-feed record in place: fills `model` (type code),
 * `model_name`, `registration` and `operator` where the feed left them blank.
 * The whole snapshot is enriched in one pass against the shared registry.
 */
export function enrichFlight<F extends { icao24?: string; model?: string; registration?: string }>(
  flight: F,
  map: Map<string, AircraftIdentity>,
): void {
  if (!flight.icao24) return;
  const id = map.get(flight.icao24.toLowerCase());
  if (!id) return;
  if ((!flight.model || flight.model === 'Unknown') && id.typeCode) flight.model = id.typeCode;
  if ((!flight.registration || flight.registration === 'N/A') && id.registration) {
    flight.registration = id.registration;
  }
  const f = flight as any;
  if (f.model_name == null) f.model_name = id.typeName || null;
  if (f.operator == null) f.operator = id.owner || null;
}

/** The parsed registry, for callers that enrich a whole array themselves. */
export async function aircraftDb(): Promise<Map<string, AircraftIdentity>> {
  return load();
}

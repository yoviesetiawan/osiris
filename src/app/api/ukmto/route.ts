import { NextResponse } from 'next/server';

/**
 * OSIRIS — UKMTO maritime incident reports.
 * sccd.royalnavy.mod.uk blocks automated clients; hormuz.data-tracking.net
 * republishes the same reports (Open Government Licence / CC BY 4.0) as a
 * compressed table that refreshes ~30 min. Upstream asks clients not to poll
 * faster, so TTL is 35 min.
 */

const API = 'https://hormuz.data-tracking.net/api/incidents';
const TTL = 35 * 60_000;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

/** The republisher's `ts` drifts from UKMTO's stated time by up to ~31h;
 *  the report text wins when it parses. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const STATED = /Incident\s+date:?\s*(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4}|\d{2})\.?\s*Incident\s+time:?\s*(\d{2})(\d{2})(?!\d)/i;

function statedTime(text: string): number | null {
  const m = STATED.exec(text);
  if (!m) return null;
  const [day, month, year, hh, mm] = [Number(m[1]), MONTHS.indexOf(m[2].toLowerCase()),
    m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[4]), Number(m[5])];
  if (month < 0 || hh > 23 || mm > 59) return null;
  const ms = Date.UTC(year, month, day, hh, mm);
  return new Date(ms).getUTCDate() === day ? ms : null;
}

function decode(value: any): any[] {
  const t = value?.t;
  if (!value || value.v !== 1 || !t || !Array.isArray(t.c) || !Array.isArray(t.k) || !Array.isArray(t.r) || !Array.isArray(value.s)) {
    throw new Error('bad snapshot');
  }
  if (t.r.length > 3000) throw new Error('snapshot too large');
  const col = Object.fromEntries(t.c.map((name: string, i: number) => [name, i]));
  for (const req of ['id', 'type', 'lat', 'lon', 'ts', 'place', 'text']) {
    if (!Number.isInteger(col[req])) throw new Error(`missing column ${req}`);
  }
  const textCols = new Set(t.k);
  return t.r.map((row: any[]) => {
    if (!Array.isArray(row) || row.length !== t.c.length) throw new Error('bad row');
    const out: Record<string, any> = {};
    for (const name of t.c) {
      const ci = col[name];
      const cell = row[ci];
      out[name] = textCols.has(ci)
        ? (Number.isInteger(cell) && cell >= 0 && cell < value.s.length ? value.s[cell] : null)
        : cell;
    }
    return out;
  });
}

async function build() {
  const res = await fetch(API, { headers: { 'User-Agent': 'OSIRIS/1.0' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`UKMTO ${res.status}`);
  const value = await res.json();
  const incidents = decode(value)
    .filter((r: any) => /^UKMTO-\d+$/.test(String(r.id)) && Number.isFinite(r.lat) && Number.isFinite(r.lon))
    .map((r: any) => ({
      id: `ukmto-${String(r.id).slice(6)}`,
      incident_number: Number(String(r.id).slice(6)),
      type: String(r.type || 'incident'),
      lat: r.lat,
      lng: r.lon,
      place: String(r.place || ''),
      vessel_type: r.vessel_type || null,
      fire: !!r.fire, sunk: !!r.sunk, abandoned: !!r.abandoned,
      casualty: !!r.casualty, time_late: !!r.time_late,
      text: String(r.text || '').slice(0, 800),
      ts: statedTime(String(r.text || '')) ?? (Number.isFinite(r.ts) ? r.ts * 1000 : null),
    }))
    .sort((a: any, b: any) => (b.ts ?? 0) - (a.ts ?? 0));
  return { incidents, total: incidents.length, built: value.built ? new Date(value.built * 1000).toISOString() : null, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  if (!inflight) {
    inflight = build()
      .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
      .catch((e) => { if (stale) return stale; throw e; })
      .finally(() => { inflight = null; });
  }
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

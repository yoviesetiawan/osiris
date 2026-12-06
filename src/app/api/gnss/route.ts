import { NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — GNSS interference map (gpsjam.org's own daily dataset).
 *
 * gpsjam.org publishes its aggregated H3 res-4 hexagons as a public CSV,
 * refreshed once a day shortly after 00:00 UTC — full global coverage of
 * ~46k cells from airplanes.live + ADS-B Exchange receivers. Each row is
 * `hex,count_good_aircraft,count_bad_aircraft`; the published banding is
 * 2% / 10% of bad aircraft after discounting one.
 *
 *   GET /api/gnss        → latest day's cells
 *   GET /api/gnss?date=YYYY-MM-DD → that day's cells
 *
 * Cells are sent compactly as [h3index, good, bad] — the client computes
 * polygon boundaries with h3-js, which keeps a 46k-cell day to ~1.5 MB.
 */

const BASE = 'https://gpsjam.org/data';
const MANIFEST_TTL = 60 * 60_000; // manifest only changes once a day
const DAY_TTL = 12 * 60 * 60_000; // a finished day never changes

let manifestCache: { date: string; ts: number } | null = null;
const dayCache = new Map<string, { data: any; ts: number }>();

const MEDIUM_PCT = 2;
const HIGH_PCT = 10;

async function fetchText(url: string): Promise<string> {
  const res = await stealthFetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`upstream_${res.status}`); }
  return res.text();
}

async function latestDate(): Promise<string> {
  if (manifestCache && Date.now() - manifestCache.ts < MANIFEST_TTL) return manifestCache.date;
  const csv = await fetchText(`${BASE}/manifest.csv`);
  const lines = csv.trim().split('\n');
  const date = lines[lines.length - 1].split(',')[0].trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('manifest_parse');
  manifestCache = { date, ts: Date.now() };
  return date;
}

function parseDay(csv: string) {
  const cells: [string, number, number][] = [];
  const lines = csv.trim().split('\n');
  for (let i = 1; i < lines.length; i++) { // skip header
    const parts = lines[i].split(',');
    if (parts.length < 3) continue;
    const good = parseInt(parts[1], 10);
    const bad = parseInt(parts[2], 10);
    if (!parts[0] || !Number.isFinite(good) || !Number.isFinite(bad)) continue;
    cells.push([parts[0], good, bad]);
  }
  return cells;
}

async function build(date: string) {
  const csv = await fetchText(`${BASE}/${date}-h3_4.csv`);
  const cells = parseDay(csv).map(([h3, good, bad]) => {
    // gpsjam formula: discount one bad aircraft, then 2% / 10% bands.
    const pct = bad > 0 ? (100 * Math.max(0, bad - 1)) / (good + bad) : 0;
    return { h3, good, bad, pct: Math.round(pct * 10) / 10, band: pct >= HIGH_PCT ? 'high' : pct >= MEDIUM_PCT ? 'medium' : 'low' };
  });
  const stats = {
    total: cells.length,
    medium: cells.filter(c => c.band === 'medium').length,
    high: cells.filter(c => c.band === 'high').length,
  };
  return { date, stats, cells, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const requested = sp.get('date');
  const date = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : null;

  try {
    const target = date ?? (await latestDate());
    const hit = dayCache.get(target);
    if (hit && Date.now() - hit.ts < DAY_TTL) {
      return NextResponse.json(hit.data, { headers: { 'Cache-Control': 'public, max-age=3600' } });
    }
    const data = await build(target);
    dayCache.set(target, { data, ts: Date.now() });
    // Yesterday's entries are dead weight once a new day lands.
    if (dayCache.size > 4) {
      const oldest = [...dayCache.keys()][0];
      if (oldest !== target) dayCache.delete(oldest);
    }
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  } catch (e) {
    const stale = date ? dayCache.get(date) : null;
    if (stale) return NextResponse.json(stale.data);
    return NextResponse.json({ cells: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

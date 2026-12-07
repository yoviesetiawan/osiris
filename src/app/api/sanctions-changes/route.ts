import { NextRequest, NextResponse } from 'next/server';
import { allEntries } from '@/lib/sanctions';

/**
 * OSIRIS — OFAC SDN changes feed
 *
 * Parity for ARGOS /api/sanctions/changes: entries newly listed
 * (`first_seen`) or amended (`last_change`) inside a window. Both columns
 * come straight from the OpenSanctions mirror of the SDN list.
 *
 *   GET /api/sanctions-changes?days=90&limit=500
 */

const TTL_MS = 3600_000;
let cache: { body: unknown; at: number; key: string } | null = null;

export async function GET(req: NextRequest) {
  const days = Math.min(Math.max(Number(req.nextUrl.searchParams.get('days')) || 90, 1), 730);
  const limit = Math.min(Number(req.nextUrl.searchParams.get('limit')) || 500, 2000);
  const key = `${days}:${limit}`;

  if (cache && cache.key === key && Date.now() - cache.at < TTL_MS) {
    return NextResponse.json(cache.body);
  }

  try {
    const entries = await allEntries();
    const cutoff = Date.now() - days * 86_400_000;
    const within = (iso?: string) => iso != null && Date.parse(iso) >= cutoff;

    const added: unknown[] = [];
    const changed: unknown[] = [];
    for (const e of entries) {
      const isNew = within(e.first_seen);
      const isMod = !isNew && within(e.last_change);
      if (!isNew && !isMod) continue;
      const rec = {
        id: e.id,
        schema: e.schema,
        name: e.name,
        countries: e.countries,
        programs: e.programs,
        sanctions: e.sanctions,
        first_seen: e.first_seen ?? null,
        last_change: e.last_change ?? null,
      };
      (isNew ? added : changed).push(rec);
    }

    const body = {
      days,
      added: added.slice(0, limit),
      changed: changed.slice(0, limit),
      total_added: added.length,
      total_changed: changed.length,
      source: 'US OFAC SDN via OpenSanctions (CC-BY 4.0) — first_seen/last_change columns',
      timestamp: new Date().toISOString(),
    };
    cache = { body, at: Date.now(), key };
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200' },
    });
  } catch (e) {
    return NextResponse.json(
      { error: 'sanctions-changes failed', detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}

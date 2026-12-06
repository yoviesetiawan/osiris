import { NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { listSources, platformStats } from '@/lib/indonesia/repo';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/indonesia/sources — the CCTV Indonesia source registry: every
 * recorded source with its access classification, provenance, region links,
 * index endpoints, and platform/region statistics. Read-only.
 */
export async function GET() {
  try {
    const db = ensurePlatformDb();
    return NextResponse.json(ok({
      sources: listSources(db),
      stats: platformStats(db),
    }));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

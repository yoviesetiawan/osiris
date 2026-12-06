import { NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { dataQualityReport } from '@/lib/indonesia/pipeline';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/indonesia/quality — live data-quality audit: missing regions,
 * invalid URLs, cross-source duplicate endpoints, evidence gaps,
 * verification freshness, and confidence scoring. Read-only.
 */
export async function GET() {
  try {
    const db = ensurePlatformDb();
    return NextResponse.json(ok(dataQualityReport(db)));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

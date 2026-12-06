import { NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { coverageMatrix } from '@/lib/indonesia/coverage';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/indonesia/coverage — province/city coverage matrix and gaps.
 * Read-only. Gaps are provinces or cities/regencies with zero recorded sources.
 */
export async function GET() {
  try {
    const db = ensurePlatformDb();
    return NextResponse.json(ok(coverageMatrix(db)));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

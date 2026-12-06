import { NextRequest, NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { endpointHealth, endpointHealthHistory } from '@/lib/indonesia/health';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/indonesia/health — endpoint health matrix: current status per
 * endpoint with uptime statistics from the append-only history.
 * Filters: ?status=ONLINE&source=<id>. ?endpoint=<id> returns that endpoint's
 * check history instead of the matrix.
 */
export async function GET(req: NextRequest) {
  try {
    const db = ensurePlatformDb();
    const q = req.nextUrl.searchParams;
    const endpoint = q.get('endpoint');
    if (endpoint) {
      const id = Number(endpoint);
      if (!Number.isInteger(id) || id <= 0) {
        return NextResponse.json(fail('bad-request', 'endpoint must be a positive integer'), { status: 400 });
      }
      return NextResponse.json(ok({ endpointId: id, history: endpointHealthHistory(db, id) }));
    }

    let rows = endpointHealth(db);
    const status = q.get('status');
    const source = q.get('source');
    if (status) rows = rows.filter(r => r.status === status);
    if (source) rows = rows.filter(r => r.sourceId === source);

    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const responseTimes = rows.map(r => r.responseMs).filter((v): v is number => v !== null);
    const avgResponseMs = responseTimes.length
      ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
      : null;

    return NextResponse.json(ok({
      endpoints: rows,
      stats: {
        total: rows.length,
        byStatus,
        online: rows.filter(r => r.status === 'ONLINE').length,
        avgResponseMs,
        withHistory: rows.filter(r => r.checksTotal > 0).length,
        neverChecked: rows.filter(r => r.checksTotal === 0).length,
      },
    }));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

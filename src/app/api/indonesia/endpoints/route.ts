import { NextRequest, NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { listEndpointInventory } from '@/lib/indonesia/endpoints';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/indonesia/endpoints — the endpoint inventory: every recorded API
 * endpoint with its classified protocol, authentication requirement, access
 * requirement, observed metadata, and evidence count. Read-only. Optional
 * filters: ?protocol=hls&auth=none&access=RESTRICTED&source=<id>.
 */
export async function GET(req: NextRequest) {
  try {
    const db = ensurePlatformDb();
    let rows = listEndpointInventory(db);
    const q = req.nextUrl.searchParams;
    const protocol = q.get('protocol');
    const auth = q.get('auth');
    const access = q.get('access');
    const source = q.get('source');
    if (protocol) rows = rows.filter(r => r.protocol === protocol);
    if (auth) rows = rows.filter(r => r.auth_method === auth);
    if (access) rows = rows.filter(r => r.access_class === access);
    if (source) rows = rows.filter(r => r.source_id === source);

    const tally = (key: (r: (typeof rows)[number]) => string | null) => {
      const out: Record<string, number> = {};
      for (const r of rows) {
        const k = key(r);
        if (k) out[k] = (out[k] ?? 0) + 1;
      }
      return out;
    };

    return NextResponse.json(ok({
      endpoints: rows,
      stats: {
        total: rows.length,
        byProtocol: tally(r => r.protocol),
        byAuthMethod: tally(r => r.auth_method),
        byAccessRequirement: tally(r => r.access_requirement),
        classified: rows.filter(r => r.classified_at).length,
        inspected: rows.filter(r => r.http_status !== null).length,
        withoutEvidence: rows.filter(r => r.evidence_count === 0).length,
      },
    }));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

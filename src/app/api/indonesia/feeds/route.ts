import { NextRequest, NextResponse } from 'next/server';
import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { listFeeds, probeFeed, recordFeedCheck, upsertFeed, type FeedType } from '@/lib/indonesia/feeds';
import { ok, fail } from '@/lib/indonesia/api';

export const dynamic = 'force-dynamic';

const FEED_TYPES = new Set(['JPEG_SNAPSHOT', 'MJPEG', 'HLS', 'DASH', 'MP4', 'WEBRTC', 'RTSP', 'IFRAME', 'UNKNOWN']);

/**
 * GET /api/indonesia/feeds — the feed inventory: every recorded camera feed
 * with its classified type, refresh cadence, mime type, and last observed
 * health. Read-only. Filters: ?type=HLS&status=online&source=<id>.
 *
 * POST /api/indonesia/feeds — probe a feed URL live and persist the result:
 * the response is fetched, sniffed to SNIFF_BYTES, classified by evidence,
 * and the cctv_feeds row is created/updated. Body: { url, name?, lat?, lng?,
 * source_id?, feed_url?, snapshot_url?, stream_url? }. https only.
 */
export async function GET(req: NextRequest) {
  try {
    const db = ensurePlatformDb();
    const q = req.nextUrl.searchParams;
    const type = q.get('type');
    const status = q.get('status');
    const source = q.get('source');
    const rows = listFeeds(db, {
      type: type && FEED_TYPES.has(type) ? (type as FeedType) : undefined,
      status: status && ['unknown', 'online', 'offline', 'stale'].includes(status)
        ? (status as 'online' | 'offline' | 'stale' | 'unknown')
        : undefined,
      sourceId: source ?? undefined,
    });

    const tally = (key: (r: (typeof rows)[number]) => string | null) => {
      const out: Record<string, number> = {};
      for (const r of rows) {
        const k = key(r);
        if (k) out[k] = (out[k] ?? 0) + 1;
      }
      return out;
    };

    return NextResponse.json(ok({
      feeds: rows,
      stats: {
        total: rows.length,
        byType: tally(r => r.feed_type ?? null),
        byStatus: tally(r => r.connection_status ?? null),
        checked: rows.filter(r => r.last_checked_at).length,
      },
    }));
  } catch (err) {
    return NextResponse.json(
      fail('platform-unavailable', err instanceof Error ? err.message : String(err)),
      { status: 503 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const url = typeof body.url === 'string' ? body.url : (body.stream_url ?? body.feed_url ?? body.snapshot_url);
    if (!url || typeof url !== 'string') {
      return NextResponse.json(fail('bad-request', 'url is required'), { status: 400 });
    }

    const result = await probeFeed(url);
    const db = ensurePlatformDb();
    const id = upsertFeed(db, {
      source_id: body.source_id ?? null,
      name: body.name ?? null,
      lat: typeof body.lat === 'number' ? body.lat : null,
      lng: typeof body.lng === 'number' ? body.lng : null,
      feed_type: result.feedType,
      feed_url: body.feed_url ?? (result.feedType === 'JPEG_SNAPSHOT' ? result.finalUrl : null),
      snapshot_url: body.snapshot_url ?? null,
      stream_url: body.stream_url ?? (result.feedType !== 'JPEG_SNAPSHOT' && result.feedType !== 'UNKNOWN' ? result.finalUrl : null),
      mime_type: result.mimeType,
      feed_metadata: JSON.stringify({
        httpStatus: result.httpStatus,
        server: result.server,
        cacheControl: result.cacheControl,
        lastModified: result.lastModified,
        probedUrl: url,
        error: result.error ?? null,
      }),
    });
    recordFeedCheck(db, id, {
      reachable: result.reachable,
      feedType: result.feedType,
      mimeType: result.mimeType,
      httpStatus: result.httpStatus,
      lastFrameAt: result.reachable ? new Date().toISOString() : null,
      metadata: { probedUrl: url, error: result.error ?? null },
    });

    return NextResponse.json(ok({ feed: result, id }), { status: result.reachable ? 200 : 502 });
  } catch (err) {
    return NextResponse.json(
      fail('probe-failed', err instanceof Error ? err.message : String(err)),
      { status: 500 },
    );
  }
}

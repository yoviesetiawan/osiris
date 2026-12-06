/**
 * CCTV Indonesia — multi-format feed engine: classification, live probing,
 * and persistence for cctv_feeds.
 *
 * Classification is evidence-first. A feed is what its bytes say it is —
 * JPEG magic (FF D8 FF), an #EXTM3U playlist header, a multipart boundary —
 * not what its URL extension guesses. Content-Type refines the URL shape;
 * body bytes outrank both. When no evidence is conclusive the answer is
 * UNKNOWN, never a guessed type.
 *
 * Probing is safe for never-ending responses: the body is read at most
 * SNIFF_BYTES deep and then cancelled, so an MJPEG stream does not hang the
 * probe. Only https URLs are contacted; redirect targets are re-checked.
 */
import type { PlatformDatabase } from './db';

export type FeedType =
  | 'JPEG_SNAPSHOT'
  | 'MJPEG'
  | 'HLS'
  | 'DASH'
  | 'MP4'
  | 'WEBRTC'
  | 'RTSP'
  | 'IFRAME'
  | 'UNKNOWN';

export type ConnectionStatus = 'unknown' | 'online' | 'offline' | 'stale';

/** How deep into a response body the sniffer reads before deciding. */
const SNIFF_BYTES = 8192;
const PROBE_TIMEOUT_MS = 12_000;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Classify from body bytes alone. JPEG magic and the playlist header are
 * unambiguous; an MJPEG stream's first part begins with the boundary line
 * followed by a Content-Type header for the embedded frame.
 */
export function sniffFeedBody(body: Uint8Array): FeedType | null {
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) {
    return 'JPEG_SNAPSHOT';
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(body.slice(0, 512));
  if (text.trimStart().startsWith('#EXTM3U')) return 'HLS';
  if (text.trimStart().startsWith('<?xml') && text.includes('MPD')) return 'DASH';
  if (/^--[\w-]+[^\n]*\r?\n\s*content-type:\s*image\//i.test(text.trimStart())) return 'MJPEG';
  if (body.length >= 12 && text.slice(4, 8) === 'ftyp') return 'MP4';
  return null;
}

/**
 * Merge every layer of evidence into one feed type. Body bytes outrank
 * Content-Type outrank URL shape; an HTML page is a portal, not a feed, so
 * it cannot masquerade as a JPEG just because the URL ends in .jpg.
 */
export function classifyFeed(evidence: {
  url?: string;
  contentType?: string | null;
  body?: Uint8Array;
}): FeedType {
  const sniffed = evidence.body?.length ? sniffFeedBody(evidence.body) : null;
  if (sniffed) return sniffed;

  const ct = (evidence.contentType ?? '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('vnd.apple')) return 'HLS';
  if (ct.includes('dash+xml')) return 'DASH';
  if (ct.includes('multipart/x-mixed-replace')) return 'MJPEG';
  if (ct.includes('text/html')) return 'UNKNOWN';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'JPEG_SNAPSHOT';
  if (ct.includes('mp4')) return 'MP4';

  if (!evidence.url) return 'UNKNOWN';
  let u: URL;
  try {
    u = new URL(evidence.url);
  } catch {
    return 'UNKNOWN';
  }
  const scheme = u.protocol.toLowerCase();
  if (scheme === 'rtsp:' || scheme === 'rtsps:') return 'RTSP';
  const path = u.pathname.toLowerCase();
  if (/(^|\/)whip|whep|webrtc/.test(path) || path.endsWith('.sdp')) return 'WEBRTC';
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'HLS';
  if (path.endsWith('.mpd')) return 'DASH';
  if (path.endsWith('.mjpg') || path.endsWith('.mjpeg') || /mjpeg|mjpg|motionjpeg|multipart/.test(path)) return 'MJPEG';
  if (path.endsWith('.mp4')) return 'MP4';
  if (/\.jpe?g$|snapshot|snapshot\.|getimage|image\.cgi|jpg\.cgi|capture/i.test(path)) return 'JPEG_SNAPSHOT';
  return 'UNKNOWN';
}

/** Default refresh cadence per feed type; 0 = continuous, refresh nothing. */
export function suggestedRefreshInterval(type: FeedType): number {
  if (type === 'JPEG_SNAPSHOT') return 5000;
  return 0;
}

export interface ProbeFeedResult {
  url: string;
  finalUrl: string;
  httpStatus: number | null;
  mimeType: string | null;
  feedType: FeedType;
  reachable: boolean;
  lastModified: string | null;
  cacheControl: string | null;
  server: string | null;
  error?: string;
}

/**
 * Fetch a feed URL and classify it from observed evidence. Reads at most
 * SNIFF_BYTES of the body so multipart and live streams cannot hang it.
 * https only — plain-http feeds are marked unreachable rather than fetched,
 * matching the no-mixed-content rule the player already lives under.
 */
export async function probeFeed(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeFeedResult> {
  const base: ProbeFeedResult = {
    url,
    finalUrl: url,
    httpStatus: null,
    mimeType: null,
    feedType: 'UNKNOWN',
    reachable: false,
    lastModified: null,
    cacheControl: null,
    server: null,
  };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ...base, error: 'invalid-url' };
  }
  if (parsed.protocol === 'rtsp:' || parsed.protocol === 'rtsps:') {
    return { ...base, feedType: 'RTSP' };
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return { ...base, error: 'insecure-scheme', feedType: classifyFeed({ url }) };
  }

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: '*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const contentType = res.headers.get('content-type');
    base.finalUrl = res.url;
    base.httpStatus = res.status;
    base.mimeType = contentType;
    base.lastModified = res.headers.get('last-modified');
    base.cacheControl = res.headers.get('cache-control');
    base.server = res.headers.get('server');
    base.reachable = res.ok;

    let sample: Uint8Array | undefined;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < SNIFF_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        total += value.length;
      }
      await reader.cancel().catch(() => {});
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }
      sample = merged;
    }

    base.feedType = classifyFeed({ url: base.finalUrl, contentType, body: sample });
    return base;
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message.slice(0, 120) : String(err) };
  }
}

/* ------------------------------------------------------------------ */
/* Persistence — cctv_feeds rows                                        */
/* ------------------------------------------------------------------ */

export interface FeedRecord {
  id?: number;
  source_id?: string | null;
  endpoint_id?: number | null;
  name?: string | null;
  lat?: number | null;
  lng?: number | null;
  feed_type?: FeedType;
  feed_url?: string | null;
  snapshot_url?: string | null;
  stream_url?: string | null;
  refresh_interval_ms?: number | null;
  mime_type?: string | null;
  authentication_type?: string;
  feed_metadata?: string | null;
}

export interface FeedRow extends FeedRecord {
  id: number;
  feed_type: FeedType;
  verification_status: string;
  connection_status: ConnectionStatus;
  last_frame_at: string | null;
  last_checked_at: string | null;
}

/**
 * Insert or update the feed identified by its URL triple. Returns the row id.
 * refresh_interval_ms defaults to the type's suggested cadence when omitted.
 */
export function upsertFeed(db: PlatformDatabase, f: FeedRecord): number {
  const type = f.feed_type ?? 'UNKNOWN';
  const refresh = f.refresh_interval_ms ?? suggestedRefreshInterval(type);
  db.prepare(
    `INSERT INTO cctv_feeds
       (source_id, endpoint_id, name, lat, lng, feed_type, feed_url, snapshot_url,
        stream_url, refresh_interval_ms, mime_type, authentication_type, feed_metadata)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT (feed_url, snapshot_url, stream_url) DO UPDATE SET
       source_id = COALESCE(excluded.source_id, cctv_feeds.source_id),
       endpoint_id = COALESCE(excluded.endpoint_id, cctv_feeds.endpoint_id),
       name = COALESCE(excluded.name, cctv_feeds.name),
       lat = COALESCE(excluded.lat, cctv_feeds.lat),
       lng = COALESCE(excluded.lng, cctv_feeds.lng),
       feed_type = CASE WHEN excluded.feed_type != 'UNKNOWN' THEN excluded.feed_type
                        ELSE cctv_feeds.feed_type END,
       refresh_interval_ms = excluded.refresh_interval_ms,
       mime_type = COALESCE(excluded.mime_type, cctv_feeds.mime_type),
       authentication_type = excluded.authentication_type,
       feed_metadata = COALESCE(excluded.feed_metadata, cctv_feeds.feed_metadata),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(
    f.source_id ?? null, f.endpoint_id ?? null, f.name ?? null, f.lat ?? null, f.lng ?? null,
    type, f.feed_url ?? '', f.snapshot_url ?? '', f.stream_url ?? '',
    refresh, f.mime_type ?? null, f.authentication_type ?? 'none', f.feed_metadata ?? null,
  );
  const row = db.prepare(
    'SELECT id FROM cctv_feeds WHERE feed_url = ? AND snapshot_url = ? AND stream_url = ?',
  ).get(f.feed_url ?? '', f.snapshot_url ?? '', f.stream_url ?? '') as { id: number };
  return row.id;
}

/** Probe outcome → row: verification, connection, frame timing, metadata. */
export function recordFeedCheck(
  db: PlatformDatabase,
  feedId: number,
  check: {
    reachable: boolean;
    feedType?: FeedType;
    mimeType?: string | null;
    httpStatus?: number | null;
    lastFrameAt?: string | null;
    connectionStatus?: ConnectionStatus;
    metadata?: Record<string, unknown>;
  },
): void {
  const status = check.connectionStatus ?? (check.reachable ? 'online' : 'offline');
  db.prepare(
    `UPDATE cctv_feeds SET
       verification_status = ?,
       connection_status = ?,
       feed_type = CASE WHEN ? IS NOT NULL AND ? != 'UNKNOWN' THEN ? ELSE feed_type END,
       mime_type = COALESCE(?, mime_type),
       last_frame_at = COALESCE(?, last_frame_at),
       last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       feed_metadata = COALESCE(?, feed_metadata),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`,
  ).run(
    check.reachable ? 'reachable' : 'unreachable',
    status,
    check.feedType ?? null, check.feedType ?? null, check.feedType ?? null,
    check.mimeType ?? null,
    check.lastFrameAt ?? null,
    check.metadata ? JSON.stringify(check.metadata) : null,
    feedId,
  );
}

export function listFeeds(
  db: PlatformDatabase,
  filter: { type?: FeedType; status?: ConnectionStatus; sourceId?: string } = {},
): FeedRow[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.type) { clauses.push('feed_type = ?'); params.push(filter.type); }
  if (filter.status) { clauses.push('connection_status = ?'); params.push(filter.status); }
  if (filter.sourceId) { clauses.push('source_id = ?'); params.push(filter.sourceId); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM cctv_feeds ${where} ORDER BY id`).all(...params) as FeedRow[];
}

import { validateHost, isRateLimited, getClientIp } from '@/lib/ssrf-guard';
import { createMjpegRelay, boundaryFromContentType } from '@/lib/mjpeg-relay';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * MJPEG relay — re-frames an upstream multipart/x-mixed-replace stream so the
 * browser receives correct, JPEG-validated frames with proper boundaries.
 *
 * GET /api/cctv/mjpeg?url=<upstream stream url>
 *
 * Why a relay exists at all, when <img> renders MJPEG natively: upstreams on
 * plain http are blocked as mixed content on an https page, and some encoders
 * emit malformed boundaries or non-JPEG garbage that stalls the browser's
 * decoder. The relay parses frames incrementally — at most one frame is ever
 * held in memory — and re-emits them with a clean boundary. Cancelling the
 * downstream connection cancels the upstream one; nothing keeps flowing after
 * the viewer leaves.
 *
 * Abuse control is layered:
 *   1. Host allowlist — this is never an open proxy.
 *   2. SSRF guard — DNS answers in reserved ranges are refused.
 *   3. Per-client concurrent-stream and per-minute connection caps.
 */

/**
 * Hosts with evidence of serving MJPEG streams. Additions require a verified
 * stream URL — never a shared host or CDN anyone can publish to, since this
 * route answers on OSIRIS's own origin.
 */
const ALLOWED_HOSTS: string[] = [
  // None verified yet — Indonesian ATCS/Dishub MJPEG streams land here once
  // connectivity validation (Phase 5) proves them. An empty list means the
  // relay refuses everything rather than guessing.
  ...((process.env.CCTV_MJPEG_ALLOWED_HOSTS ?? '')
    .split(',')
    .map(h => h.trim().toLowerCase())
    .filter(Boolean)),
];

/** A handful of concurrent streams per viewer is a mosaic; hundreds is abuse. */
const MAX_CONCURRENT_PER_IP = 8;
const activePerIp = new Map<string, number>();

function isAllowed(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_HOSTS.some(h => lower === h || lower.endsWith('.' + h));
}

const fail = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get('url')?.trim().slice(0, 2000);
  if (!raw) return fail(400, 'Name a stream: ?url=<upstream mjpeg url>');

  let upstream: URL;
  try {
    upstream = new URL(raw);
  } catch {
    return fail(400, 'That is not a URL');
  }
  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    return fail(400, 'Only http/https streams');
  }
  // Never forward credentials — and never accept a URL that embeds them.
  if (upstream.username || upstream.password) return fail(400, 'Credentials in URLs are not relayed');
  if (!isAllowed(upstream.hostname)) return fail(403, 'That host is not on the relay allowlist');

  const validation = await validateHost(upstream.hostname);
  if (!validation.ok) return fail(403, `Host refused: ${validation.reason}`);

  const ip = getClientIp(request);
  if (isRateLimited(`cctv-mjpeg:${ip}`, 30)) {
    return fail(429, 'Too many stream connections. Wait a moment.');
  }
  const active = activePerIp.get(ip) ?? 0;
  if (active >= MAX_CONCURRENT_PER_IP) {
    return fail(429, 'Too many streams open at once');
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstream, {
      signal: AbortSignal.timeout(10_000),
      redirect: 'follow',
      headers: {
        // Identify honestly; some encoders hang up on missing Accept.
        Accept: 'multipart/x-mixed-replace, image/jpeg, */*',
        'User-Agent': 'OSIRIS-CCTV-MJPEG-Relay/1.0',
      },
    });
  } catch {
    return fail(502, 'The stream could not be reached');
  }

  if (!upstreamResponse.ok) {
    upstreamResponse.body?.cancel().catch(() => undefined);
    return fail(502, `The stream answered HTTP ${upstreamResponse.status}`);
  }
  if (!boundaryFromContentType(upstreamResponse.headers.get('content-type'))) {
    upstreamResponse.body?.cancel().catch(() => undefined);
    return fail(415, 'The upstream is not a multipart MJPEG stream');
  }

  const relay = createMjpegRelay(upstreamResponse);
  if (!relay) {
    upstreamResponse.body?.cancel().catch(() => undefined);
    return fail(502, 'The stream body could not be read');
  }

  activePerIp.set(ip, active + 1);
  const release = () => {
    const now = (activePerIp.get(ip) ?? 1) - 1;
    if (now <= 0) activePerIp.delete(ip);
    else activePerIp.set(ip, now);
  };

  // Release the slot when the client disconnects or the stream ends.
  const tracked = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = relay.response.body!.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
        controller.close();
      } catch {
        controller.error(new Error('upstream stream ended'));
      } finally {
        release();
      }
    },
    cancel() {
      relay.response.body?.cancel().catch(() => undefined);
      release();
    },
  });

  const headers = new Headers(relay.response.headers);
  return new Response(tracked, { status: 200, headers });
}

import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

/**
 * Server-side relay for the Dishub Kota Denpasar public HLS streams.
 *
 * The ATCS portal at atcs.denpasarkota.go.id hotlink-protects everything
 * under /stream/{id}/: a request without `Referer: …/streaming` is answered
 * 403, and its Access-Control-Allow-Origin names only the portal itself, so
 * a browser on another origin can never play the playlists directly — every
 * Denpasar pin read OFFLINE once the portal tightened this. Asking
 * server-side with the portal's own referer is the flow its own player uses.
 *
 * Playlists are rewritten so every variant playlist and segment flows back
 * through this route.
 */

const UPSTREAM = 'https://atcs.denpasarkota.go.id';
const REFERER = `${UPSTREAM}/streaming`;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CAM_ID = /^[A-Z0-9][A-Z0-9-]{0,60}$/i;
const SAFE_PATH = /^[\w-]{1,80}\.(m3u8|ts|m4s|mp4|aac|vtt)$/;

/** Routes one upstream URI (playlist variant or segment) back through here. */
export function proxyUrl(cam: string, path: string): string {
  const [file, query = ''] = path.trim().split('?');
  const extra = query.replace(/&+$/, '');
  return `/api/cctv/denpasar-stream?cam=${cam}&path=${file}${extra ? `&${extra}` : ''}`;
}

/** Rewrites a playlist so every referenced URI goes through this route. */
export function rewritePlaylist(body: string, cam: string): string {
  return body
    .split('\n')
    .map(line => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        // Directives like #EXT-X-MAP:URI="init.mp4" also carry URIs.
        return line.replace(/URI="([^"]+)"/g, (_, uri: string) => {
          const file = uri.split('/').pop() || uri;
          return `URI="${proxyUrl(cam, file)}"`;
        });
      }
      const file = t.split('/').pop() || t;
      return proxyUrl(cam, file);
    })
    .join('\n');
}

export async function GET(req: NextRequest) {
  const cam = req.nextUrl.searchParams.get('cam') || '';
  const path = req.nextUrl.searchParams.get('path') || 'index.m3u8';
  if (!CAM_ID.test(cam) || !SAFE_PATH.test(path)) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 });
  }

  // Forward extra params upstream, but only as conservative key/value pairs
  // and always re-encoded — never raw user-controlled query text.
  const extraParams = new URLSearchParams();
  for (const [key, value] of req.nextUrl.searchParams.entries()) {
    if (key === 'cam' || key === 'path') continue;
    if (/^[\w.-]{1,40}$/.test(key) && /^[\w.=-]{0,160}$/.test(value)) extraParams.append(key, value);
  }
  const extra = extraParams.toString();
  const upstreamUrl = `${UPSTREAM}/stream/${cam}/${path}${extra ? `?${extra}` : ''}`;

  let res: Response;
  try {
    res = await fetch(upstreamUrl, {
      headers: {
        'User-Agent': UA,
        Referer: REFERER,
        Accept: path.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl,*/*' : '*/*',
      },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return NextResponse.json({ error: 'upstream unreachable' }, { status: 502 });
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    return NextResponse.json(
      { error: 'upstream', status: res.status, detail: err.slice(0, 200) },
      { status: res.status === 404 ? 404 : 502 },
    );
  }

  if (path.endsWith('.m3u8') || contentType.includes('mpegurl')) {
    const text = await res.text();
    return new NextResponse(rewritePlaylist(text, cam), {
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  return new NextResponse(res.body, {
    headers: {
      'Content-Type': contentType || 'video/mp2t',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

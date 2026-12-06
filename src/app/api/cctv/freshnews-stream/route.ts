import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/**
 * OSIRIS — Fresh News TV (Phnom Penh) HLS relay.
 *
 * The broadcaster's Wowza origin serves http:// only — no TLS on any port —
 * so the playlist would die as mixed content on the https deployment, the
 * same reason catalogue mappers drop http:// m3u8s outright. This route
 * relays the single known stream through OSIRIS's own origin and rewrites
 * every URI in the playlist back through here, the same shape as
 * banyuwangi-stream but without a session: FN's Wowza needs none.
 *
 * The origin is fixed, not taken from the request — this is a relay for one
 * stream, never an open proxy.
 */

const ORIGIN = 'http://streaming-ios.freshnewsasia.tv:1935/live/ngrp:myStream_all';
const UA = 'OSIRIS/5.0 (+https://osirisai.live)';
const SAFE_PATH = /^[\w.-]{1,120}$/;

/** Routes one upstream URI (variant playlist or .ts segment) back through here. */
function relayUrl(path: string): string {
  return `/api/cctv/freshnews-stream?path=${encodeURIComponent(path)}`;
}

/** Rewrites a playlist so every referenced URI goes through this route. */
export function rewritePlaylist(body: string): string {
  return body
    .split('\n')
    .map(line => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_, uri: string) => {
          const file = uri.split('/').pop() || uri;
          return `URI="${relayUrl(file)}"`;
        });
      }
      const file = t.split('/').pop() || t;
      return relayUrl(file);
    })
    .join('\n');
}

export async function GET(req: NextRequest) {
  const path = req.nextUrl.searchParams.get('path') || 'playlist.m3u8';
  if (!SAFE_PATH.test(path)) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 });
  }

  // Signed tokens and Wowza query params pass through as conservative
  // key/value pairs, re-encoded — never raw user-controlled query text.
  const extraParams = new URLSearchParams();
  for (const [key, value] of req.nextUrl.searchParams.entries()) {
    if (key === 'path') continue;
    if (/^[\w.-]{1,40}$/.test(key) && /^[\w.=-]{0,160}$/.test(value)) extraParams.append(key, value);
  }
  const extra = extraParams.toString();
  const upstreamUrl = `${ORIGIN}/${path}${extra ? `?${extra}` : ''}`;

  const res = await fetch(upstreamUrl, {
    headers: {
      'User-Agent': UA,
      Accept: path.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl,*/*' : '*/*',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    return NextResponse.json({ error: `upstream ${res.status}` }, { status: res.status === 404 ? 404 : 502 });
  }

  if (path.endsWith('.m3u8')) {
    const body = rewritePlaylist(await res.text());
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-store',
      },
    });
  }

  return new NextResponse(res.body, {
    headers: {
      'Content-Type': res.headers.get('content-type') || 'video/mp2t',
      'Cache-Control': 'no-store',
    },
  });
}

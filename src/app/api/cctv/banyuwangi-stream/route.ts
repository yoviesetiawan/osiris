import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

/**
 * Server-side relay for the Pemkab Banyuwangi public HLS streams.
 *
 * The portal's playback flow is a two-cookie handshake:
 *   1. POST /api/v1/cameras/{id}/playback-session (Origin + Referer locked)
 *      → 60-second `cctv_playback` cookie + playlist path.
 *   2. GET /media/{id}/index.m3u8 with `cctv_playback`
 *      → master playlist + a fresh `hlsSession` cookie.
 *   3. Every later playlist/segment request needs BOTH cookies.
 * The portal mints sessions only for public_enabled cameras — non-public ids
 * return 404 upstream, so this route structurally cannot relay them.
 *
 * Playlists are rewritten so every variant playlist and segment flows back
 * through this route; hls.js players never see the upstream cookies.
 */

const UPSTREAM = 'https://live.banyuwangikab.go.id';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_TTL_MS = 50_000; // upstream grants 60s; refresh early
const SAFE_PATH = /^[\w-]{1,60}\.(m3u8|ts|m4s|mp4|aac|vtt)$/;

interface Session {
  playback: string;
  hls: string | null;
  expiresAt: number;
}

const sessions = new Map<number, Session>();

/** Test hook: drop the cached cookie jars between specs. */
export function clearBwiSessions() {
  sessions.clear();
}

function setCookieValue(headers: Headers, name: string): string | null {
  const raw = headers.get('set-cookie');
  const m = raw?.match(new RegExp(`${name}=([^;]+)`));
  return m ? m[1] : null;
}

/** Routes one upstream URI (playlist variant or segment) back through here. */
export function proxyUrl(cam: number, path: string): string {
  const [file, query = ''] = path.trim().split('?');
  const extra = query.replace(/&+$/, '');
  return `/api/cctv/banyuwangi-stream?cam=${cam}&path=${file}${extra ? `&${extra}` : ''}`;
}

/** Rewrites a playlist so every referenced URI goes through this route. */
export function rewritePlaylist(body: string, cam: number): string {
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

async function mintSession(cam: number): Promise<Session | null> {
  const res = await fetch(`${UPSTREAM}/api/v1/cameras/${cam}/playback-session`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Origin: UPSTREAM,
      Referer: `${UPSTREAM}/cctv/${cam}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const playback = setCookieValue(res.headers, 'cctv_playback');
  if (!playback) return null;
  const session: Session = { playback, hls: null, expiresAt: Date.now() + SESSION_TTL_MS };
  sessions.set(cam, session);
  return session;
}

async function getSession(cam: number): Promise<Session | null> {
  const cached = sessions.get(cam);
  if (cached && cached.expiresAt > Date.now()) return cached;
  return mintSession(cam);
}

function cookieHeader(s: Session): string {
  return s.hls ? `cctv_playback=${s.playback}; hlsSession=${s.hls}` : `cctv_playback=${s.playback}`;
}

export async function GET(req: NextRequest) {
  const camRaw = req.nextUrl.searchParams.get('cam') || '';
  const path = req.nextUrl.searchParams.get('path') || 'index.m3u8';
  if (!/^\d{1,6}$/.test(camRaw) || !SAFE_PATH.test(path)) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 });
  }
  const cam = Number(camRaw);

  // Forward signed segment tokens upstream, but only as conservative
  // key/value pairs and always re-encoded — never raw user-controlled query text.
  const extraParams = new URLSearchParams();
  for (const [key, value] of req.nextUrl.searchParams.entries()) {
    if (key === 'cam' || key === 'path') continue;
    if (/^[\w.-]{1,40}$/.test(key) && /^[\w.=-]{0,160}$/.test(value)) extraParams.append(key, value);
  }
  const extra = extraParams.toString();
  const upstreamUrl = `${UPSTREAM}/media/${cam}/${path}${extra ? `?${extra}` : ''}`;

  let session = await getSession(cam);
  if (!session) {
    return NextResponse.json({ error: 'camera session unavailable' }, { status: 404 });
  }

  const fetchUpstream = (s: Session) =>
    fetch(upstreamUrl, {
      headers: {
        'User-Agent': UA,
        Origin: UPSTREAM,
        Referer: `${UPSTREAM}/cctv/${cam}`,
        Accept: path.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl,*/*' : '*/*',
        Cookie: cookieHeader(s),
      },
      signal: AbortSignal.timeout(12000),
    });

  let res = await fetchUpstream(session);
  if (res.status === 401 || res.status === 403) {
    // Session expired mid-flight — mint a fresh one and retry once.
    session = await mintSession(cam);
    if (!session) return NextResponse.json({ error: 'session expired' }, { status: 502 });
    res = await fetchUpstream(session);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    return NextResponse.json(
      { error: 'upstream', status: res.status, detail: err.slice(0, 200) },
      { status: res.status === 404 ? 404 : 502 },
    );
  }

  // index.m3u8 issues the hlsSession media cookie — adopt it whenever seen.
  const fresh = setCookieValue(res.headers, 'hlsSession');
  if (fresh) session.hls = fresh;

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

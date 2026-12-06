import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, clearBwiSessions, proxyUrl, rewritePlaylist } from './route';

const UPSTREAM = 'https://live.banyuwangikab.go.id';

function req(query: string) {
  return new NextRequest(`http://localhost:3000/api/cctv/banyuwangi-stream?${query}`);
}

/** Stubs the portal: session mint, master playlist, media playlist, one segment. */
function stubPortal() {
  return vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url === `${UPSTREAM}/api/v1/cameras/238/playback-session`) {
      expect(init?.method).toBe('POST');
      expect(headers.get('origin')).toBe(UPSTREAM);
      return new Response(JSON.stringify({ camera_id: 238, expires_in: 60, playlist: '/media/238/index.m3u8' }), {
        status: 200,
        headers: { 'set-cookie': 'cctv_playback=abc123; Path=/; HttpOnly; SameSite=Strict' },
      });
    }
    if (url === `${UPSTREAM}/media/238/index.m3u8`) {
      expect(headers.get('cookie')).toContain('cctv_playback=abc123');
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain_stream.m3u8\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl', 'set-cookie': 'hlsSession=zzz; Path=/media/238/; HttpOnly' },
      });
    }
    if (url === `${UPSTREAM}/media/238/main_stream.m3u8`) {
      expect(headers.get('cookie')).toContain('hlsSession=zzz');
      return new Response('#EXTM3U\n#EXTINF:2.0,\nseg0.ts?cookieCheck=1&\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    }
    if (url.startsWith(`${UPSTREAM}/media/238/seg0.ts`)) {
      expect(headers.get('cookie')).toContain('hlsSession=zzz');
      return new Response(new Uint8Array([0x47, 0x40, 0x00, 0x10]), {
        status: 200,
        headers: { 'content-type': 'video/mp2t' },
      });
    }
    return new Response('nope', { status: 404 });
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearBwiSessions();
});

describe('banyuwangi-stream proxy', () => {
  it('rejects bad camera ids and paths', async () => {
    expect((await GET(req('cam=abc&path=index.m3u8'))).status).toBe(400);
    expect((await GET(req('cam=238&path=../../etc/passwd'))).status).toBe(400);
    expect((await GET(req('cam=238&path=index.m3u8.exe'))).status).toBe(400);
    expect((await GET(req('cam=-4&path=index.m3u8'))).status).toBe(400);
  });

  it('mints a session then serves a rewritten master playlist', async () => {
    stubPortal();
    const res = await GET(req('cam=238&path=index.m3u8'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('mpegurl');
    const body = await res.text();
    expect(body).toContain('main_stream.m3u8');
    // The variant URI must point back at this route, not the portal.
    expect(proxyUrl(238, 'main_stream.m3u8')).toBe('/api/cctv/banyuwangi-stream?cam=238&path=main_stream.m3u8');
    expect(body).toContain('/api/cctv/banyuwangi-stream?cam=238&path=main_stream.m3u8');
    expect(body).not.toContain('live.banyuwangikab.go.id/media');
  });

  it('rewrites segment URIs and forwards their query', async () => {
    stubPortal();
    await GET(req('cam=238&path=index.m3u8'));
    const res = await GET(req('cam=238&path=main_stream.m3u8'));
    const body = await res.text();
    expect(body).toContain('path=seg0.ts');
    expect(body).toContain('cookieCheck=1');
    expect(proxyUrl(238, 'seg0.ts?cookieCheck=1&')).toBe('/api/cctv/banyuwangi-stream?cam=238&path=seg0.ts&cookieCheck=1');
  });

  it('proxies a segment as video/mp2t', async () => {
    stubPortal();
    // hls.js always reads the playlist first; that is what sets hlsSession.
    await GET(req('cam=238&path=index.m3u8'));
    await GET(req('cam=238&path=main_stream.m3u8'));
    const res = await GET(req('cam=238&path=seg0.ts&cookieCheck=1'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp2t');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(buf[0]).toBe(0x47);
  });

  it('re-mints the session once on a 401', async () => {
    let mints = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/playback-session')) {
        mints += 1;
        return new Response('{}', { status: 200, headers: { 'set-cookie': `cctv_playback=m${mints}; Path=/` } });
      }
      if (url.includes('/media/238/index.m3u8')) {
        const cookie = new Headers(init?.headers).get('cookie') ?? '';
        if (cookie.includes('m1') && mints === 1) return new Response('expired', { status: 401 });
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
      }
      return new Response('nope', { status: 404 });
    }));
    const res = await GET(req('cam=238&path=index.m3u8'));
    expect(res.status).toBe(200);
    expect(mints).toBe(2);
  });
});

describe('rewritePlaylist', () => {
  it('leaves comments and directives intact while rewriting URI lines', () => {
    const out = rewritePlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI="init.mp4"\nseg1.ts?cookieCheck=1&\n', 7);
    expect(out).toContain('#EXTM3U');
    expect(out).toContain('#EXT-X-TARGETDURATION:2');
    expect(out).toContain('URI="/api/cctv/banyuwangi-stream?cam=7&path=init.mp4"');
    expect(out).toContain('/api/cctv/banyuwangi-stream?cam=7&path=seg1.ts&cookieCheck=1');
  });
});

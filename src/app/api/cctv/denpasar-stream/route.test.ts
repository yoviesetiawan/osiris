import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, proxyUrl, rewritePlaylist } from './route';

const UPSTREAM = 'https://atcs.denpasarkota.go.id';
const REFERER = `${UPSTREAM}/streaming`;

function req(query: string) {
  return new NextRequest(`http://localhost:3000/api/cctv/denpasar-stream?${query}`);
}

/** Stubs the portal: master playlist, media playlist, one segment. */
function stubPortal() {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    // The portal rejects anything missing its own referer.
    if (headers.get('referer') !== REFERER) return new Response('Forbidden', { status: 403 });
    if (url === `${UPSTREAM}/stream/A001GUNUNGAGUNGPTZ/index.m3u8`) {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nstream.m3u8\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    }
    if (url === `${UPSTREAM}/stream/A001GUNUNGAGUNGPTZ/stream.m3u8`) {
      return new Response('#EXTM3U\n#EXTINF:2.0,\nabc123_seg1.ts\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      });
    }
    if (url.startsWith(`${UPSTREAM}/stream/A001GUNUNGAGUNGPTZ/abc123_seg1.ts`)) {
      return new Response(new Uint8Array([0x47, 0x40, 0x00, 0x10]), {
        status: 200,
        headers: { 'content-type': 'video/mp2t' },
      });
    }
    return new Response('nope', { status: 404 });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('denpasar-stream proxy', () => {
  it('rejects bad camera ids and paths', async () => {
    expect((await GET(req('cam=../x&path=index.m3u8'))).status).toBe(400);
    expect((await GET(req('cam=A001&path=../../etc/passwd'))).status).toBe(400);
    expect((await GET(req('cam=A001&path=index.m3u8.exe'))).status).toBe(400);
    expect((await GET(req('path=index.m3u8'))).status).toBe(400);
  });

  it('sends the portal referer and serves a rewritten master playlist', async () => {
    const fetchMock = stubPortal();
    const res = await GET(req('cam=A001GUNUNGAGUNGPTZ&path=index.m3u8'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('mpegurl');
    const body = await res.text();
    // The variant URI must point back at this route, not the portal.
    expect(proxyUrl('A001', 'stream.m3u8')).toBe('/api/cctv/denpasar-stream?cam=A001&path=stream.m3u8');
    expect(body).toContain('/api/cctv/denpasar-stream?cam=A001GUNUNGAGUNGPTZ&path=stream.m3u8');
    expect(body).not.toContain('atcs.denpasarkota.go.id/stream/');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('fails closed when the portal referer is absent upstream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Forbidden', { status: 403 })));
    const res = await GET(req('cam=A001GUNUNGAGUNGPTZ&path=index.m3u8'));
    expect(res.status).toBe(502);
  });

  it('rewrites segment URIs and streams segment bytes', async () => {
    stubPortal();
    await GET(req('cam=A001GUNUNGAGUNGPTZ&path=index.m3u8'));
    const res = await GET(req('cam=A001GUNUNGAGUNGPTZ&path=stream.m3u8'));
    const body = await res.text();
    expect(body).toContain('/api/cctv/denpasar-stream?cam=A001GUNUNGAGUNGPTZ&path=abc123_seg1.ts');

    const seg = await GET(req('cam=A001GUNUNGAGUNGPTZ&path=abc123_seg1.ts'));
    expect(seg.status).toBe(200);
    expect(seg.headers.get('content-type')).toContain('mp2t');
    expect(new Uint8Array(await seg.arrayBuffer())).toEqual(new Uint8Array([0x47, 0x40, 0x00, 0x10]));
  });

  it('maps an upstream 404 to 404', async () => {
    stubPortal();
    const res = await GET(req('cam=A001GUNUNGAGUNGPTZ&path=missing.m3u8'));
    expect(res.status).toBe(404);
  });

  it('rewritePlaylist keeps comments and handles bare filenames', () => {
    const out = rewritePlaylist('#EXTM3U\n#EXTINF:2.0,\nseg9.ts?tok=abc\n', 'A001');
    expect(out).toContain('#EXTM3U');
    expect(out).toContain('#EXTINF:2.0,');
    expect(out).toContain('/api/cctv/denpasar-stream?cam=A001&path=seg9.ts&tok=abc');
  });
});

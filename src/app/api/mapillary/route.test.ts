import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

async function freshGET(file: string) {
  vi.resetModules();
  return (await import(file)).GET;
}

const req = () => new NextRequest('http://localhost/api/mapillary/10/520/353');
const ctx = (tile: string[]) => ({ params: Promise.resolve({ tile }) });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/mapillary/[...tile]', () => {
  it('rejects malformed tile coordinates', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'k');
    const res = await (await freshGET('./[...tile]/route'))(req(), ctx(['10', 'x', '353']));
    expect(res.status).toBe(400);
  });

  it('returns 503 without a token', async () => {
    delete process.env.MAPILLARY_ACCESS_TOKEN;
    const res = await (await freshGET('./[...tile]/route'))(req(), ctx(['10', '520', '353']));
    expect(res.status).toBe(503);
  });

  it('streams the upstream MVT with the token injected', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'secret-key');
    const spy = vi.fn(async (_url: any, _init?: any) => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const res = await (await freshGET('./[...tile]/route'))(req(), ctx(['10', '520', '353']));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('mapbox-vector-tile');
    expect(String(spy.mock.calls[0][0])).toContain('access_token=secret-key');
  });

  it('dedupes concurrent requests for one tile', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'k');
    const spy = vi.fn(async () => new Response(new Uint8Array([9]), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const GET = await freshGET('./[...tile]/route');
    const [a, b] = await Promise.all([GET(req(), ctx(['10', '520', '353'])), GET(req(), ctx(['10', '520', '353']))]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('returns 502 when upstream fails and nothing is cached', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET('./[...tile]/route'))(req(), ctx(['10', '520', '353']));
    expect(res.status).toBe(502);
  });
});

describe('GET /api/mapillary-thumb/[id]', () => {
  const tctx = (id: string) => ({ params: Promise.resolve({ id }) });

  it('rejects non-numeric ids', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'k');
    const res = await (await freshGET('../mapillary-thumb/[id]/route'))(req(), tctx('abc'));
    expect(res.status).toBe(400);
  });

  it('redirects to the resolved CDN thumbnail', async () => {
    vi.stubEnv('MAPILLARY_ACCESS_TOKEN', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      thumb_1024_url: 'https://scontent.cdn.example/photo.jpg',
    }), { status: 200 })));
    const res = await (await freshGET('../mapillary-thumb/[id]/route'))(req(), tctx('12345'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://scontent.cdn.example/photo.jpg');
  });
});

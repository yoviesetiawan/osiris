import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const REQ = {} as any;
const ctx = (...tile: string[]) => ({ params: Promise.resolve({ tile }) });

describe('GET /api/traffic-flow', () => {
  beforeEach(() => { process.env.TOMTOM_API_KEY = 'TESTKEY'; });
  afterEach(() => {
    delete process.env.TOMTOM_API_KEY;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects out-of-range or malformed tile coords with 400', async () => {
    const GET = await freshGET();
    vi.stubGlobal('fetch', vi.fn());
    for (const tile of [['7','1','1'], ['17','1','1'], ['10','-1','0'], ['10','1024','0'], ['a','b','c'], ['10','1']]) {
      const res = await GET(REQ, ctx(...tile));
      expect(res.status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('503s without touching upstream when no key is configured', async () => {
    delete process.env.TOMTOM_API_KEY;
    const GET = await freshGET();
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await GET(REQ, ctx('12', '3302', '1779'));
    expect(res.status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
  });

  it('streams upstream pbf bytes through with the server-side key', async () => {
    const GET = await freshGET();
    const spy = vi.fn(async (_u: any) => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const res = await GET(REQ, ctx('12', '3302', '1779'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.mapbox-vector-tile');
    const url = String(spy.mock.calls[0]?.[0]);
    expect(url).toContain('traffic/map/4/tile/flow/relative/12/3302/1779.pbf');
    expect(url).toContain('key=TESTKEY');
  });

  it('serves a cached tile without a second upstream fetch', async () => {
    const GET = await freshGET();
    const spy = vi.fn(async () => new Response(new Uint8Array([9]), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    await GET(REQ, ctx('12', '3302', '1779'));
    const res = await GET(REQ, ctx('12', '3302', '1779'));
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('switches to the Orbis endpoint after a key-level 403', async () => {
    const GET = await freshGET();
    const spy = vi.fn<(u: any) => Promise<Response>>()
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([7]), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const res = await GET(REQ, ctx('12', '3302', '1779'));
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(String(spy.mock.calls[1]?.[0])).toContain('maps/orbis/traffic/flow/vector/tile/12/3302/1779');
  });

  it('502s when upstream fails and nothing is cached', async () => {
    const GET = await freshGET();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 500 })));
    const res = await GET(REQ, ctx('12', '3302', '1779'));
    expect(res.status).toBe(502);
  });
});

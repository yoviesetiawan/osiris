import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const WC = (id: number, lat = -6.2, lng = 106.9) => ({
  title: `Cam ${id}`,
  webcamId: id,
  clusterSize: 3,
  location: { latitude: lat, longitude: lng, city: 'Jakarta', region: 'DKI', country: 'Indonesia', country_code: 'ID' },
  images: { current: { thumbnail: `https://img/t${id}.jpg`, preview: `https://img/p${id}.jpg`, icon: `https://img/i${id}.jpg` } },
  viewCount: 1000 + id,
  lastUpdatedOn: '2026-12-06T16:00:00.000Z',
  status: 'active',
});

function fetchFor(items: any[]) {
  return vi.fn(async () => new Response(JSON.stringify(items), { status: 200 }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('GET /api/webcams', () => {
  it('probe reports configured state', async () => {
    const GET = await freshGET();
    const d = await (await GET(new Request('http://x/api/webcams?probe=1'))).json();
    expect(typeof d.configured).toBe('boolean');
  });

  it('400s without bbox', async () => {
    const GET = await freshGET();
    expect((await GET(new Request('http://x/api/webcams'))).status).toBe(400);
    expect((await GET(new Request('http://x/api/webcams?bbox=1,2,3'))).status).toBe(400);
    expect((await GET(new Request('http://x/api/webcams?bbox=10,10,5,20'))).status).toBe(400);
  });

  it('503s no_key without WINDY_API_KEY', async () => {
    vi.stubEnv('WINDY_API_KEY', '');
    const GET = await freshGET();
    const res = await GET(new Request('http://x/api/webcams?bbox=106,-7,107,-6&z=11'));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('no_key');
  });

  it('normalizes cluster items and clamps zoom for wide viewports', async () => {
    vi.stubEnv('WINDY_API_KEY', 'test-key');
    const f = fetchFor([WC(1), WC(2, -6.3, 106.95)]);
    vi.stubGlobal('fetch', f);
    const GET = await freshGET();
    const d = await (await GET(new Request('http://x/api/webcams?bbox=100,-10,115,0&z=11'))).json();
    expect(d.webcams).toHaveLength(2);
    expect(d.webcams[0].id).toBe('wc-1');
    expect(d.webcams[0].cluster_size).toBe(3);
    expect(d.webcams[0].preview).toContain('img/p1');
    // z11 with a 15° span must step down — upstream cap at z11 is ~0.09° lng
    const calledUrl = String((f.mock.calls[0] as any[])[0]);
    expect(calledUrl).toContain('zoom=');
    expect(Number(calledUrl.match(/zoom=(\d+)/)?.[1])).toBeLessThan(11);
  });

  it('502s on upstream failure', async () => {
    vi.stubEnv('WINDY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const GET = await freshGET();
    const res = await GET(new Request('http://x/api/webcams?bbox=106,-7,107,-6&z=11'));
    expect(res.status).toBe(502);
  });
});

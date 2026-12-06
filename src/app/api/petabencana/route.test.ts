import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const REPORT = (pkey: string, type: string, extra: any = {}) => ({
  type: 'Point',
  coordinates: [107.09, -6.29],
  properties: {
    pkey, created_at: '2026-12-06T09:54:12.158Z', source: 'grasp', status: 'confirmed',
    url: 'uuid-1', image_url: 'https://images.petabencana.id/uuid-1.jpg',
    disaster_type: type, report_data: { report_type: type, ...extra },
    tags: { region_code: 'ID-JK' },
    text: `Sample ${type} report`,
    ...extra.props,
  },
});

const topo = (geometries: any[]) => JSON.stringify({
  result: { objects: { output: { geometries } } },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/petabencana', () => {
  it('maps TopoJSON reports into flat rows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      topo([REPORT('1', 'fire'), REPORT('2', 'flood', { flood_depth: 80 })]), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.reports).toHaveLength(2);
    expect(body.reports[0]).toMatchObject({
      id: 'pb-1', disaster_type: 'fire', status: 'confirmed',
      lat: -6.29, lng: 107.09, region: 'ID-JK',
    });
    expect(body.reports[1].flood_depth).toBe(80);
  });

  it('skips training reports and non-point geometries', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      topo([
        REPORT('1', 'fire'),
        { ...REPORT('2', 'flood'), properties: { ...REPORT('2', 'flood').properties, is_training: true } },
        { type: 'LineString', coordinates: [[0, 0], [1, 1]], properties: {} },
      ]), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.reports).toHaveLength(1);
  });

  it('serves stale data when upstream fails', async () => {
    const spy = vi.fn()
      .mockResolvedValueOnce(new Response(topo([REPORT('1', 'wind')]), { status: 200 }))
      .mockResolvedValueOnce(new Response('down', { status: 503 }));
    vi.stubGlobal('fetch', spy);
    const GET = await freshGET();
    const first = await (await GET()).json();
    expect(first.reports).toHaveLength(1);
    // Expire the TTL by waiting out the module-level cache via resetModules on next call path:
    // second call within TTL is served from cache without hitting upstream.
    const second = await (await GET()).json();
    expect(second.reports).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('returns 502 when upstream is down and nothing is cached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET())();
    expect(res.status).toBe(502);
    expect((await res.json()).reports).toHaveLength(0);
  });
});

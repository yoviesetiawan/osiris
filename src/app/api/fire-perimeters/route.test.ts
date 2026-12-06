import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const FEATURE = (name: string, acres: number, pct: number) => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [[[-105, 39], [-104, 39], [-104, 40], [-105, 40], [-105, 39]]] },
  properties: {
    poly_IncidentName: name,
    attr_UniqueFireIdentifier: `2026-XX-${name}`,
    attr_IncidentSize: acres,
    attr_PercentContained: pct,
    attr_POOState: 'US-CO',
    attr_IncidentTypeCategory: 'WF',
    attr_FireDiscoveryDateTime: 1782682020000,
    poly_DateCurrent: 1789590156000,
    attr_FireCause: 'Human',
    attr_TotalIncidentPersonnel: 40,
    attr_POOCounty: 'Lake',
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/fire-perimeters', () => {
  it('maps WFIGS GeoJSON into perimeter rows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: [FEATURE('Willow', 7359, 92), FEATURE('Dugger', 567, 90)],
    }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.fires).toHaveLength(2);
    expect(body.fires[0]).toMatchObject({ name: 'Willow', acres: 7359, pctContained: 92, state: 'US-CO' });
    expect(body.fires[0].geometry.type).toBe('Polygon');
  });

  it('follows exceededTransferLimit pagination', async () => {
    const spy = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ features: [FEATURE('A', 1, 0)], exceededTransferLimit: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ features: [FEATURE('B', 2, 50)] }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const body = await (await (await freshGET())()).json();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(String(spy.mock.calls[1][0])).toContain('resultOffset=1');
    expect(body.fires).toHaveLength(2);
  });

  it('drops non-polygon features', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: [FEATURE('Poly', 10, 5), { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} }],
    }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.fires).toHaveLength(1);
  });

  it('returns 502 when upstream is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET())();
    expect(res.status).toBe(502);
  });
});

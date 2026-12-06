import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const ZONE = (name: string, type: string) => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [[[-93, 47], [-92, 47], [-92, 48], [-93, 48], [-93, 47]]] },
  properties: {
    NAME: name, TYPE_CODE: type,
    UPPER_VAL: '4000', UPPER_UOM: 'FT', LOWER_VAL: '0', LOWER_UOM: 'FT',
    TIMESOFUSE: 'CONTINUOUS', CONT_AGENT: 'FAA', CITY: 'Superior NF', STATE: 'MN', OBJECTID: 1,
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/drone-airspace', () => {
  it('maps FAA zones into type-labelled polygons', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: [ZONE('P-204', 'P'), ZONE('R-4301', 'R')],
    }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.zones).toHaveLength(2);
    expect(body.zones[0]).toMatchObject({ name: 'P-204', type: 'prohibited', upperFt: '4000', lowerFt: '0' });
    expect(body.zones[1].type).toBe('restricted');
  });

  it('follows exceededTransferLimit pagination', async () => {
    const spy = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ features: [ZONE('A', 'P')], exceededTransferLimit: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ features: [ZONE('B', 'R')] }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const body = await (await (await freshGET())()).json();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(String(spy.mock.calls[1][0])).toContain('resultOffset=1');
    expect(body.zones).toHaveLength(2);
  });

  it('drops non-polygon features', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: [ZONE('Poly', 'P'), { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} }],
    }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.zones).toHaveLength(1);
  });

  it('returns 502 when upstream is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET())();
    expect(res.status).toBe(502);
  });
});

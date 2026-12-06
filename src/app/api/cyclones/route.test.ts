import { afterEach, describe, expect, it, vi } from 'vitest';

/** The route caches its payload process-wide — a fresh module per test. */
async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const STORM = {
  id: 'al052027', name: 'TESTSTORM', basin: 'atlantic', classification: 'H2',
  intensity: 90, pressure: 970, latitude: 24.5, longitude: -80.1,
  movementDir: 315, movementSpeed: 12, lastUpdate: '2027-06-01T12:00:00Z',
  forecastAdvisory: { advNum: '012', url: 'https://www.nhc.noaa.gov/text/MIATCMAT5.shtml' },
};

function fetchFor({ storms = [STORM], track = true, cone = true, past = true } = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('CurrentStorms')) {
      return new Response(JSON.stringify({ activeStorms: storms }), { status: 200 });
    }
    const mk = (ring: any) => ({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { idp_source: 'al052027-012_5day_lin' }, geometry: ring }],
    });
    if (url.includes('/6/query')) return new Response(JSON.stringify(track ? mk({ type: 'LineString', coordinates: [[-80, 24], [-82, 27]] }) : { type: 'FeatureCollection', features: [] }), { status: 200 });
    if (url.includes('/7/query')) return new Response(JSON.stringify(cone ? mk({ type: 'Polygon', coordinates: [[[-80, 24], [-81, 24], [-81, 25], [-80, 24]]] }) : { type: 'FeatureCollection', features: [] }), { status: 200 });
    if (url.includes('/11/query')) return new Response(JSON.stringify(past ? mk({ type: 'LineString', coordinates: [[-75, 20], [-80, 24]] }) : { type: 'FeatureCollection', features: [] }), { status: 200 });
    return new Response('{}', { status: 404 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/cyclones', () => {
  it('joins NHC status with GIS track, cone and past track', async () => {
    vi.stubGlobal('fetch', fetchFor());
    const body = await (await (await freshGET())()).json();
    const s = body.storms[0];
    expect(s.name).toBe('TESTSTORM');
    expect(s.intensityKt).toBe(90);
    expect(s.track?.length).toBe(1);
    expect(s.cone?.[0].length).toBeGreaterThan(2);
    expect(s.pastTrack?.[0].length).toBe(2);
  });

  it('returns an empty storm list when nothing is active', async () => {
    vi.stubGlobal('fetch', fetchFor({ storms: [] }));
    const body = await (await (await freshGET())()).json();
    expect(body.storms).toEqual([]);
  });
});

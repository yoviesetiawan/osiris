import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const NWS = {
  features: [{
    type: 'Feature',
    properties: {
      id: 'nws-1', status: 'Actual', messageType: 'Alert',
      event: 'Severe Thunderstorm Warning', headline: 'T-storm warning',
      areaDesc: 'Fulton, GA', severity: 'Severe', urgency: 'Immediate', certainty: 'Observed',
      onset: '2026-12-07T00:00:00Z', expires: '2026-12-07T02:00:00Z',
    },
    geometry: { type: 'Polygon', coordinates: [[[-84, 33], [-83, 33], [-83, 34], [-84, 33]]] },
  }],
};
const SWIC = { items: [
  { id: 'urn:x', event: 'Heavy Rain', headline: 'Rain', sent: '2026-12-07 00:00:00', expires: '2026-12-08 00:00:00', areaDesc: 'Jakarta', mid: '038', ra: '5', s: 3, u: 4, c: 4, capURL: 'id-bmkg/abc.xml' },
  { id: 'urn:us', event: 'US dup', headline: 'dup', mid: '093', s: 3, u: 4, c: 4, capURL: 'us-noaa/x.xml' },
]};
const MEMBERS = [{ ra: '5', members: [{ mid: '038', name: 'Indonesia', lat: -2.5, lng: 118, code: 'IDN' }] }];

function mockFetch() {
  return vi.fn(async (url: any) => {
    const u = String(url);
    if (u.includes('weather.gov')) return new Response(JSON.stringify(NWS), { status: 200 });
    if (u.includes('wmo_all')) return new Response(JSON.stringify(SWIC), { status: 200 });
    if (u.includes('wmo_member')) return new Response(JSON.stringify(MEMBERS), { status: 200 });
    throw new Error('unexpected ' + u);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/weather-alerts', () => {
  it('merges NWS polygons + SWIC members, skips US dupes', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.total).toBe(2);
    const nws = d.alerts.find((a: any) => a.source === 'nws');
    expect(nws.iso).toBe('US');
    expect(nws.lat).toBeCloseTo(33.25, 1);
    const swic = d.alerts.find((a: any) => a.source === 'swic');
    expect(swic.iso).toBe('ID');
    expect(swic.severity).toBe('Severe');
    expect(d.countries.map((c: any) => c.iso)).toContain('ID');
  });

  it('502s when both upstreams fail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })));
    const GET = await freshGET();
    expect((await GET()).status).toBe(502);
  });
});

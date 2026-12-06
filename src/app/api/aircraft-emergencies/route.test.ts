import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

function fetchFor(ac: any[]) {
  return vi.fn(async () => new Response(JSON.stringify({ ac, total: ac.length, now: 1 }), { status: 200 }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/aircraft-emergencies', () => {
  it('queries all three squawk codes and normalizes aircraft', async () => {
    const spy = fetchFor([{
      hex: 'abc123', flight: 'GA123', r: 'N12345', t: 'C172', alt_baro: 5000,
      gs: 120, lat: 40.7, lon: -74, seen_pos: 2, emergency: 'general',
    }]);
    vi.stubGlobal('fetch', spy);
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(spy).toHaveBeenCalledTimes(3); // 7700 + 7600 + 7500
    expect(d.aircraft.length).toBe(3); // same ac returned by each squawk feed
    expect(d.aircraft[0].flight).toBe('GA123');
    expect(d.aircraft[0].lng).toBe(-74);
    expect(d.aircraft[0].squawk).toBeDefined();
  });

  it('filters out aircraft without position', async () => {
    vi.stubGlobal('fetch', fetchFor([{ hex: 'x', lat: null, lon: null }]));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.aircraft).toHaveLength(0);
  });
});

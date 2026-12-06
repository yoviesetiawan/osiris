import { afterEach, describe, expect, it, vi } from 'vitest';

/** The route caches its payload process-wide — a fresh module per test. */
async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const LAUNCH = {
  id: 'l1', name: 'Falcon 9 | TESTSAT',
  window_start: '2027-01-01T00:00:00Z', window_end: '2027-01-01T02:00:00Z',
  status: { abbrev: 'Go', name: 'Go for Launch' }, webcast_live: true,
  pad: { name: 'SLC-40', latitude: '28.561941', longitude: '-80.577357',
    location: { name: 'Cape Canaveral' }, country: { name: 'USA' } },
  launch_service_provider: { name: 'SpaceX' },
  rocket: { configuration: { full_name: 'Falcon 9 Block 5' } },
  mission: { name: 'TESTSAT', type: 'Communications' },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/launches', () => {
  it('maps LL2 launches to pad points', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ results: [LAUNCH] }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    const l = body.launches[0];
    expect(l.lat).toBeCloseTo(28.561941);
    expect(l.lng).toBeCloseTo(-80.577357);
    expect(l.provider).toBe('SpaceX');
    expect(l.live).toBe(true);
    expect(l.rocket).toContain('Falcon 9');
  });

  it('drops launches whose pad has no coordinates', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ results: [LAUNCH, { ...LAUNCH, id: 'l2', pad: { name: 'Sea Pad' } }] }), { status: 200 })));
    const body = await (await (await freshGET())()).json();
    expect(body.launches.length).toBe(1);
  });
});

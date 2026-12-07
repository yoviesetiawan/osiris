import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const ACLED = { success: true, count: 2, data: [
  { event_id_cnty: 'FRA1234', event_date: '2026-12-01', disorder_type: 'Political violence', event_type: 'Protests', sub_event_type: 'Peaceful protest', actor1: 'Protesters', country: 'France', admin1: 'Ile-de-France', location: 'Paris', latitude: '48.85', longitude: '2.35', fatalities: '0', notes: 'demo' },
  { event_id_cnty: 'CHL99', event_date: '2026-12-02', disorder_type: 'Political violence', event_type: 'Riots', sub_event_type: 'Violent demonstration', actor1: 'Rioters', country: 'Chile', admin1: 'Santiago', location: 'Santiago', latitude: '-33.4', longitude: '-70.6', fatalities: '2', notes: '' },
]};

afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  delete process.env.ACLED_KEY; delete process.env.ACLED_EMAIL;
});

describe('GET /api/unrest', () => {
  it('503s no_key without ACLED creds', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const GET = await freshGET();
    const res = await GET(new Request('http://x/api/unrest'));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('no_key');
  });

  it('normalizes ACLED events', async () => {
    process.env.ACLED_KEY = 'k'; process.env.ACLED_EMAIL = 'e@x';
    vi.stubGlobal('fetch', vi.fn(async (u: any) => {
      const url = String(u);
      expect(url).toContain('key=k');
      expect(url).toContain('event_type=Protests');
      return new Response(JSON.stringify(ACLED), { status: 200 });
    }));
    const GET = await freshGET();
    const d = await (await GET(new Request('http://x/api/unrest'))).json();
    expect(d.total).toBe(2);
    expect(d.events[0].country).toBe('France');
    expect(d.events[0].lat).toBeCloseTo(48.85);
    expect(d.events[1].fatalities).toBe(2);
    expect(d.events[1].sub_type).toBe('Violent demonstration');
  });
});

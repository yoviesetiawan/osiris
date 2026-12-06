import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.UCDP_TOKEN; });

describe('GET /api/ucdp', () => {
  it('503s no_key without token', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('no_key');
  });

  it('passes x-ucdp-access-token and normalizes events', async () => {
    process.env.UCDP_TOKEN = 'test-token';
    const spy = vi.fn(async () => new Response(JSON.stringify({ Result: [{
      id: 1, latitude: 10.5, longitude: 20.3, country: 'Testland', region: 'Test Region',
      date_start: '2026-01-01', date_end: '2026-01-05', deaths_total: 42,
      deaths_a: 20, deaths_b: 15, deaths_civilians: 7,
      side_a: 'Government', side_b: 'Rebels', where_description: 'North province',
    }] }), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.events).toHaveLength(1);
    expect(d.events[0].deaths_total).toBe(42);
    expect(d.events[0].side_a).toBe('Government');
    const [, init] = spy.mock.calls[0] as any;
    expect(init.headers['x-ucdp-access-token']).toBe('test-token');
  });
});

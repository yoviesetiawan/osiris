import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

// Minimal payloads for the sibling routes' build() internals via fetch mocks.
function mockFetch() {
  return vi.fn(async (url: any) => {
    const u = String(url);
    // conflict-zones: data file is local/public, returns [] without fetch — fine.
    // advisories state.gov RSS
    if (u.includes('state.gov')) return new Response('<rss><channel><item><title>Haiti - Level 4 : Do Not Travel</title><pubDate>Mon, 01 Dec 2026</pubDate><link>x</link></item></channel></rss>', { status: 200 });
    // sanctions CSV
    if (u.includes('sanctions') || u.includes('treas.gov') || u.includes('sdn')) return new Response('Ignored,1\n"KADYROV, Ramzan",-0- ,"RUSSIA-EO14024"\n', { status: 200 });
    // cloudflare radar
    if (u.includes('cloudflare')) return new Response(JSON.stringify({ result: { annotations: [{ annotationType: 'outage', linkedUrl: 'x', description: 'x', eventType: 'country', scope: 'IR', startDate: '2026-12-01', endDate: null }] } }), { status: 200 });
    // disease / displacement / refugees / unrest — fail or no key
    return new Response('err', { status: 500 });
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/instability', () => {
  it('composes CII from available signals, tolerating missing ones', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(Array.isArray(d.countries)).toBe(true);
    expect(d.components).toBeTruthy();
    expect(d.gated).toBeTruthy();
    // Haiti should score from the Level-4 advisory alone
    const ht = d.countries.find((c: any) => c.iso === 'HT');
    expect(ht).toBeTruthy();
    expect(ht.score).toBeGreaterThan(0);
    expect(ht.c.advisory).toBeGreaterThan(0);
    expect(Number.isFinite(ht.lat)).toBe(true);
  });
});

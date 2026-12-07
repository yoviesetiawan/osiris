import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const COUNTRY_LIST = { result: [{ admin0Name: 'Indonesia', admin0Pcode: 'IDN' }], totalRecordsCount: 1 };
const ADMIN1_ROWS = { result: [{
  id: 7, operation: 'Countrywide monitoring', admin0Name: 'Indonesia', admin0Pcode: 'IDN',
  admin1Name: 'Papua', admin1Pcode: 'ID91', numPresentIdpInd: 12500,
  reportingDate: '2026-06-01T00:00:00', displacementReason: 'Conflict',
}], totalRecordsCount: 1 };

function mockFetch() {
  return vi.fn(async (url: any) => {
    const u = String(url);
    if (u.includes('country-list')) return new Response(JSON.stringify(COUNTRY_LIST), { status: 200 });
    if (u.includes('admin1?')) return new Response(JSON.stringify(ADMIN1_ROWS), { status: 200 });
    if (u.includes('admin0?')) return new Response(JSON.stringify({ result: [] }), { status: 200 });
    throw new Error('unexpected url ' + u);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.DTM_API_KEY; });

describe('GET /api/displacement', () => {
  it('503s no_key without DTM_API_KEY', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('no_key');
  });

  it('aggregates latest-round IDP figures per admin1 region', async () => {
    process.env.DTM_API_KEY = 'dtm-test';
    vi.stubGlobal('fetch', mockFetch());
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.events).toHaveLength(1);
    expect(d.events[0].figures).toBe(12500);
    expect(d.events[0].country).toBe('Indonesia');
    expect(d.events[0].admin1).toBe('Papua');
    expect(Number.isFinite(d.events[0].lat)).toBe(true);
    expect(d.events[0].event_type).toBe('displacement');
  });
});

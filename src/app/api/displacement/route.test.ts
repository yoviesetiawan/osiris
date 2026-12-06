import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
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

  it('normalizes DTM displacement events', async () => {
    process.env.DTM_API_KEY = 'dtm-test';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result: [{
      id: 7, locationCoordinates: { latitude: -2.5, longitude: 140.0 },
      countryName: 'Indonesia', admin1Name: 'Papua', numberOfIdpIndividuals: 12500,
      typeOfDisplacement: 'internal', displacementReason: 'conflict', dateOfEvent: '2026-06-01',
    }] }), { status: 200 })));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.events).toHaveLength(1);
    expect(d.events[0].figures).toBe(12500);
    expect(d.events[0].country).toBe('Indonesia');
  });
});

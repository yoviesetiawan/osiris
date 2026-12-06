import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

function fetchFor(items: any[]) {
  return vi.fn(async () => new Response(JSON.stringify({ value: items }), { status: 200 }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/disease-outbreaks', () => {
  it('parses WHO DON entries and geocodes by country', async () => {
    vi.stubGlobal('fetch', fetchFor([{
      ItemDefaultUrl: '/emergencies/disease-outbreak-news/item/2026-DON999',
      Title: 'Ebola disease - Democratic Republic of the Congo',
      Summary: 'Cases rising.', PublicationDateAndTime: '2026-12-01T00:00:00Z',
    }]));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.events.length).toBeGreaterThan(0);
    expect(d.events[0].disease).toContain('Ebola');
    expect(d.events[0].url).toContain('who.int');
    expect(Number.isFinite(d.events[0].lat)).toBe(true);
  });

  it('skips entries that cannot be geocoded', async () => {
    vi.stubGlobal('fetch', fetchFor([{
      ItemDefaultUrl: '/x', Title: 'Disease - Atlantis', Summary: '', PublicationDateAndTime: null,
    }]));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.events).toHaveLength(0);
  });
});

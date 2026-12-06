import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

function fetchFor(events: any[]) {
  return vi.fn(async () => new Response(JSON.stringify(events), { status: 200 }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/prediction-markets', () => {
  it('keeps geopolitical events and formats top outcome', async () => {
    vi.stubGlobal('fetch', fetchFor([
      {
        id: 'e1', title: 'US strikes Iran by December?', slug: 'us-strikes-iran',
        volume: 500, volume1wk: 900, endDate: '2026-12-31', icon: 'https://x/img.jpg',
        tags: [{ label: 'Iran' }, { label: 'Politics' }],
        markets: [{ question: 'Strike?', outcomes: '["Yes","No"]', outcomePrices: '["0.4","0.6"]', volume: '500' }],
      },
      {
        id: 'e2', title: 'Will the Chiefs win the Super Bowl?', slug: 'chiefs',
        volume: 99999, tags: [{ label: 'Sports' }], markets: [],
      },
    ]));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.markets).toHaveLength(1); // sports event filtered out
    expect(d.markets[0].title).toContain('Iran');
    expect(d.markets[0].url).toContain('polymarket.com/event/us-strikes-iran');
    expect(d.markets[0].top_outcome).toBe('Yes 40%');
  });
});

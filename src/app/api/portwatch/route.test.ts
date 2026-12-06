import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const ROW = (portname: string, portid: string, n = 100) => ({
  type: 'Feature',
  attributes: { portname, portid, date: '2026-12-01', n_total: n, n_container: 50, n_tanker: 20, n_dry_bulk: 10, n_general_cargo: 5, n_roro: 0, n_cargo: 15, capacity: 500 },
});

function fetchFor(features: any[]) {
  return vi.fn(async () => new Response(JSON.stringify({ features }), { status: 200 }));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/portwatch', () => {
  it('dedupes chokepoints (first row wins — upstream is date-desc) and maps known straits', async () => {
    vi.stubGlobal('fetch', fetchFor([
      ROW('Malacca Strait', 'malacca'), ROW('Malacca Strait', 'malacca', 300),
      ROW('Strait of Hormuz', 'hormuz'), ROW('Unknown Strait', 'x'),
    ]));
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.total).toBe(2); // unknown strait has no centroid → filtered
    const mal = d.chokepoints.find((c: any) => c.name === 'Malacca Strait');
    expect(mal.n_total).toBe(100);
    expect(mal.indonesia_adjacent).toBe(true);
    expect(Number.isFinite(mal.lat)).toBe(true);
  });

  it('502s with no cache', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(502);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const PAGE = (items: any[], maxPages = 1) => ({ page: 1, maxPages, items });
const ROWS = [
  { year: 2025, coo: 'SYR', coo_iso: 'SYR', coo_name: 'Syrian Arab Rep.', coa_iso: 'TUR', coa_name: 'Türkiye', refugees: 3000000, asylum_seekers: 100, idps: 7408909, ooc: 0 },
  { year: 2025, coo: 'SYR', coo_iso: 'SYR', coo_name: 'Syrian Arab Rep.', coa_iso: 'LBN', coa_name: 'Lebanon', refugees: 800000, asylum_seekers: 50, idps: 0, ooc: 0 },
  { year: 2025, coo: '-', coo_iso: '-', coo_name: '-', coa_iso: 'UKR', coa_name: 'Ukraine', refugees: 5000, asylum_seekers: 10, idps: 0, ooc: 0 },
];

function mockFetch() {
  return vi.fn(async (url: any) => {
    const u = String(url);
    if (u.includes('unhcr.org')) {
      // Second page only needed if mock decides; single page here.
      return new Response(JSON.stringify(PAGE(ROWS)), { status: 200 });
    }
    throw new Error('unexpected ' + u);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/refugees', () => {
  it('rolls up refugee outflow per origin iso and asylum hosts', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const GET = await freshGET();
    const d = await (await GET()).json();
    const syr = d.origins.find((o: any) => o.iso === 'SY');
    expect(syr).toBeTruthy();
    expect(syr.refugees).toBe(3800000);
    expect(Number.isFinite(syr.lat)).toBe(true);
    const tur = d.asylum.find((a: any) => a.iso === 'TR');
    expect(tur.hosted).toBe(3000100);
  });

  it('502s when upstream fails all pages', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })));
    const GET = await freshGET();
    expect((await GET()).status).toBe(502);
  });
});

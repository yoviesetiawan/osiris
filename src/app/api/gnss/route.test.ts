import { afterEach, describe, expect, it, vi } from 'vitest';

/** The route caches its payload process-wide — a fresh module per test. */
async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const req = (q = '') => new Request(`http://localhost/api/gnss${q}`);

const MANIFEST = 'date,suspect,num_bad_hexes,source\n2027-01-01,false,10,merged\n2027-01-02,false,12,merged\n';
const DAY = [
  'hex,count_good_aircraft,count_bad_aircraft',
  '84005c1ffffffff,20,10',   // high band: (10-1)/30 = 30%
  '84005cdffffffff,50,3',    // medium: (3-1)/53 ≈ 3.8%
  '8400cc9ffffffff,90,1',    // low: (1-1)/91 = 0%
].join('\n');

function fetchFor(day = DAY, manifest = MANIFEST) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('manifest.csv')) return new Response(manifest, { status: 200 });
    if (url.includes('-h3_4.csv')) return new Response(day, { status: 200 });
    return new Response('nope', { status: 404 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/gnss', () => {
  it('serves the latest day from the manifest with gpsjam banding', async () => {
    vi.stubGlobal('fetch', fetchFor());
    const body = await (await (await freshGET())(req())).json();
    expect(body.date).toBe('2027-01-02');
    expect(body.cells.length).toBe(3);
    const bands = Object.fromEntries(body.cells.map((c: any) => [c.h3, c.band]));
    expect(bands['84005c1ffffffff']).toBe('high');
    expect(bands['84005cdffffffff']).toBe('medium');
    expect(bands['8400cc9ffffffff']).toBe('low');
    expect(body.stats.high).toBe(1);
  });

  it('honours an explicit ?date=YYYY-MM-DD', async () => {
    vi.stubGlobal('fetch', fetchFor());
    const body = await (await (await freshGET())(req('?date=2027-01-01'))).json();
    expect(body.date).toBe('2027-01-01');
  });

  it('returns 502 when upstream is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET())(req());
    expect(res.status).toBe(502);
  });
});

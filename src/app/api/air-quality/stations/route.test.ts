import { describe, it, expect, vi, beforeEach } from 'vitest';
const load = () => import('./route');
import { NextRequest } from 'next/server';

const req = (bbox: string) => new NextRequest(`http://x/api/air-quality/stations?bbox=${bbox}`);
const json = (b: any, status = 200) => new Response(JSON.stringify(b), { status });

const location = (id: number, sensorId: number, name = 'Test St') => ({
  id, name,
  coordinates: { latitude: -6.2, longitude: 106.8 },
  sensors: [{ id: sensorId, name: 'pm25', parameter: { id: 2, name: 'pm25' } }],
  provider: { name: 'Gov' }, country: { name: 'Indonesia' },
});
const latest = (sensorId: number, value: number) => ({
  results: [{ sensorsId: sensorId, value, datetime: { utc: '2026-12-06T14:00:00Z' } }],
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  process.env.OPENAQ_API_KEY = 'test-key';
});

describe('pm25ToAqi', () => {
  it('converts EPA breakpoints', async () => {
    const { pm25ToAqi } = await load();
    expect(pm25ToAqi(4.0)).toBeLessThanOrEqual(50);
    expect(pm25ToAqi(20)).toBeGreaterThanOrEqual(51);
    expect(pm25ToAqi(40)).toBeGreaterThanOrEqual(101);
    expect(pm25ToAqi(116.3)).toBe(194);
    expect(pm25ToAqi(-1)).toBeNull();
  });
});

describe('GET /api/air-quality/stations', () => {
  it('rejects a malformed bbox', async () => {
    const { GET } = await load();
    expect((await GET(req('a,b,c'))).status).toBe(400);
    expect((await GET(req('10,20,5,30'))).status).toBe(400);
  });

  it('returns empty when zoomed past MAX_SPAN', async () => {
    const { GET } = await load();
    const res = await GET(req('-100,-40,100,40'));
    const body = await res.json();
    expect(body.count).toBe(0);
  });

  it('resolves stations with pm25 → AQI', async () => {
    const f = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/locations?')) return json({ results: [location(1, 500, 'Depok')] });
      if (u.includes('/latest')) return json(latest(500, 116.3));
      return json({});
    });
    vi.stubGlobal('fetch', f);
    const { GET } = await load();
    const res = await GET(req('100,-7,114,-5'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stations[0]).toMatchObject({ name: 'Depok', aqi: 194, cat: 'Unhealthy', pm25: 116.3, country: 'Indonesia' });
  });

  it('sends the api key upstream', async () => {
    const f = vi.fn(async (url: any, opts: any) => {
      expect(opts.headers['x-api-key']).toBe('test-key');
      return json({ results: [] });
    });
    vi.stubGlobal('fetch', f);
    const { GET } = await load();
    await GET(req('100,-7,114,-5'));
    expect(f).toHaveBeenCalled();
  });

  it('503s without a key', async () => {
    delete process.env.OPENAQ_API_KEY;
    const { GET } = await load();
    const res = await GET(req('100,-7,114,-5'));
    expect(res.status).toBe(503);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
const load = () => import('./route');

const cell = (aqi: number, lat = -6.2, lng = 106.8) => ({
  latitude: lat, longitude: lng,
  current: { us_aqi: aqi, pm2_5: 20, pm10: 30, nitrogen_dioxide: 10, ozone: 40, time: '2026-12-06T15:00' },
});

const json = (b: any, status = 200) => new Response(JSON.stringify(b), { status });

// The route chunks its coordinate lists over several upstream calls — answer
// each with one row per requested pair so tests don't depend on the chunking.
const gridMock = (aqi: number, dropFirst = false) => vi.fn(async (u: any) => {
  const url = new URL(String(u));
  const lats = url.searchParams.get('latitude')!.split(',');
  const lngs = url.searchParams.get('longitude')!.split(',');
  return json(lats.map((la, i) => (dropFirst && i === 0)
    ? { latitude: +la, longitude: +lngs[i], current: {} }
    : cell(aqi, +la, +lngs[i])));
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.useRealTimers();
});

describe('aqiCategory', () => {
  it('bands US AQI correctly', async () => {
    const { aqiCategory } = await load();
    expect(aqiCategory(42)).toBe('Good');
    expect(aqiCategory(75)).toBe('Moderate');
    expect(aqiCategory(150)).toBe('Unhealthy for sensitive groups');
    expect(aqiCategory(153)).toBe('Unhealthy');
    expect(aqiCategory(250)).toBe('Very unhealthy');
    expect(aqiCategory(400)).toBe('Hazardous');
  });
});

describe('GET /api/air-quality', () => {
  it('maps the model grid into points across chunks', async () => {
    const f = gridMock(153);
    vi.stubGlobal('fetch', f);
    const { GET } = await load();
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.count).toBeGreaterThan(700); // 25x59 cells at the 6° step
    expect(body.points[0]).toMatchObject({ aqi: 153, cat: 'Unhealthy', pm25: 20 });
    expect(f.mock.calls.length).toBeGreaterThan(1); // chunked upstream calls
  });

  it('drops cells without a finite AQI', async () => {
    vi.stubGlobal('fetch', gridMock(153, true));
    const { GET } = await load();
    const res = await GET();
    const body = await res.json();
    expect(body.count).toBeGreaterThan(700);
    // one row per chunk carried no AQI and was filtered out
    expect(body.points.some((p: any) => p.lat === -72 && p.lng === -174)).toBe(false);
  });

  it('serves stale cache when the upstream fails', async () => {
    vi.stubGlobal('fetch', gridMock(80));
    const { GET } = await load();
    await GET();
    vi.setSystemTime(Date.now() + 31 * 60_000); // past the 30-min cache window
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.count).toBeGreaterThan(700);
  });

  it('502s on upstream failure with no cache', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
    const { GET } = await load();
    const res = await GET();
    expect(res.status).toBe(502);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bmkgCoords, bmkgTime } from './route';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const USGS = {
  type: 'FeatureCollection',
  features: [{
    id: 'us-1', type: 'Feature',
    geometry: { type: 'Point', coordinates: [113.07, -6.25, 10] },
    properties: { mag: 5.6, place: '108 km NNE of Bangkalan', time: Date.UTC(2026, 11, 6, 6, 3, 0), tsunami: 0, type: 'earthquake' },
  }],
};

const BMKG_WRAP = (events: any[]) => JSON.stringify({ Infogempa: { gempa: events } });
const QUAKE = (over: any = {}) => ({
  Tanggal: '06 Des 2026', Jam: '13:03:18 WIB', Coordinates: '-6.25,113.07',
  Lintang: '6.25 LS', Bujur: '113.07 BT', Magnitude: '5.6', Kedalaman: '10 km',
  Wilayah: '89 km TimurLaut BANGKALAN-JATIM', Potensi: 'tidak berpotensi TSUNAMI', ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BMKG parsers', () => {
  it('parses Indonesian date + WIB time into epoch ms', () => {
    expect(bmkgTime('06 Des 2026', '13:03:18 WIB')).toBe(Date.UTC(2026, 11, 6, 6, 3, 18));
    expect(bmkgTime('06 Des 2026', '14:03:18 WITA')).toBe(Date.UTC(2026, 11, 6, 6, 3, 18));
    expect(bmkgTime('bad', 'x')).toBeNull();
  });

  it('parses Coordinates string, falls back to Lintang/Bujur', () => {
    expect(bmkgCoords({ Coordinates: '-6.25,113.07' })).toEqual([-6.25, 113.07]);
    expect(bmkgCoords({ Lintang: '3.05 LU', Bujur: '126.91 BT' })).toEqual([3.05, 126.91]);
    expect(bmkgCoords({})).toBeNull();
  });
});

describe('GET /api/earthquakes (USGS + BMKG merge)', () => {
  it('tags a BMKG match on the USGS row instead of duplicating it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('usgs')) return new Response(JSON.stringify(USGS), { status: 200 });
      if (u.includes('gempaterkini')) return new Response(BMKG_WRAP([QUAKE()]), { status: 200 });
      return new Response(BMKG_WRAP([]), { status: 200 });
    }));
    const body = await (await (await freshGET())()).json();
    expect(body.earthquakes).toHaveLength(1);
    expect(body.earthquakes[0].source).toBe('usgs+bmkg');
  });

  it('adds BMKG-only events the USGS feed does not carry', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('usgs')) return new Response(JSON.stringify({ features: [] }), { status: 200 });
      if (u.includes('gempaterkini')) return new Response(BMKG_WRAP([QUAKE()]), { status: 200 });
      return new Response(BMKG_WRAP([QUAKE({ Jam: '14:00:00 WIB', Coordinates: '-6.30,113.10', Magnitude: '3.1', Dirasakan: 'III Denpasar' })]), { status: 200 });
    }));
    const body = await (await (await freshGET())()).json();
    expect(body.earthquakes).toHaveLength(2);
    expect(body.earthquakes.map((e: any) => e.source)).toEqual(['bmkg', 'bmkg']);
    expect(body.bmkg).toBe(2);
  });

  it('dedupes the same quake across gempaterkini and dirasakan feeds', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('usgs')) return new Response(JSON.stringify({ features: [] }), { status: 200 });
      if (u.includes('gempaterkini')) return new Response(BMKG_WRAP([QUAKE()]), { status: 200 });
      return new Response(BMKG_WRAP([QUAKE({ Dirasakan: 'IV Bangkalan' })]), { status: 200 });
    }));
    const body = await (await (await freshGET())()).json();
    expect(body.earthquakes).toHaveLength(1);
    expect(body.earthquakes[0].felt).toBe('IV Bangkalan');
  });

  it('still responds when BMKG is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('usgs')) return new Response(JSON.stringify(USGS), { status: 200 });
      throw new Error('bmkg down');
    }));
    const body = await (await (await freshGET())()).json();
    expect(body.earthquakes).toHaveLength(1);
    expect(body.earthquakes[0].source).toBe('usgs');
  });
});

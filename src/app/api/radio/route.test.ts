import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const STATION = (uuid: string, over: Record<string, any> = {}) => ({
  stationuuid: uuid,
  name: `Station ${uuid}`,
  url_resolved: 'https://stream.example.com/live',
  url: 'https://stream.example.com/live',
  geo_lat: 40.7, geo_long: -74,
  country: 'United States', countrycode: 'US',
  tags: 'news,talk', codec: 'MP3', bitrate: 128, clickcount: 100,
  homepage: 'https://example.com',
  ...over,
});

function fetchFor(stations: any[][]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/json/servers')) return new Response(JSON.stringify([{ name: 'de1.api.radio-browser.info' }]), { status: 200 });
    const tag = new URL(url).searchParams.get('tag');
    return new Response(JSON.stringify(stations[tag ? 1 : 0] ?? []), { status: 200 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/radio', () => {
  it('returns normalized geo-tagged stations, deduped across queries', async () => {
    const shared = STATION('a');
    vi.stubGlobal('fetch', fetchFor([[shared, STATION('b')], [shared, STATION('c', { tags: 'scanner,police' })]]));
    const body = await (await (await freshGET())()).json();
    const ids = body.stations.map((s: any) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(body.stations.find((s: any) => s.id === 'c').cat).toBe('scanner');
    expect(body.stations[0]).toMatchObject({ url: 'https://stream.example.com/live', lat: 40.7, lng: -74 });
  });

  it('drops stations without https stream or coords', async () => {
    vi.stubGlobal('fetch', fetchFor([[
      STATION('ok'),
      STATION('http', { url_resolved: 'http://insecure/stream' }),
      STATION('nogeo', { geo_lat: null, geo_long: null }),
    ]]));
    const body = await (await (await freshGET())()).json();
    expect(body.stations.map((s: any) => s.id)).toEqual(['ok']);
  });

  it('returns 502 when the mirror pool fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const res = await (await freshGET())();
    expect(res.status).toBe(502);
  });
});

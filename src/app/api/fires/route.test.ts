import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const MODIS_CSV = [
  'latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_t31,frp,daynight',
  '-10,20,320,1,1,2026-01-01,0100,A,MODIS,90,6.1,300,10,N',
  '-11,21,321,1,1,2026-01-01,0100,A,MODIS,91,6.1,301,11,N',
  '-12,22,322,1,1,2026-01-01,0100,A,MODIS,92,6.1,302,12,N',
].join('\n');

const EMPTY_EONET = JSON.stringify({ events: [] });

function mockFireFetch(handler: (url: string) => Response) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('eonet.gsfc.nasa.gov')) return new Response(EMPTY_EONET, { status: 200 });
    return handler(url);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/fires', () => {
  it('prefers the fast keyless FIRMS CSV even when a key is configured', async () => {
    const previousKey = process.env.FIRMS_API_KEY;
    process.env.FIRMS_API_KEY = 'test-firms-key';

    try {
      const fetchMock = mockFireFetch(url =>
        new Response(url.includes('MODIS_C6_1_Global_24h') ? MODIS_CSV : '', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const body = await (await GET()).json();
      expect(body.source).toBe('NASA-FIRMS (MODIS)');
      expect(body.total).toBe(3);
      expect(fetchMock.mock.calls.some(call => String(call[0]).includes('/api/area/csv/'))).toBe(false);
    } finally {
      if (previousKey === undefined) delete process.env.FIRMS_API_KEY;
      else process.env.FIRMS_API_KEY = previousKey;
    }
  });

  it('falls back to the keyed FIRMS area API when the keyless CSVs fail', async () => {
    const previousKey = process.env.FIRMS_API_KEY;
    process.env.FIRMS_API_KEY = 'test-firms-key';

    try {
      const fetchMock = mockFireFetch(url =>
        new Response(url.includes('/api/area/csv/test-firms-key/MODIS_NRT/') ? MODIS_CSV : '', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const body = await (await GET()).json();
      expect(body.source).toBe('NASA-FIRMS API (MODIS)');
      expect(body.total).toBe(3);
      expect(fetchMock.mock.calls.some(call => String(call[0]).includes('/api/area/csv/test-firms-key/'))).toBe(true);
    } finally {
      if (previousKey === undefined) delete process.env.FIRMS_API_KEY;
      else process.env.FIRMS_API_KEY = previousKey;
    }
  });
});

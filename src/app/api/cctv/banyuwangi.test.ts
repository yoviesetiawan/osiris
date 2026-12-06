import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSourceCache } from '@/lib/sourceCache';
import { CATALOG_URL, fetchBanyuwangiCameras, mapBwiCamera, PARTNER_CATALOG_URL, type BwiCamera } from './banyuwangi';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSourceCache();
});

const cam = (id: number, over: Partial<BwiCamera> = {}): BwiCamera => ({
  id,
  name: 'ASDP ARAH PINTU MASUK STASIUN KETAPANG',
  public_enabled: true,
  metadata: { kategori: 'ASDP' },
  location: { latitude: '-8.1416368', longitude: '114.3992375' },
  ...over,
});

const stubCatalog = (rows: BwiCamera[], partner = [] as unknown[]) => vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
  const u = String(url);
  if (u === CATALOG_URL) return new Response(JSON.stringify(rows));
  if (u === PARTNER_CATALOG_URL) return new Response(JSON.stringify(partner));
  return new Response('not found', { status: 404 });
}));

describe('Banyuwangi cameras', () => {
  it('maps a public camera to a viewer-link marker', () => {
    expect(mapBwiCamera(cam(107))).toEqual([{
      id: 'bwi-cam-107',
      lat: -8.141637,
      lng: 114.399238,
      name: 'ASDP ARAH PINTU MASUK STASIUN KETAPANG',
      city: 'Ketapang',
      country: 'Indonesia',
      stream_url: '/api/cctv/banyuwangi-stream?cam=107&path=index.m3u8',
      stream_type: 'hls',
      external_url: 'https://live.banyuwangikab.go.id/cctv/107',
      source: 'Pemkab Banyuwangi CCTV',
    }]);
  });

  it('drops cameras that are not explicitly public', () => {
    expect(mapBwiCamera(cam(23, { public_enabled: false }))).toEqual([]);
    expect(mapBwiCamera(cam(23, { public_enabled: null }))).toEqual([]);
  });

  it('drops cameras outside the regency or without a usable id', () => {
    expect(mapBwiCamera(cam(7, { location: { latitude: '-6.2', longitude: '106.8' } }))).toEqual([]);
    expect(mapBwiCamera({ ...cam(0), id: 'abc' })).toEqual([]);
  });

  it('reads the catalogue and adds partner thumbnails', async () => {
    stubCatalog([cam(107), cam(23, { public_enabled: false })], [{ cam_id: 107, img: 'https://nos.wjv-1.neo.id/x/cam.jpg' }]);
    const cams = await fetchBanyuwangiCameras();
    expect(cams.map(c => c.id)).toEqual(['bwi-cam-107']);
    expect(cams[0].feed_url).toBe('https://nos.wjv-1.neo.id/x/cam.jpg');
    expect(cams[0].stream_url).toBe('/api/cctv/banyuwangi-stream?cam=107&path=index.m3u8');
    expect(cams[0].stream_type).toBe('hls');
  });

  it('keeps markers when the partner catalogue is down', async () => {
    stubCatalog([cam(107)]);
    const cams = await fetchBanyuwangiCameras();
    expect(cams).toHaveLength(1);
    expect(cams[0].feed_url).toBeUndefined();
  });
});

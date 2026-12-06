import { afterEach, describe, expect, it, vi } from 'vitest';
import { stealthFetch } from '@/lib/stealthFetch';
import { fetchHcmcCameras, mapNotisCamera } from './hcmc';

vi.mock('@/lib/stealthFetch', () => ({ stealthFetch: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

const notisCam = (_id: string, over: Record<string, unknown> = {}) => ({
  _id,
  id: 'TTH 3.2',
  name: 'Mai Chí Thọ - Đồng Văn Cống 2',
  dist: 'Quận 2',
  loc: { type: 'Point', coordinates: [106.74994468688965, 10.787685119587834] as [number, number] },
  liveviewUrl: `cameras/${_id}/snapshot`,
  ...over,
});

describe('mapNotisCamera', () => {
  it('maps a notis record to a relay-pinned HCMC camera', () => {
    expect(mapNotisCamera(notisCam('56de42f611f398ec0c481282'))).toEqual({
      id: 'hcmc-56de42f611f398ec0c481282',
      lat: 10.787685119587834,
      lng: 106.74994468688965,
      name: 'Mai Chí Thọ - Đồng Văn Cống 2',
      city: 'Ho Chi Minh City',
      country: 'Vietnam',
      feed_url: '/api/cctv/hcmc-stream?id=56de42f611f398ec0c481282',
      external_url: 'https://giaothong.hochiminhcity.gov.vn/',
      source: 'HCMC DoT — Trung tâm Quản lý Giao thông',
    });
  });

  it('uses the district as city for provincial records', () => {
    const c = mapNotisCamera(notisCam('56de42f611f398ec0c481282', { dist: 'Bình Dương' }));
    expect(c?.city).toBe('Bình Dương');
  });

  it('drops bad ids and out-of-region coordinates', () => {
    expect(mapNotisCamera(notisCam('nope'))).toBeNull();
    expect(mapNotisCamera(notisCam('56de42f611f398ec0c481282', { loc: { coordinates: [0, 0] } }))).toBeNull();
    expect(mapNotisCamera(notisCam('56de42f611f398ec0c481282', { loc: { coordinates: [-74.0, 40.7] } }))).toBeNull();
  });
});

describe('fetchHcmcCameras notis fallback', () => {
  it('emits cameras from the notis index when AjaxPro SearchQuery fails', async () => {
    vi.mocked(stealthFetch).mockImplementation(async url => {
      const u = String(url);
      if (u.includes('api.notis.vn')) {
        return Response.json([
          notisCam('56de42f611f398ec0c481282'),
          notisCam('5a824c3e5058170011f6eaae'),
          notisCam('56de42f611f398ec0c481282'), // dupe
        ]);
      }
      return new Response('portal down', { status: 502 });
    });
    const cams = await fetchHcmcCameras();
    expect(cams.map(c => c.id)).toEqual([
      'hcmc-56de42f611f398ec0c481282',
      'hcmc-5a824c3e5058170011f6eaae',
    ]);
  });
});

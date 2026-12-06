import { afterEach, describe, expect, it, vi } from 'vitest';
import { stealthFetch } from '@/lib/stealthFetch';
import { fetchGialaiCameras } from './gialai';

vi.mock('@/lib/stealthFetch', () => ({ stealthFetch: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

const cam = (_id: string, over: Record<string, unknown> = {}) => ({
  _id,
  id: 'CCTV-XA-1',
  name: 'Tòa nhà TMS 1',
  dist: 'Phường Quy Nhơn',
  loc: { type: 'Point', coordinates: [109.233026504517, 13.7706120538195] },
  liveviewUrl: `cameras/${_id}/snapshot`,
  ...over,
});

describe('Gia Lai TTGT cameras', () => {
  it('maps a camera record to a relay-pinned marker', async () => {
    vi.mocked(stealthFetch).mockResolvedValue(Response.json([cam('6082b1945876570010111682')]));
    const cams = await fetchGialaiCameras();
    expect(cams).toEqual([{
      id: 'gialai-6082b1945876570010111682',
      lat: 13.7706120538195,
      lng: 109.233026504517,
      name: 'Tòa nhà TMS 1',
      city: 'Phường Quy Nhơn',
      country: 'Vietnam',
      feed_url: '/api/cctv/hcmc-stream?id=6082b1945876570010111682&src=gialai',
      external_url: 'https://ttgt.gialai.gov.vn/',
      source: 'Gia Lai DoT — TTGT',
    }]);
  });

  it('drops malformed ids, missing coords, out-of-province rows and dupes', async () => {
    vi.mocked(stealthFetch).mockResolvedValue(Response.json([
      cam('not-hex'),
      cam('6082b1945876570010111683', { loc: { coordinates: [0, 0] } }),
      cam('6082b1945876570010111684', { loc: { coordinates: [106.7, 10.77] } }), // HCMC coords
      cam('6082b1945876570010111685'),
      cam('6082b1945876570010111685'), // duplicate id
    ]));
    const cams = await fetchGialaiCameras();
    expect(cams.map(c => c.id)).toEqual(['gialai-6082b1945876570010111685']);
  });

  it('throws on upstream failure so the region cache keeps the last good set', async () => {
    vi.mocked(stealthFetch).mockResolvedValue(new Response('err', { status: 500 }));
    await expect(fetchGialaiCameras()).rejects.toThrow('Gia Lai cameras HTTP 500');
  });
});

import { afterEach, describe, it, expect, vi } from 'vitest';
import { clearSourceCache } from '@/lib/sourceCache';
import { fetchWisconsinCameras } from './wisconsin';
import { WI_POSITIONS } from './wisconsin-positions';

vi.mock('@/lib/stealthFetch', () => ({ stealthFetch: vi.fn() }));
import { stealthFetch } from '@/lib/stealthFetch';

afterEach(() => {
  vi.mocked(stealthFetch).mockReset();
  clearSourceCache();
});

/** A scrape row as Legal-IPTV's 511wi-org.json publishes it. */
const scrape = (name: string, stream: string | null = `https://cctv2.dot.wi.gov:443/rtplive/CCTV-40-0210/playlist.m3u8`, img = 'https://511wi.gov/map/Cctv/449--7') => ({
  name,
  img,
  stream_url: stream,
});

const list = (episodes: unknown[]) => Response.json([{ name: 'Wisconsin - Traffic Cameras', episodes }]);

describe('fetchWisconsinCameras', () => {
  it('joins scraped stream URLs onto recovered positions by normalized name', async () => {
    const [name, lat, lng] = WI_POSITIONS[0];
    vi.mocked(stealthFetch).mockResolvedValueOnce(list([
      scrape(name),
      scrape('not a real camera name'),
      scrape(name, 'rtsp://not-hls'),
    ]));
    const cams = await fetchWisconsinCameras();
    expect(cams).toEqual([{
      id: 'wisdot-0',
      lat,
      lng,
      name,
      city: 'Wisconsin',
      country: 'US',
      feed_url: 'https://511wi.gov/map/Cctv/449--7',
      stream_url: 'https://cctv2.dot.wi.gov:443/rtplive/CCTV-40-0210/playlist.m3u8',
      stream_type: 'hls',
      source: 'WisDOT',
    }]);
  });

  it('returns empty when the scrape is unreachable', async () => {
    vi.mocked(stealthFetch).mockRejectedValueOnce(new Error('network'));
    expect(await fetchWisconsinCameras()).toEqual([]);
  });
});

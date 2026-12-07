import { cachedSource } from '@/lib/sourceCache';
import type { CctvCamera } from './types';
import { stealthFetch } from '@/lib/stealthFetch';
import { WI_POSITIONS } from './wisconsin-positions';

/**
 * OSIRIS — Wisconsin DOT cameras (511wi.gov)
 *
 * The 511wi.gov catalogue sits behind a WAF that answers 403 to every
 * non-browser client, so the IBI 511 loader cannot read it. The camera
 * positions are recovered from a published snapshot (see
 * wisconsin-positions.ts — AXIOM-APSAP's us-wi.json, a Feb-2024 dump of the
 * same catalogue), and the live HLS playlist URLs come from Legal-IPTV's
 * weekly-refreshed scrape of 511wi. Camera names match almost one-to-one
 * between the two lists, so the join is by normalized name.
 *
 * Streams play from both cctv1 and cctv2.dot.wi.gov, keyless, CORS *.
 * The still URLs (511wi.gov/map/Cctv/{id}) WAF-block this server but may
 * answer real browsers, so they are kept as feed_url either way.
 */

const STREAM_LIST_URL =
  'https://raw.githubusercontent.com/UzunMuhalefet/Legal-IPTV/main/scrapers/511wi-org/511wi-org.json';

interface LegalIptvEpisode {
  name?: string;
  img?: string;
  stream_url?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const POSITIONS_BY_NAME = new Map(
  WI_POSITIONS.map(([name, lat, lng]) => [norm(name), { name, lat, lng }] as const),
);

function toCamera(ep: LegalIptvEpisode, index: number): CctvCamera | null {
  if (!ep.name || !ep.stream_url || !/\.m3u8(\?|$)/i.test(ep.stream_url)) return null;
  const pos = POSITIONS_BY_NAME.get(norm(ep.name));
  if (!pos) return null;
  return {
    id: `wisdot-${index}`,
    lat: pos.lat,
    lng: pos.lng,
    name: pos.name,
    city: 'Wisconsin',
    country: 'US',
    ...(ep.img ? { feed_url: ep.img } : {}),
    stream_url: ep.stream_url,
    stream_type: 'hls' as const,
    source: 'WisDOT',
  };
}

async function loadWisconsinCameras(): Promise<CctvCamera[]> {
  try {
    const res = await stealthFetch(STREAM_LIST_URL, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    const episodes: LegalIptvEpisode[] = Array.isArray(data?.[0]?.episodes) ? data[0].episodes : [];
    const cams: CctvCamera[] = [];
    episodes.forEach((ep, i) => {
      const cam = toCamera(ep, i);
      if (cam) cams.push(cam);
    });
    return cams;
  } catch {
    return [];
  }
}

export const fetchWisconsinCameras = cachedSource('wisconsin', loadWisconsinCameras);

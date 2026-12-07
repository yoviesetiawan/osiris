import { NextResponse } from 'next/server';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — Live TV channels (iptv-org, public, keyless)
 *
 * Joins the iptv-org channel catalogue onto its stream list and places each
 * channel at its country centroid — same convention as /api/radio, whose
 * station markers already work this way. Only channels with at least one
 * playable stream are emitted.
 *
 *   GET /api/tv-channels → { channels: [{id,name,country,lat,lng,logo,stream_url,...}] }
 */

const CHANNELS_URL = 'https://iptv-org.github.io/api/channels.json';
const STREAMS_URL = 'https://iptv-org.github.io/api/streams.json';
const TTL_MS = 12 * 60 * 60_000;

interface IptvChannel {
  id: string;
  name?: string;
  country?: string;
  categories?: string[];
  logo?: string | null;
  is_nsfw?: boolean;
  website?: string | null;
}

interface IptvStream {
  channel: string;
  url: string;
  referrer?: string | null;
  user_agent?: string | null;
}

let cached: { body: unknown; at: number } | null = null;
let inflight: Promise<unknown> | null = null;

async function build() {
  const [chRes, stRes] = await Promise.all([
    fetch(CHANNELS_URL, { signal: AbortSignal.timeout(30_000) }),
    fetch(STREAMS_URL, { signal: AbortSignal.timeout(30_000) }),
  ]);
  if (!chRes.ok || !stRes.ok) throw new Error(`iptv-org ${chRes.status}/${stRes.status}`);

  const channels: IptvChannel[] = await chRes.json();
  const streams: IptvStream[] = await stRes.json();

  // First stream per channel wins — the lists are ordered by preference.
  const streamByChannel = new Map<string, IptvStream>();
  for (const s of streams) {
    if (s.channel && s.url && !streamByChannel.has(s.channel)) {
      streamByChannel.set(s.channel, s);
    }
  }

  const out = [];
  for (const c of channels) {
    if (c.is_nsfw || !c.name || !c.country) continue;
    const stream = streamByChannel.get(c.id);
    const centroid = centroidFor(c.country);
    if (!stream || !centroid) continue;
    out.push({
      id: c.id,
      name: c.name,
      country: c.country,
      lat: centroid[1],
      lng: centroid[0],
      logo: c.logo ?? null,
      categories: c.categories ?? [],
      website: c.website ?? null,
      stream_url: stream.url,
      media_type: 'hls',
    });
  }

  return {
    channels: out,
    total: out.length,
    source: 'iptv-org (public catalogue, updated daily)',
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cached && Date.now() - cached.at < TTL_MS) {
    return NextResponse.json(cached.body);
  }
  if (!inflight) {
    inflight = build()
      .then((body) => {
        cached = { body, at: Date.now() };
        return body;
      })
      .finally(() => { inflight = null; });
  }
  try {
    const body = await inflight;
    return NextResponse.json(body, {
      headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200' },
    });
  } catch (e) {
    if (cached) return NextResponse.json(cached.body);
    return NextResponse.json(
      { error: 'tv-channels fetch failed', detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}

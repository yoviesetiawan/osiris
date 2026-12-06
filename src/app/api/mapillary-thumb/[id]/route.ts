import { NextRequest, NextResponse } from 'next/server';

/**
 * OSIRIS — Mapillary photo resolver.
 *
 *   GET /api/mapillary-thumb/{imageId} → 302 redirect to the CDN image
 *
 * The graph endpoint answers `thumb_1024_url` (token required); the CDN URL
 * it returns needs no token, so we hand the browser a redirect instead of
 * piping megabytes through the route. Resolved URLs are cached a day.
 */

const TTL = 24 * 3600_000;
const mem = new Map<string, { url: string; ts: number }>();
const inFlight = new Map<string, Promise<string | null>>();

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) return NextResponse.json({ error: 'bad_id' }, { status: 400 });

  const key = process.env.MAPILLARY_ACCESS_TOKEN;
  if (!key) return NextResponse.json({ error: 'no_key' }, { status: 503 });

  const hit = mem.get(id);
  if (hit && Date.now() - hit.ts < TTL) return NextResponse.redirect(hit.url);

  let pending = inFlight.get(id);
  if (!pending) {
    pending = (async () => {
      const res = await fetch(
        `https://graph.mapillary.com/${id}?fields=thumb_1024_url&access_token=${encodeURIComponent(key)}`,
        { signal: AbortSignal.timeout(10000) },
      );
      if (!res.ok) return null;
      const url = (await res.json())?.thumb_1024_url;
      return typeof url === 'string' && url.startsWith('https://') ? url : null;
    })().finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
  }
  const url = await pending;
  if (!url) {
    if (hit) return NextResponse.redirect(hit.url);
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  mem.set(id, { url, ts: Date.now() });
  if (mem.size > 2048) mem.delete(mem.keys().next().value!);
  return NextResponse.redirect(url);
}

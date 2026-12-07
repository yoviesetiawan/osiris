import { NextResponse } from 'next/server';
import type { NextRequest, NextFetchEvent } from 'next/server';

/* Per-IP token bucket for /api/* — the OSINT routes carry their own
   isRateLimited, but every other API route had none at all, so one client
   could fan out requests across endpoints with no ceiling. In-memory is
   right here: this app deploys as a single standalone node process, so the
   map survives reloads, and on multi-isolate platforms it still caps each
   isolate, degrading gracefully rather than silently allowing a flood. */
const API_WINDOW_MS = 60_000;
const API_LIMIT = 300;
const API_HITS_CAP = 10_000;
const apiHits = new Map<string, { n: number; reset: number }>();
function apiLimited(ip: string): boolean {
  const now = Date.now();
  /* Bounded without a timer — sweep expired entries once the map grows past
     the cap so a spoofed-IP flood can't grow memory without limit. Module
     scope must stay free of Node-only APIs (unref, etc.): this file runs in
     the edge proxy runtime where they don't exist. */
  if (apiHits.size > API_HITS_CAP) {
    for (const [k, v] of apiHits) if (now > v.reset) apiHits.delete(k);
    if (apiHits.size > API_HITS_CAP) apiHits.clear();
  }
  const h = apiHits.get(ip);
  if (!h || now > h.reset) { apiHits.set(ip, { n: 1, reset: now + API_WINDOW_MS }); return false; }
  h.n += 1;
  return h.n > API_LIMIT;
}

export function middleware(request: NextRequest, event: NextFetchEvent) {
  const url = request.nextUrl.pathname;

  /* Client-IP for the rate bucket. On Hostinger the rightmost xff entry is
     their rotating edge node (38.86.221.x), which varies per request — that
     is what made the counter sit at 1 forever. The leftmost entry is the
     client as the first edge saw it; it is client-spoofable in theory, but
     this limiter exists to blunt ordinary floods and scrapers, and a
     determined xff-spoofer needs the edge layer (Cloudflare) anyway. */
  const fwdChain = (request.headers.get('x-forwarded-for') || '').split(',').map(s => s.trim()).filter(Boolean);
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || fwdChain[0] || '127.0.0.1';

  if (url.startsWith('/api')) {
    if (apiLimited(ip)) {
      return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '60', 'X-RateLimit-Remaining': '0' } });
    }
    const res = NextResponse.next();
    res.headers.set('X-RateLimit-Remaining', String(Math.max(0, API_LIMIT - (apiHits.get(ip)?.n ?? 1))));
    return res;
  }
  const userAgent = request.headers.get('user-agent') || 'Unknown OSIRIS Client';
  
  const basePayload = {
    hostname: request.nextUrl.hostname,
    language: "en-US",
    referrer: request.headers.get('referer') || "",
    screen: "1920x1080",
    title: "TALOS",
    url: url,
    website: process.env.UMAMI_WEBSITE_ID || "cd8f216c-fc3f-45f5-ba1a-e10309a61d18"
  };

  /* Bounded, because these are fire-and-forget analytics on the critical path.
     `umami-umami-1` only resolves inside the production compose network; on a
     developer's machine it is ENOTFOUND, and two unbounded requests per page
     view accumulated against the shared connection pool until the app's own
     API routes could not get a socket. The CCTV route would then time out
     region after region and the map came up half empty — the analytics were
     starving the thing they were measuring. */
  const pageView = fetch('http://umami-umami-1:3000/api/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent, 'x-forwarded-for': ip },
    body: JSON.stringify({ payload: basePayload, type: "event" }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});

  const ipEvent = fetch('http://umami-umami-1:3000/api/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent, 'x-forwarded-for': ip },
    body: JSON.stringify({
      payload: { ...basePayload, name: "Network Log", data: { IP: ip } },
      type: "event"
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});

  event.waitUntil(Promise.all([pageView, ipEvent]));

  return NextResponse.next();
}

/* Assets are excluded, not just pages. MapLibre 6 loads its worker from
   /vendor/maplibre/<version>/ at runtime, and the basemap style from
   /dark-matter-style.json — neither is under _next/static, so both used to
   match here and pay two umami round trips before the map could start. That is
   the same starvation that 2f375dd fixed for the CCTV routes, moved onto the
   map's critical path. Analytics wants page views; asset fetches are not one. */
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|vendor|favicon.ico|sitemap.xml|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|mjs|js|css|json|pbf|mvt|woff|woff2|ico|txt)$).*)',
  ],
}

import { NextRequest, NextResponse } from 'next/server';
import { stealthFetch } from '@/lib/stealthFetch';

/**
 * OSIRIS — TomTom traffic-flow vector-tile proxy.
 *
 *   GET /api/traffic-flow/{z}/{x}/{y}[.pbf] → uncompressed MVT (layer "Traffic flow")
 *
 * The TOMTOM_API_KEY is injected server-side; the browser only ever sees
 * same-origin tile URLs. Ported from God's Eye View's tomtomProxy: dual
 * upstream (legacy `traffic/map/4/tile/flow/relative` first, Orbis
 * `maps/orbis/traffic` on a key-level 403), 120 s tile cache, and a daily
 * budget governor — the free tier is 200,000 flow-tile requests *per month*,
 * so a hard daily cap keeps the month inside the allowance.
 */

const MIN_Z = 8;
const MAX_Z = 16;
const TILE_TTL = 120_000;
const MEM_MAX = 512;
const DAILY_BUDGET = Number(process.env.TOMTOM_DAILY_TILE_BUDGET ?? 6000);

const ENDPOINTS = {
  legacy: (z: number, x: number, y: number, key: string) =>
    `https://api.tomtom.com/traffic/map/4/tile/flow/relative/${z}/${x}/${y}.pbf?key=${key}&tileSize=256`,
  orbis: (z: number, x: number, y: number, key: string) =>
    `https://api.tomtom.com/maps/orbis/traffic/flow/vector/tile/${z}/${x}/${y}?apiVersion=2&key=${key}`,
} as const;

type EndpointName = keyof typeof ENDPOINTS;

const mem = new Map<string, { body: ArrayBuffer; ts: number }>();
const inFlight = new Map<string, Promise<ArrayBuffer | null>>();
let activeEndpoint: EndpointName = 'legacy';
let budgetDate = '';
let budgetUsed = 0;

function budgetSpent() {
  const today = new Date().toISOString().slice(0, 10);
  if (budgetDate !== today) { budgetDate = today; budgetUsed = 0; }
  return ++budgetUsed;
}

function parseTile(segments: string[] | undefined) {
  if (!segments || segments.length !== 3) return null;
  const [zs, xs, ys] = segments;
  const y = Number(ys.replace(/\.pbf$/i, ''));
  const z = Number(zs), x = Number(xs);
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < MIN_Z || z > MAX_Z) return null;
  const n = 2 ** z;
  if (x < 0 || x >= n || y < 0 || y >= n) return null;
  return { z, x, y };
}

async function fetchTile(z: number, x: number, y: number, key: string): Promise<ArrayBuffer | null> {
  const res = await stealthFetch(ENDPOINTS[activeEndpoint](z, x, y, key), { signal: AbortSignal.timeout(15000) });
  if (res.status === 403 && activeEndpoint === 'legacy') {
    // Key may be assigned to the Orbis product — switch for the whole process.
    await res.body?.cancel();
    activeEndpoint = 'orbis';
    return fetchTile(z, x, y, key);
  }
  if (!res.ok) { await res.body?.cancel(); return null; }
  return res.arrayBuffer();
}

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ tile: string[] }> }) {
  const { tile } = await ctx.params;
  const coord = parseTile(tile);
  if (!coord) return NextResponse.json({ error: 'bad_tile' }, { status: 400 });

  const key = process.env.TOMTOM_API_KEY;
  if (!key) return NextResponse.json({ error: 'no_key' }, { status: 503 });

  const id = `${coord.z}/${coord.x}/${coord.y}`;
  const hit = mem.get(id);
  if (hit && Date.now() - hit.ts < TILE_TTL) {
    return new NextResponse(hit.body, { headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'public, max-age=60' } });
  }

  if (budgetUsed >= DAILY_BUDGET && budgetDate === new Date().toISOString().slice(0, 10)) {
    if (hit) {
      return new NextResponse(hit.body, { headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'public, max-age=60', 'X-Stale': '1' } });
    }
    return NextResponse.json({ error: 'budget' }, { status: 429 });
  }

  let pending = inFlight.get(id);
  if (!pending) {
    budgetSpent();
    pending = fetchTile(coord.z, coord.x, coord.y, key).finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
  }
  const body = await pending;
  if (!body) {
    if (hit) {
      return new NextResponse(hit.body, { headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'public, max-age=60', 'X-Stale': '1' } });
    }
    return NextResponse.json({ error: 'upstream_unavailable' }, { status: 502 });
  }

  mem.set(id, { body, ts: Date.now() });
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value!);

  return new NextResponse(body, { headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'public, max-age=60' } });
}

import { NextRequest, NextResponse } from 'next/server';

/**
 * OSIRIS — Mapillary coverage vector-tile proxy.
 *
 *   GET /api/mapillary/{z}/{x}/{y}[.pbf] → MVT (layers: overview / sequence / image)
 *
 * The MAPILLARY_ACCESS_TOKEN stays server-side; the browser only sees
 * same-origin tile URLs. Coverage tiles barely change between refreshes, so
 * the memory cache is longer than traffic-flow's. A daily budget caps
 * upstream calls the same way the TomTom proxy does.
 */

const MIN_Z = 0;
const MAX_Z = 16;
const TILE_TTL = 15 * 60_000;
const MEM_MAX = 384;
const DAILY_BUDGET = Number(process.env.MAPILLARY_DAILY_TILE_BUDGET ?? 8000);
const UPSTREAM = 'https://tiles.mapillary.com/maps/vtp/mly1_public/2';

const mem = new Map<string, { body: ArrayBuffer; ts: number }>();
const inFlight = new Map<string, Promise<ArrayBuffer | null>>();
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
  const res = await fetch(`${UPSTREAM}/${z}/${x}/${y}?access_token=${encodeURIComponent(key)}`, {
    signal: AbortSignal.timeout(20000), // dense city tiles reach ~10 MB
  });
  if (!res.ok) { await res.body?.cancel(); return null; }
  return res.arrayBuffer();
}

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ tile: string[] }> }) {
  const { tile } = await ctx.params;
  const coord = parseTile(tile);
  if (!coord) return NextResponse.json({ error: 'bad_tile' }, { status: 400 });

  const key = process.env.MAPILLARY_ACCESS_TOKEN;
  if (!key) return NextResponse.json({ error: 'no_key' }, { status: 503 });

  const id = `${coord.z}/${coord.x}/${coord.y}`;
  const hit = mem.get(id);
  const headers = { 'Content-Type': 'application/vnd.mapbox-vector-tile', 'Cache-Control': 'public, max-age=300' } as Record<string, string>;
  if (hit && Date.now() - hit.ts < TILE_TTL) return new NextResponse(hit.body, { headers });

  if (budgetUsed >= DAILY_BUDGET && budgetDate === new Date().toISOString().slice(0, 10)) {
    if (hit) return new NextResponse(hit.body, { headers: { ...headers, 'X-Stale': '1' } });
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
    if (hit) return new NextResponse(hit.body, { headers: { ...headers, 'X-Stale': '1' } });
    return NextResponse.json({ error: 'upstream_unavailable' }, { status: 502 });
  }

  mem.set(id, { body, ts: Date.now() });
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value!);
  return new NextResponse(body, { headers });
}

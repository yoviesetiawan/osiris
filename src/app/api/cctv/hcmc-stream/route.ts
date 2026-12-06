import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * Server-side relay for the HCMC DoT camera frames.
 *
 * Primary upstream is the operator's current Express snapshot API —
 * camera.thongtingiaothong.vn/api/snapshot/{CamId} (512×288 JPEG, no auth,
 * frames refresh every ~18 s) — the successor service advertised in the
 * index's SnapshotUrl field. Fallbacks: the official TTGT app's own backend
 * api.notis.vn/v4/cameras/{id}/snapshot, then the legacy ImageHandler.ashx
 * (its sibling :8007/Render/CameraHandler.ashx now returns 403).
 * src=gialai switches to Gia Lai province's TTGT API,
 * ttgt.gialai.gov.vn/api/cameras/{id}/snapshot (1280×720).
 *
 * Why this exists: the upstream throttles concurrent connections — a map
 * viewport firing ~30 tile requests at once sees most of them time out and
 * land on "upstream offline" badges. Serialised through here with a small
 * concurrency cap, per-id inflight dedup and a short frame cache, the same
 * viewport costs a handful of upstream hits instead of a stampede.
 *
 * Failures and the upstream's own "IMAGE NOT AVAILABLE" placeholder cache
 * shorter, so a recovered camera reappears quickly.
 */

const SNAPSHOT_API = 'https://camera.thongtingiaothong.vn/api/snapshot';
const NOTIS_API = 'https://api.notis.vn/v4/cameras';
const LEGACY_UPSTREAM = 'https://giaothong.hochiminhcity.gov.vn/render/ImageHandler.ashx';
const GIALAI_API = 'https://ttgt.gialai.gov.vn/api/cameras';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Per-source upstream chains, tried in order. */
const UPSTREAMS: Record<string, ((id: string) => string)[]> = {
  hcmc: [
    id => `${SNAPSHOT_API}/${id}?_=${Date.now()}`,
    id => `${NOTIS_API}/${id}/snapshot?_=${Date.now()}`,
    id => `${LEGACY_UPSTREAM}?Id=${id}&bg=black&h=200&w=300`,
  ],
  gialai: [
    id => `${GIALAI_API}/${id}/snapshot?_=${Date.now()}`,
  ],
};

const FRAME_TTL_MS = 10_000;
const STALE_TTL_MS = 30_000; // errors + upstream placeholders
const MAX_PARALLEL = 4;
const MAX_ENTRIES = 800;
const CAM_ID = /^[0-9a-f]{24}$/;

interface Frame {
  body: ArrayBuffer | null;
  contentType: string;
  status: number;
  expiresAt: number;
}

const cache = new Map<string, Frame>();
const inflight = new Map<string, Promise<Frame>>();

let running = 0;
const queue: Array<() => void> = [];

function acquire(): Promise<void> {
  if (running < MAX_PARALLEL) {
    running++;
    return Promise.resolve();
  }
  return new Promise(resolve => queue.push(() => { running++; resolve(); }));
}

function release() {
  running--;
  queue.shift()?.();
}

async function fetchFrame(id: string, src: string): Promise<Frame> {
  await acquire();
  try {
    let res: Response | null = null;
    const chain = UPSTREAMS[src] ?? UPSTREAMS.hcmc;
    for (const build of chain) {
      if (res?.ok) break;
      res = await fetch(build(id), {
        headers: { 'User-Agent': UA, Referer: 'https://giaothong.hochiminhcity.gov.vn/' },
        signal: AbortSignal.timeout(20000),
      }).catch(() => null);
    }
    if (!res?.ok) {
      return { body: null, contentType: '', status: res?.status ?? 502, expiresAt: Date.now() + STALE_TTL_MS };
    }
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const body = await res.arrayBuffer();
    // The upstream's dead-camera marker is a ~2.6 KB PNG — cache it shorter.
    const placeholder = body.byteLength < 4000;
    return {
      body,
      contentType,
      status: 200,
      expiresAt: Date.now() + (placeholder ? STALE_TTL_MS : FRAME_TTL_MS),
    };
  } finally {
    release();
  }
}

function getFrame(id: string, src: string): Promise<Frame> {
  const key = `${src}:${id}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit);
  let p = inflight.get(key);
  if (!p) {
    p = fetchFrame(id, src)
      .then(frame => {
        if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
        cache.set(key, frame);
        inflight.delete(key);
        return frame;
      })
      .catch(() => {
        inflight.delete(key);
        return { body: null, contentType: '', status: 502, expiresAt: Date.now() + STALE_TTL_MS };
      });
    inflight.set(key, p);
  }
  return p;
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') || '';
  if (!CAM_ID.test(id)) {
    return NextResponse.json({ error: 'invalid camera id' }, { status: 400 });
  }
  const src = req.nextUrl.searchParams.get('src') || 'hcmc';

  const frame = await getFrame(id, src);
  if (!frame.body) {
    return NextResponse.json({ error: 'upstream', status: frame.status }, { status: 502 });
  }
  return new NextResponse(frame.body, {
    headers: {
      'Content-Type': frame.contentType,
      'Cache-Control': 'public, max-age=10',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

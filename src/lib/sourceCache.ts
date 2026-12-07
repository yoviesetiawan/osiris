/**
 * OSIRIS — upstream source cache.
 *
 * Camera *indexes* (where the cameras are) change on the order of weeks, while
 * the frames themselves are pulled live by the client straight from the source.
 * Re-downloading a 500 KB index on every request is pure waste — and some of
 * these upstreams are slow enough to dominate the response (MDOT ~7s, NZTA ~8s),
 * so an uncached `region=all` took ~15s every single time.
 *
 * Three behaviours matter here:
 *   • TTL        — serve from memory until the index is plausibly stale.
 *   • dedup      — concurrent misses share one upstream request instead of
 *                  stampeding it (a `region=all` fan-out hits every source at once).
 *   • stale-on-error — if the upstream fails, keep serving the last good index
 *                  rather than dropping the layer to zero cameras.
 */

interface Entry<T> {
  data: T[];
  expiresAt: number;
  inflight: Promise<T[]> | null;
  /** Consecutive fetch failures — drives exponential retry backoff. */
  failures: number;
}

const store = new Map<string, Entry<unknown>>();

export const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Cap on distinct keys. Camera sources are a fixed handful, but callers with
 * per-coordinate keys (place lookups) would otherwise grow this map without
 * bound. Map preserves insertion order, so the oldest keys evict first.
 */
const MAX_ENTRIES = 500;

function evictIfNeeded(): void {
  if (store.size <= MAX_ENTRIES) return;
  for (const key of store.keys()) {
    if (store.size <= MAX_ENTRIES) break;
    const entry = store.get(key);
    if (entry?.inflight) continue; // never drop a request in progress
    store.delete(key);
  }
}

/**
 * Wrap a camera fetcher with TTL caching, in-flight dedup and stale fallback.
 * Returns a drop-in replacement with the same signature.
 */
export function cachedSource<T>(
  key: string,
  fetcher: () => Promise<T[]>,
  ttlMs: number = DEFAULT_TTL_MS,
): () => Promise<T[]> {
  return async () => {
    const now = Date.now();
    const entry = store.get(key) as Entry<T> | undefined;

    if (entry && now < entry.expiresAt && entry.data.length > 0) return entry.data;
    // Inside a failure-backoff window with nothing cached: hold off rather
    // than re-hammering an upstream that just failed.
    if (entry && now < entry.expiresAt && entry.failures > 0) return [];
    if (entry?.inflight) return entry.inflight;

    const inflight = (async () => {
      try {
        const data = await fetcher();
        // An empty result is treated as a failed refresh: keep whatever we had.
        if (data.length === 0 && entry?.data.length) {
          store.set(key, { data: entry.data, expiresAt: now + ttlMs, inflight: null, failures: 0 });
          return entry.data;
        }
        store.set(key, { data, expiresAt: now + ttlMs, inflight: null, failures: 0 });
        return data;
      } catch (e) {
        /* A feed that keeps failing (geo-blocked 403s from a datacenter IP,
           dead upstream) should not retry on a flat 60s forever — exponential
           backoff 1m→2m→4m…capped at 30m cuts the futile fan-out to ~1 try
           per half hour while still recovering once the block lifts. */
        const failures = (entry?.failures ?? 0) + 1;
        const retryMs = Math.min(60_000 * 2 ** (failures - 1), 30 * 60_000);
        if (entry?.data.length) {
          console.warn(`[OSIRIS] ${key} refresh failed — serving ${entry.data.length} cached cameras`);
          store.set(key, { data: entry.data, expiresAt: now + retryMs, inflight: null, failures });
          return entry.data;
        }
        console.warn(`[OSIRIS] ${key} fetch failed with no cache to fall back on (retry in ${Math.round(retryMs / 60000)}m):`, e);
        store.set(key, { data: [], expiresAt: now + retryMs, inflight: null, failures });
        return [];
      }
    })();

    store.set(key, {
      data: entry?.data ?? [],
      expiresAt: entry?.expiresAt ?? 0,
      inflight,
      failures: entry?.failures ?? 0,
    } as Entry<unknown>);
    evictIfNeeded();

    return inflight;
  };
}

/**
 * Read a source without triggering a fetch.
 *
 * The catalogue route uses this to answer from what it already has and to
 * queue only the regions it is actually missing — otherwise every request
 * enqueues all 48 regions into the pool, and a warm catalogue still pays for a
 * queue it does not need.
 */
export function peekSource<T>(key: string, allowStale = false): T[] | undefined {
  const entry = store.get(key) as Entry<T> | undefined;
  if (!entry || entry.data.length === 0) return undefined;
  if (allowStale || Date.now() < entry.expiresAt) return entry.data;
  return undefined;
}

/** Is what peekSource would return past its TTL? */
export function isStale(key: string): boolean {
  const entry = store.get(key);
  return !entry || Date.now() >= entry.expiresAt;
}

/**
 * Install data the process did not fetch — a catalogue restored from disk.
 * Serving that at boot is the difference between a map that is populated on the
 * first request and one that waits on forty-eight upstreams to answer.
 */
export function seedSource<T>(key: string, data: T[], ttlMs: number = DEFAULT_TTL_MS): void {
  if (!data.length) return;
  const entry = store.get(key);
  if (entry?.inflight) return; // a live fetch already supersedes the snapshot
  store.set(key, { data, expiresAt: Date.now() + ttlMs, inflight: null, failures: 0 } as Entry<unknown>);
  evictIfNeeded();
}

/**
 * Drop one cached source so the next caller pays for a live fetch.
 * Deploy-time invalidation uses this when a region's camera list changed
 * upstream and the 30-minute TTL should not hide the update.
 */
export function dropSource(key: string): boolean {
  return store.delete(key);
}

/** Test seam — drops all cached indexes. */
export function clearSourceCache(): void {
  store.clear();
}

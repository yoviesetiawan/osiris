import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cachedSource, clearSourceCache, dropSource } from './sourceCache';

type Cam = { id: string };
const cam = (id: string): Cam => ({ id });

beforeEach(() => clearSourceCache());
afterEach(() => vi.useRealTimers());

describe('cachedSource', () => {
  it('fetches once and serves the cached list afterwards', async () => {
    let calls = 0;
    const load = cachedSource<Cam>('t1', async () => { calls++; return [cam('a')]; });

    expect(await load()).toEqual([cam('a')]);
    expect(await load()).toEqual([cam('a')]);
    expect(calls).toBe(1);
  });

  it('refetches once the TTL has elapsed', async () => {
    let calls = 0;
    const load = cachedSource<Cam>('t2', async () => { calls++; return [cam(`v${calls}`)]; }, 10);

    await load();
    await new Promise((r) => setTimeout(r, 25));
    expect(await load()).toEqual([cam('v2')]);
    expect(calls).toBe(2);
  });

  // region=all fans out to every source at once — a cold cache must not
  // multiply into N concurrent upstream requests.
  it('collapses concurrent misses into a single upstream call', async () => {
    let calls = 0;
    const load = cachedSource<Cam>('t3', async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return [cam('a')];
    });

    const all = await Promise.all([load(), load(), load(), load()]);
    expect(calls).toBe(1);
    for (const r of all) expect(r).toEqual([cam('a')]);
  });

  it('keeps serving the last good list when a refresh throws', async () => {
    let mode: 'ok' | 'fail' = 'ok';
    const load = cachedSource<Cam>('t4', async () => {
      if (mode === 'fail') throw new Error('upstream down');
      return [cam('good')];
    }, 10);

    expect(await load()).toEqual([cam('good')]);
    mode = 'fail';
    await new Promise((r) => setTimeout(r, 25));
    // stale data rather than an empty layer
    expect(await load()).toEqual([cam('good')]);
  });

  it('treats an empty refresh as a failed one and holds the previous list', async () => {
    let mode: 'ok' | 'empty' = 'ok';
    const load = cachedSource<Cam>('t5', async () => (mode === 'ok' ? [cam('good')] : []), 10);

    await load();
    mode = 'empty';
    await new Promise((r) => setTimeout(r, 25));
    expect(await load()).toEqual([cam('good')]);
  });

  it('returns empty when the first fetch fails with nothing cached', async () => {
    const load = cachedSource<Cam>('t6', async () => { throw new Error('down'); });
    expect(await load()).toEqual([]);
  });

  // A feed geo-blocked from the server IP (permanent 403) must not retry on a
  // flat interval forever — each consecutive failure doubles the wait.
  it('backs off exponentially on consecutive failures', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const load = cachedSource<Cam>('t9', async () => { calls++; throw new Error('down'); });

    await load(); // fail 1 → 60s backoff
    await load(); // inside window — no new fetch
    expect(calls).toBe(1);

    vi.advanceTimersByTime(61_000);
    await load(); // fail 2 → 120s backoff
    expect(calls).toBe(2);
    vi.advanceTimersByTime(61_000);
    await load(); // still inside the 120s window — no fetch
    expect(calls).toBe(2);
    vi.advanceTimersByTime(61_000);
    await load(); // 122s elapsed — allowed to fail again
    expect(calls).toBe(3);
  });

  it('recovers a backed-off source once the upstream answers again', async () => {
    vi.useFakeTimers();
    let ok = false;
    let calls = 0;
    const load = cachedSource<Cam>('t10', async () => {
      calls++;
      if (!ok) throw new Error('down');
      return [cam('back')];
    });

    await load(); // fail → 60s backoff
    vi.advanceTimersByTime(61_000);
    ok = true;
    expect(await load()).toEqual([cam('back')]);
    expect(calls).toBe(2);
    // success resets the counter — normal TTL applies again
    expect(await load()).toEqual([cam('back')]);
    expect(calls).toBe(2);
  });

  it('keeps separate keys independent', async () => {
    const a = cachedSource<Cam>('t7a', async () => [cam('a')]);
    const b = cachedSource<Cam>('t7b', async () => [cam('b')]);
    expect(await a()).toEqual([cam('a')]);
    expect(await b()).toEqual([cam('b')]);
  });
  it('dropSource evicts one key so the next call refetches live', async () => {
    let calls = 0;
    const load = cachedSource<Cam>('t8', async () => { calls++; return [cam(`v${calls}`)]; });

    await load();
    expect(dropSource('cctv:t8-miss')).toBe(false);
    expect(await load()).toEqual([cam('v1')]);
    expect(dropSource('t8')).toBe(true);
    expect(await load()).toEqual([cam('v2')]);
    expect(calls).toBe(2);
  });
});

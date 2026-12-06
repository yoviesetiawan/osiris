import { describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_DIR, migrateDatabase } from './db';
import { openDatabase } from './node-driver';
import { seedRegions } from './seed';
import {
  classifyStatus,
  endpointHealth,
  endpointHealthHistory,
  runValidation,
  validateEndpoint,
  type TlsFacts,
} from './health';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  seedRegions(db);
  return db;
}

const fakeDns = async () => ({ ms: 1, addresses: ['1.2.3.4'] });
const fakeTls = async (): Promise<TlsFacts> => ({ issuer: 'Test CA', validTo: '2027-01-01T00:00:00Z', daysRemaining: 300 });
const noSleep = () => Promise.resolve();

function jsonResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

describe('classifyStatus', () => {
  it('maps observed facts onto the nine-value enum', () => {
    expect(classifyStatus({ timedOut: true })).toBe('TIMEOUT');
    expect(classifyStatus({ transportError: true })).toBe('OFFLINE');
    expect(classifyStatus({ httpStatus: 200, responseMs: 200 })).toBe('ONLINE');
    expect(classifyStatus({ httpStatus: 301, responseMs: 200 })).toBe('ONLINE');
    expect(classifyStatus({ httpStatus: 200, responseMs: 9_000 })).toBe('DEGRADED');
    expect(classifyStatus({ httpStatus: 503 })).toBe('DEGRADED');
    expect(classifyStatus({ httpStatus: 401 })).toBe('UNAUTHORIZED');
    expect(classifyStatus({ httpStatus: 403 })).toBe('FORBIDDEN');
    expect(classifyStatus({ httpStatus: 429 })).toBe('RATE_LIMITED');
    expect(classifyStatus({ httpStatus: 404 })).toBe('INVALID_RESPONSE');
    expect(classifyStatus({ httpStatus: 200, contentType: 'application/json', bodySample: '<html>nope' })).toBe('INVALID_RESPONSE');
    expect(classifyStatus({ noResponse: true })).toBe('UNKNOWN');
  });
});

describe('validateEndpoint', () => {
  const base = { dnsLookup: fakeDns, tlsInspect: fakeTls, allowRetry: false };

  it('classifies a healthy JSON endpoint ONLINE with timing and TLS facts', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse('{"ok":true}')) as unknown as typeof fetch;
    const v = await validateEndpoint('https://x.go.id/api', { ...base, fetchImpl });
    expect(v.status).toBe('ONLINE');
    expect(v.httpStatus).toBe(200);
    expect(v.responseMs).toBeGreaterThanOrEqual(0);
    expect(v.dnsMs).toBe(1);
    expect(v.tls?.daysRemaining).toBe(300);
    expect(v.contentType).toContain('application/json');
    expect(v.attempts).toBe(1);
  });

  it('records 401 with the challenge scheme, never as an invitation to bypass', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse('no', { status: 401, headers: { 'www-authenticate': 'Basic realm="cctv"' } }),
    ) as unknown as typeof fetch;
    const v = await validateEndpoint('https://x.go.id/api', { ...base, fetchImpl });
    expect(v.status).toBe('UNAUTHORIZED');
    expect(v.authRequired).toBe(true);
    expect(v.authScheme).toBe('basic');
  });

  it('classifies forbidden, rate-limited, and server-error responses', async () => {
    for (const [status, expected] of [[403, 'FORBIDDEN'], [429, 'RATE_LIMITED'], [500, 'DEGRADED']] as const) {
      const fetchImpl = vi.fn(async () => jsonResponse('x', { status })) as unknown as typeof fetch;
      const v = await validateEndpoint('https://x.go.id/api', { ...base, fetchImpl });
      expect(v.status).toBe(expected);
    }
  });

  it('fails fast OFFLINE when DNS does not resolve — no HTTP attempt at all', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const v = await validateEndpoint('https://dead.go.id/api', {
      ...base,
      fetchImpl,
      dnsLookup: async () => ({ ms: 2, addresses: [] }),
    });
    expect(v.status).toBe('OFFLINE');
    expect(v.error).toContain('dns');
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
  });

  it('classifies a timeout abort as TIMEOUT', async () => {
    const err = new Error('The operation timed out');
    err.name = 'TimeoutError';
    const fetchImpl = vi.fn(async () => {
      throw err;
    }) as unknown as typeof fetch;
    const v = await validateEndpoint('https://x.go.id/api', { ...base, fetchImpl, timeoutMs: 10 });
    expect(v.status).toBe('TIMEOUT');
    expect(v.attempts).toBe(1);
  });

  it('retries once on a network failure but never after an HTTP answer', async () => {
    const failTwice = vi.fn(async () => {
      throw new Error('ECONNRESET');
    }) as unknown as typeof fetch;
    const v1 = await validateEndpoint('https://x.go.id/api', {
      ...base,
      fetchImpl: failTwice,
      allowRetry: true,
    });
    expect(v1.attempts).toBe(2);
    expect(v1.status).toBe('OFFLINE');

    const http500 = vi.fn(async () => jsonResponse('err', { status: 500 })) as unknown as typeof fetch;
    const v2 = await validateEndpoint('https://x.go.id/api', {
      ...base,
      fetchImpl: http500,
      allowRetry: true,
    });
    expect(v2.attempts).toBe(1);
    expect(v2.status).toBe('DEGRADED');
  });
});

describe('runValidation', () => {
  function seedTwoHosts(db: ReturnType<typeof freshDb>) {
    for (const [id, url] of [
      ['v-one', 'https://one.go.id/a'],
      ['v-two', 'https://one.go.id/b'],
      ['v-three', 'https://two.go.id/c'],
    ] as const) {
      db.prepare(
        `INSERT INTO cctv_sources (id, name, access_class_id, confidence, discovered_at) VALUES (?, 't', 'PUBLIC_VERIFIED', 'low', '2026-12-06')`,
      ).run(id);
      db.prepare('INSERT INTO api_endpoints (source_id, url, kind) VALUES (?, ?, \'index\')').run(id, url);
    }
  }

  it('persists history rows and current status for every testable endpoint', async () => {
    const db = freshDb();
    seedTwoHosts(db);
    const fetchImpl = vi.fn(async () => jsonResponse('{"ok":true}')) as unknown as typeof fetch;
    const summary = await runValidation(db, {
      fetchImpl,
      dnsLookup: fakeDns,
      tlsInspect: fakeTls,
      sleep: noSleep,
      allowRetry: false,
    });
    expect(summary.tested).toBe(3);
    expect(summary.byStatus.ONLINE).toBe(3);
    const health = endpointHealth(db);
    const mine = health.filter(h => h.sourceId.startsWith('v-'));
    expect(mine).toHaveLength(3);
    expect(mine.every(h => h.status === 'ONLINE')).toBe(true);
    expect(mine.every(h => h.checksTotal === 1 && h.checksOnline === 1 && h.uptimeRatio === 1)).toBe(true);
    const history = endpointHealthHistory(db, mine[0].endpointId);
    expect(history).toHaveLength(1);
    expect((history[0] as { status: string }).status).toBe('ONLINE');
    db.close();
  });

  it('backs off a host for the rest of the run after a 429', async () => {
    const db = freshDb();
    seedTwoHosts(db);
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/a')) return jsonResponse('slow down', { status: 429, headers: { 'retry-after': '60' } });
      return jsonResponse('{"ok":true}');
    }) as unknown as typeof fetch;
    const summary = await runValidation(db, {
      fetchImpl,
      dnsLookup: fakeDns,
      tlsInspect: fakeTls,
      sleep: noSleep,
      allowRetry: false,
      hostConcurrency: 1,
    });
    const second = summary.results.find(r => r.url.endsWith('/b'));
    expect(second?.status).toBe('RATE_LIMITED');
    expect(second?.attempts).toBe(0);
    // the other host is unaffected
    const third = summary.results.find(r => r.url.endsWith('/c'));
    expect(third?.status).toBe('ONLINE');
    // only two real network calls: /a (429) and /c — /b never contacted
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
    db.close();
  });

  it('never contacts RESTRICTED or EXPOSED_UNVERIFIED endpoints', async () => {
    const db = freshDb();
    db.prepare(
      `INSERT INTO cctv_sources (id, name, access_class_id, confidence, discovered_at) VALUES ('v-restricted', 't', 'RESTRICTED', 'low', '2026-12-06')`,
    ).run();
    db.prepare(`INSERT INTO api_endpoints (source_id, url, kind) VALUES ('v-restricted', 'https://internal.example/a', 'index')`).run();
    const fetchImpl = vi.fn(async () => jsonResponse('{}')) as unknown as typeof fetch;
    const summary = await runValidation(db, {
      fetchImpl,
      dnsLookup: fakeDns,
      tlsInspect: fakeTls,
      sleep: noSleep,
    });
    expect(summary.skippedPolicy).toBeGreaterThanOrEqual(1);
    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.some(c => String(c[0]).includes('internal.example'))).toBe(false);
    db.close();
  });

  it('accumulates uptime history across repeated runs', async () => {
    const db = freshDb();
    seedTwoHosts(db);
    let fail = false;
    const fetchImpl = vi.fn(async () =>
      fail ? jsonResponse('err', { status: 500 }) : jsonResponse('{"ok":true}'),
    ) as unknown as typeof fetch;
    const opts = { fetchImpl, dnsLookup: fakeDns, tlsInspect: fakeTls, sleep: noSleep, allowRetry: false };
    await runValidation(db, opts);
    fail = true;
    await runValidation(db, opts);
    const health = endpointHealth(db).filter(h => h.sourceId.startsWith('v-'));
    expect(health.every(h => h.checksTotal === 2)).toBe(true);
    expect(health.every(h => h.checksOnline === 1)).toBe(true);
    expect(health.every(h => h.uptimeRatio === 0.5)).toBe(true);
    expect(health.every(h => h.status === 'DEGRADED')).toBe(true);
    db.close();
  });
});

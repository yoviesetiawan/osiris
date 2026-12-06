/**
 * Phase 5 — API validation & connectivity testing.
 *
 * Validates every policy-testable endpoint: DNS resolution, TLS certificate,
 * HTTP status, response time, content type, response structure, auth
 * requirement, rate-limit signals, availability. Results are classified into
 * the directive's nine-value status enum and appended to
 * endpoint_health_checks — history is never overwritten.
 *
 * Safety rules: only PUBLIC_VERIFIED / AUTHORIZED_VERIFIED / UNKNOWN sources
 * over https; at most one retry per endpoint and only after a network-level
 * failure (never after an HTTP answer, never after 429); endpoints on the
 * same host are tested serially with a gap so a validation run never
 * hammers one server; a 429 marks the host as backed-off for the rest of
 * the run. A 401/403 is recorded as evidence of an authentication
 * requirement — never as an invitation to bypass it.
 */
import { performance } from 'node:perf_hooks';
import type { PlatformDatabase } from './db';
import { authFromWwwAuthenticate, inferResponseSchema } from './endpoints';

export type HealthStatus =
  | 'ONLINE'
  | 'OFFLINE'
  | 'DEGRADED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'UNKNOWN';

/** Classes whose endpoints may be validated over the network (directive §D). */
const TESTABLE: ReadonlySet<string> = new Set([
  'PUBLIC_VERIFIED',
  'AUTHORIZED_VERIFIED',
  'UNKNOWN',
]);

const VALIDATOR_UA = 'TALOS-ConnectivityValidator/1.0 (+https://osirisai.live)';
const SAMPLE_LIMIT = 64 * 1024;
/** Responses slower than this are degraded rather than healthy. */
const DEGRADED_MS = 5_000;
/** Gap between consecutive requests to the same host. */
const SAME_HOST_GAP_MS = 750;
/** Backoff before the single permitted retry. */
const RETRY_BACKOFF_MS = 1_500;
/** Hosts validated in parallel. Endpoints within a host stay serial. */
const HOST_CONCURRENCY = 4;

export interface TlsFacts {
  issuer?: string;
  validTo?: string;
  daysRemaining?: number;
  error?: string;
}

export interface EndpointValidation {
  url: string;
  status: HealthStatus;
  httpStatus?: number;
  responseMs?: number;
  dnsMs?: number;
  tls?: TlsFacts;
  contentType?: string;
  authRequired?: boolean;
  authScheme?: string;
  rateLimit?: string;
  responseFormat?: string;
  error?: string;
  attempts: number;
}

// ---------------------------------------------------------------------------
// Status classification
// ---------------------------------------------------------------------------

/**
 * Pure mapping from observed facts to the nine-value enum. Deterministic:
 * timeout abort → TIMEOUT; transport failure → OFFLINE; 401 → UNAUTHORIZED;
 * 403 → FORBIDDEN; 429 → RATE_LIMITED; 5xx or slow success → DEGRADED;
 * 2xx/3xx with a body inconsistent with its declared JSON type →
 * INVALID_RESPONSE; other 4xx → INVALID_RESPONSE; otherwise ONLINE.
 */
export function classifyStatus(facts: {
  timedOut?: boolean;
  transportError?: boolean;
  httpStatus?: number;
  responseMs?: number;
  contentType?: string;
  bodySample?: string;
  noResponse?: boolean;
}): HealthStatus {
  if (facts.noResponse) return 'UNKNOWN';
  if (facts.timedOut) return 'TIMEOUT';
  if (facts.transportError) return 'OFFLINE';
  const status = facts.httpStatus;
  if (status === undefined) return 'UNKNOWN';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'DEGRADED';
  if (status >= 400) return 'INVALID_RESPONSE';
  // 2xx/3xx — check the body agrees with its declared type.
  const ct = (facts.contentType ?? '').toLowerCase();
  const sample = (facts.bodySample ?? '').trim();
  if (ct.includes('json') && sample && !sample.startsWith('{') && !sample.startsWith('[')) {
    return 'INVALID_RESPONSE';
  }
  if ((facts.responseMs ?? 0) > DEGRADED_MS) return 'DEGRADED';
  return 'ONLINE';
}

// ---------------------------------------------------------------------------
// DNS + TLS inspection (injectable for tests)
// ---------------------------------------------------------------------------

export type DnsLookup = (hostname: string) => Promise<{ ms: number; addresses: string[] }>;
export type TlsInspect = (hostname: string, port: number) => Promise<TlsFacts>;

export async function defaultDnsLookup(hostname: string): Promise<{ ms: number; addresses: string[] }> {
  const { resolve4, resolve6 } = await import('node:dns/promises');
  const start = performance.now();
  const addresses: string[] = [];
  try {
    addresses.push(...(await resolve4(hostname)));
  } catch {
    // No A record — maybe AAAA-only.
  }
  if (!addresses.length) {
    try {
      addresses.push(...(await resolve6(hostname)));
    } catch {
      // No AAAA either — surfaces as a resolution failure to the caller.
    }
  }
  return { ms: Math.round(performance.now() - start), addresses };
}

export function defaultTlsInspect(hostname: string, port: number): Promise<TlsFacts> {
  return new Promise(resolve => {
    // Lazy require keeps this module loadable in runtimes without node:tls.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tls = require('node:tls') as typeof import('node:tls');
    const done = (facts: TlsFacts) => {
      try {
        socket.destroy();
      } catch {
        // already closed
      }
      resolve(facts);
    };
    const socket = tls.connect(
      { host: hostname, port, servername: hostname, rejectUnauthorized: false, timeout: 8_000 },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          if (!cert || !cert.valid_to) return done({ error: 'no-certificate-presented' });
          const validTo = new Date(cert.valid_to).toISOString();
          const daysRemaining = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000);
          const issuer = [cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(' / ') || undefined;
          done({ issuer, validTo, daysRemaining });
        } catch (err) {
          done({ error: err instanceof Error ? err.message : String(err) });
        }
      },
    );
    socket.on('timeout', () => done({ error: 'tls-timeout' }));
    socket.on('error', err => done({ error: err.message }));
  });
}

// ---------------------------------------------------------------------------
// Single-endpoint validation
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookup;
  tlsInspect?: TlsInspect;
  /** Cached per-host TLS facts within a run — avoids duplicate handshakes. */
  tlsCache?: Map<string, TlsFacts>;
  /** Set false to skip the retry-once policy (tests). Default true. */
  allowRetry?: boolean;
}

function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /timeout|aborted|AbortError/i.test(msg) || (err instanceof Error && err.name === 'TimeoutError');
}

async function readSample(res: Response, limit = SAMPLE_LIMIT): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total >= limit) break;
    }
  } catch {
    // partial sample still usable
  } finally {
    try {
      await reader.cancel();
    } catch {
      // closed
    }
  }
  const merged = new Uint8Array(Math.min(total, limit));
  let offset = 0;
  for (const c of chunks) {
    if (offset >= merged.byteLength) break;
    merged.set(c.subarray(0, merged.byteLength - offset), offset);
    offset += Math.min(c.byteLength, merged.byteLength - offset);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}


/** Hard ceiling for probe promises — a firewalled host that DROPs packets can
 * leave socket-level timeouts un-fired in some runtimes, so DNS/TLS probes
 * race an explicit deadline instead of trusting socket options. */
function probeWithTimeout<T>(probe: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([probe, new Promise<T>(resolve => setTimeout(() => resolve(fallback), ms))]);
}

/**
 * Validate one endpoint. Makes at most two requests total: one initial GET
 * and — only when the failure was network-level — one retry after a backoff.
 * DNS and TLS facts are gathered independently of the HTTP attempt so a
 * TLS failure never masks as a generic connectivity failure.
 */
export async function validateEndpoint(url: string, options: ValidateOptions = {}): Promise<EndpointValidation> {
  const result: EndpointValidation = { url, status: 'UNKNOWN', attempts: 0 };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ...result, status: 'INVALID_RESPONSE', error: 'unparseable-url', attempts: 0 };
  }

  const dnsLookup = options.dnsLookup ?? defaultDnsLookup;
  const tlsInspect = options.tlsInspect ?? defaultTlsInspect;
  const tlsCache = options.tlsCache ?? new Map<string, TlsFacts>();

  // DNS resolution — measured, independent of the HTTP request.
  try {
    const dns = await probeWithTimeout(dnsLookup(parsed.hostname), 6_000, { ms: 6_000, addresses: [] });
    result.dnsMs = dns.ms;
    if (!dns.addresses.length) {
      return { ...result, status: 'OFFLINE', error: 'dns-resolution-failed', attempts: 0 };
    }
  } catch (err) {
    return { ...result, status: 'OFFLINE', error: `dns: ${err instanceof Error ? err.message : String(err)}`, attempts: 0 };
  }

  // TLS certificate facts — cached per host:port within a run.
  if (parsed.protocol === 'https:') {
    const key = `${parsed.hostname}:${parsed.port || 443}`;
    if (!tlsCache.has(key)) {
      tlsCache.set(
        key,
        await probeWithTimeout(tlsInspect(parsed.hostname, Number(parsed.port) || 443), 9_000, {
          error: 'tls-inspect-timeout',
        }),
      );
    }
    result.tls = tlsCache.get(key);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const allowRetry = options.allowRetry ?? true;

  let bodySample = '';
  let lastError: unknown;
  for (let attempt = 1; attempt <= (allowRetry ? 2 : 1); attempt++) {
    result.attempts = attempt;
    const start = performance.now();
    try {
      const res = await doFetch(url, {
        method: 'GET',
        headers: { 'User-Agent': VALIDATOR_UA, Accept: 'application/json, text/html, */*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      result.responseMs = Math.round(performance.now() - start);
      result.httpStatus = res.status;
      result.contentType = res.headers.get('content-type') ?? undefined;
      const wwwAuth = res.headers.get('www-authenticate');
      result.authRequired = res.status === 401 || res.status === 403 || Boolean(wwwAuth);
      result.authScheme = authFromWwwAuthenticate(wwwAuth) ?? undefined;
      const rateHeaders = ['ratelimit-remaining', 'x-ratelimit-remaining', 'retry-after']
        .map(h => {
          const v = res.headers.get(h);
          return v ? `${h}=${v}` : null;
        })
        .filter((v): v is string => v !== null);
      if (rateHeaders.length) result.rateLimit = rateHeaders.join('; ');
      // The abort signal does not reliably cancel body consumption in every
      // runtime — a server that answers headers then hangs must not stall
      // the sweep, so sampling races the same clock as the request itself.
      bodySample = await probeWithTimeout(readSample(res), Math.min(timeoutMs, 8_000), '');
      result.responseFormat = inferResponseSchema(bodySample, result.contentType).responseFormat;
      lastError = undefined;
      break; // An HTTP answer — any status — ends the retry policy.
    } catch (err) {
      lastError = err;
      result.responseMs = Math.round(performance.now() - start);
      if (attempt < 2 && allowRetry) {
        // Only network-level failures earn the single retry, after a backoff.
        await new Promise(r => setTimeout(r, RETRY_BACKOFF_MS));
      }
    }
  }

  if (lastError) {
    result.error = lastError instanceof Error ? lastError.message : String(lastError);
    result.status = classifyStatus({
      timedOut: isTimeoutError(lastError),
      transportError: !isTimeoutError(lastError),
    });
    return result;
  }

  result.status = classifyStatus({
    httpStatus: result.httpStatus,
    responseMs: result.responseMs,
    contentType: result.contentType,
    bodySample,
  });
  return result;
}

// ---------------------------------------------------------------------------
// Safe scheduler + persistence
// ---------------------------------------------------------------------------

export interface ValidationRunOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookup;
  tlsInspect?: TlsInspect;
  hostConcurrency?: number;
  sameHostGapMs?: number;
  /** Test hooks — disable waiting entirely. */
  allowRetry?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export interface ValidationRunSummary {
  tested: number;
  skippedPolicy: number;
  byStatus: Record<string, number>;
  retries: number;
  results: (EndpointValidation & { endpointId: number; sourceId: string })[];
}

const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/**
 * Validate every testable endpoint in the inventory. Scheduling is
 * host-aware: distinct hosts run in parallel up to a small cap, endpoints
 * sharing a host are validated serially with a gap, and any host that
 * answers 429 is backed off for the remainder of the run — a validation
 * run must never itself become a load problem.
 */
export async function runValidation(
  db: PlatformDatabase,
  options: ValidationRunOptions = {},
): Promise<ValidationRunSummary> {
  interface Row {
    id: number;
    source_id: string;
    access_class: string;
    url: string;
  }
  const rows = db.prepare(`
    SELECT e.id, e.source_id, s.access_class_id AS access_class, e.url
    FROM api_endpoints e JOIN cctv_sources s ON s.id = e.source_id
    ORDER BY e.id
  `).all() as Row[];

  const sleep = options.sleep ?? defaultSleep;
  const gap = options.sameHostGapMs ?? SAME_HOST_GAP_MS;
  const tlsCache = new Map<string, TlsFacts>();
  const insertCheck = db.prepare(`
    INSERT INTO endpoint_health_checks
      (endpoint_id, status, http_status, response_ms, dns_ms, tls_issuer, tls_valid_to,
       tls_days_remaining, content_type, auth_required, rate_limit, error, attempt_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateEndpoint = db.prepare(`
    UPDATE api_endpoints SET health_status = ?, health_response_ms = ?,
      last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?
  `);

  const testable = rows.filter(r => TESTABLE.has(r.access_class) && r.url.startsWith('https://'));
  const skippedPolicy = rows.length - testable.length;

  // Group by host.
  const byHost = new Map<string, Row[]>();
  for (const row of testable) {
    let host = 'unknown';
    try {
      host = new URL(row.url).host;
    } catch {
      // unparseable — validator will classify it
    }
    const list = byHost.get(host) ?? [];
    list.push(row);
    byHost.set(host, list);
  }

  const results: (EndpointValidation & { endpointId: number; sourceId: string })[] = [];
  let retries = 0;

  const validateHost = async (host: string, hostRows: Row[]): Promise<void> => {
    let backedOff = false;
    for (const [index, row] of hostRows.entries()) {
      if (backedOff) {
        const skipped: EndpointValidation & { endpointId: number; sourceId: string } = {
          url: row.url,
          status: 'RATE_LIMITED',
          error: 'host backed off after 429 earlier in this run',
          attempts: 0,
          endpointId: row.id,
          sourceId: row.source_id,
        };
        results.push(skipped);
        persist(skipped);
        continue;
      }
      if (index > 0) await sleep(gap);
      const validation = await validateEndpoint(row.url, {
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
        dnsLookup: options.dnsLookup,
        tlsInspect: options.tlsInspect,
        tlsCache,
        allowRetry: options.allowRetry,
      });
      if (validation.attempts > 1) retries++;
      if (validation.httpStatus === 429) backedOff = true;
      const tagged = { ...validation, endpointId: row.id, sourceId: row.source_id };
      results.push(tagged);
      persist(tagged);
    }
  };

  function persist(r: EndpointValidation & { endpointId: number }): void {
    insertCheck.run(
      r.endpointId,
      r.status,
      r.httpStatus ?? null,
      r.responseMs ?? null,
      r.dnsMs ?? null,
      r.tls?.issuer ?? null,
      r.tls?.validTo ?? null,
      r.tls?.daysRemaining ?? null,
      r.contentType ?? null,
      r.authRequired ? 1 : 0,
      r.rateLimit ?? null,
      r.error ?? null,
      r.attempts,
    );
    updateEndpoint.run(r.status, r.responseMs ?? null, r.endpointId);
  }

  // Run host groups with bounded parallelism.
  const hosts = [...byHost.entries()];
  const concurrency = options.hostConcurrency ?? HOST_CONCURRENCY;
  for (let i = 0; i < hosts.length; i += concurrency) {
    await Promise.all(hosts.slice(i, i + concurrency).map(([host, hostRows]) => validateHost(host, hostRows)));
  }

  const byStatus: Record<string, number> = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

  return {
    tested: results.filter(r => r.attempts > 0).length,
    skippedPolicy,
    byStatus,
    retries,
    results,
  };
}

// ---------------------------------------------------------------------------
// Read-side: current health + history statistics
// ---------------------------------------------------------------------------

export interface EndpointHealth {
  endpointId: number;
  sourceId: string;
  sourceName: string;
  accessClass: string;
  url: string;
  protocol: string;
  status: HealthStatus;
  responseMs: number | null;
  httpStatus: number | null;
  lastCheckedAt: string | null;
  checksTotal: number;
  checksOnline: number;
  uptimeRatio: number | null;
  lastError: string | null;
  tlsDaysRemaining: number | null;
  tlsIssuer: string | null;
  authRequired: boolean;
}

/** Current health per endpoint with uptime statistics from full history. */
export function endpointHealth(db: PlatformDatabase): EndpointHealth[] {
  return db.prepare(`
    SELECT e.id AS endpointId, e.source_id AS sourceId, s.name AS sourceName,
           s.access_class_id AS accessClass, e.url, e.protocol,
           e.health_status AS status, e.health_response_ms AS responseMs,
           e.http_status AS httpStatus, e.last_checked_at AS lastCheckedAt,
           COALESCE(h.total, 0) AS checksTotal, COALESCE(h.online, 0) AS checksOnline,
           CASE WHEN h.total > 0 THEN ROUND(1.0 * h.online / h.total, 3) END AS uptimeRatio,
           h.lastError, h.tlsDaysRemaining, h.tlsIssuer, COALESCE(h.authRequired, 0) AS authRequired
    FROM api_endpoints e
    JOIN cctv_sources s ON s.id = e.source_id
    LEFT JOIN (
      SELECT endpoint_id,
             COUNT(*) AS total,
             SUM(CASE WHEN status = 'ONLINE' THEN 1 ELSE 0 END) AS online,
             (SELECT error FROM endpoint_health_checks x
               WHERE x.endpoint_id = endpoint_health_checks.endpoint_id
               ORDER BY x.id DESC LIMIT 1) AS lastError,
             (SELECT tls_days_remaining FROM endpoint_health_checks x
               WHERE x.endpoint_id = endpoint_health_checks.endpoint_id
               ORDER BY x.id DESC LIMIT 1) AS tlsDaysRemaining,
             (SELECT tls_issuer FROM endpoint_health_checks x
               WHERE x.endpoint_id = endpoint_health_checks.endpoint_id
               ORDER BY x.id DESC LIMIT 1) AS tlsIssuer,
             (SELECT auth_required FROM endpoint_health_checks x
               WHERE x.endpoint_id = endpoint_health_checks.endpoint_id
               ORDER BY x.id DESC LIMIT 1) AS authRequired
      FROM endpoint_health_checks
      GROUP BY endpoint_id
    ) h ON h.endpoint_id = e.id
    ORDER BY e.source_id, e.id
  `).all() as EndpointHealth[];
}

/** Append-only history rows for one endpoint, newest first. */
export function endpointHealthHistory(
  db: PlatformDatabase,
  endpointId: number,
  limit = 50,
): Record<string, unknown>[] {
  return db.prepare(`
    SELECT id, status, http_status, response_ms, dns_ms, tls_days_remaining,
           content_type, auth_required, error, attempt_count, checked_at
    FROM endpoint_health_checks WHERE endpoint_id = ? ORDER BY id DESC LIMIT ?
  `).all(endpointId, limit) as Record<string, unknown>[];
}

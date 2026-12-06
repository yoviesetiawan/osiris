/**
 * CCTV Indonesia — Phase 3 endpoint inventory, protocol classification, and
 * access-requirement engine.
 *
 * For every recorded api_endpoints row this module answers: what protocol
 * does the endpoint speak, what does a request look like, what authentication
 * does it require, what does the response look like, and what evidence backs
 * each claim. Live inspection follows the same policy as probeCctvSource:
 * only PUBLIC_VERIFIED / AUTHORIZED_VERIFIED / UNKNOWN sources are ever
 * contacted, only over https, never with credential headers. RESTRICTED,
 * EXPOSED_UNVERIFIED, and INACTIVE endpoints are classified statically from
 * stored metadata and recorded as metadata-only findings.
 */
import type { PlatformDatabase } from './db';
import type { AccessClass } from '../indonesia-sources';

export type EndpointProtocol =
  | 'rest'
  | 'graphql'
  | 'websocket'
  | 'hls'
  | 'dash'
  | 'webrtc'
  | 'rtsp'
  | 'mjpeg'
  | 'json-feed'
  | 'html'
  | 'unknown';

export type AuthMethod =
  | 'none'
  | 'api-key'
  | 'oauth'
  | 'session'
  | 'basic'
  | 'bearer'
  | 'digest'
  | 'unknown';

export type AccessRequirement =
  | 'open-public-access'
  | 'owner-authorization-required'
  | 'restricted-internal-no-public-access'
  | 'unverified-exposure-access-prohibited'
  | 'undetermined'
  | 'inactive-endpoint';

/** Classes whose endpoints may be inspected over the network (directive §D). */
const INSPECTABLE: ReadonlySet<string> = new Set([
  'PUBLIC_VERIFIED',
  'AUTHORIZED_VERIFIED',
  'UNKNOWN',
]);

/**
 * Access classification engine: the access class of the owning source
 * determines what a client is permitted to do with the endpoint, independent
 * of what the network happens to allow. Reachability never upgrades these.
 */
export function accessRequirementFor(accessClass: AccessClass | string): AccessRequirement {
  switch (accessClass) {
    case 'PUBLIC_VERIFIED':
      return 'open-public-access';
    case 'AUTHORIZED_VERIFIED':
      return 'owner-authorization-required';
    case 'RESTRICTED':
      return 'restricted-internal-no-public-access';
    case 'EXPOSED_UNVERIFIED':
      return 'unverified-exposure-access-prohibited';
    case 'INACTIVE':
      return 'inactive-endpoint';
    default:
      return 'undetermined';
  }
}

/** URL-shape-only protocol classification. No network involved. */
export function classifyProtocol(url: string): EndpointProtocol {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'unknown';
  }
  const scheme = u.protocol.toLowerCase();
  if (scheme === 'rtsp:' || scheme === 'rtsps:') return 'rtsp';
  if (scheme === 'ws:' || scheme === 'wss:') return 'websocket';
  const path = u.pathname.toLowerCase();
  if (path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  if (/(^|\/)whip|whep|webrtc/.test(path) || path.endsWith('.sdp')) return 'webrtc';
  if (path.endsWith('.mjpg') || path.endsWith('.mjpeg') || /mjpeg|mjpg|motionjpeg/.test(path)) return 'mjpeg';
  if (path.includes('graphql')) return 'graphql';
  if (path.endsWith('.json')) return 'json-feed';
  if (path.includes('/api/') || /\/api$/.test(path)) return 'rest';
  return 'unknown';
}

/**
 * Refine a URL-based classification with an observed content type. The
 * content type wins for streaming formats; an otherwise-unknown endpoint
 * serving JSON is a REST/JSON API, and one serving HTML is a portal page —
 * an important honesty signal that the URL is not a machine-readable API.
 */
export function refineProtocol(base: EndpointProtocol, contentType: string | undefined): EndpointProtocol {
  if (!contentType) return base;
  const ct = contentType.toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('vnd.apple')) return 'hls';
  if (ct.includes('dash+xml')) return 'dash';
  if (ct.includes('multipart/x-mixed-replace')) return 'mjpeg';
  if (base === 'unknown' || base === 'rest') {
    if (ct.includes('json')) return base === 'rest' ? 'rest' : 'rest';
    if (ct.includes('text/html')) return 'html';
  }
  if (base === 'unknown' && ct.includes('text/html')) return 'html';
  return base;
}

/** Extract an API version marker from the URL path, e.g. /api/v1/x → v1. */
export function inferApiVersion(url: string): string | null {
  try {
    const m = new URL(url).pathname.match(/\/(v\d+(?:\.\d+)?)(\/|$)/i);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Names of query parameters documented by the recorded URL itself. */
export function extractParameters(url: string): string[] {
  try {
    return [...new URL(url).searchParams.keys()];
  } catch {
    return [];
  }
}

/** Authentication scheme named by a WWW-Authenticate response header. */
export function authFromWwwAuthenticate(header: string | null | undefined): AuthMethod | null {
  if (!header) return null;
  const h = header.toLowerCase();
  if (h.startsWith('basic')) return 'basic';
  if (h.startsWith('bearer')) return 'bearer';
  if (h.startsWith('digest')) return 'digest';
  return 'unknown';
}

export interface EndpointInspection {
  url: string;
  finalUrl?: string;
  httpStatus?: number;
  contentType?: string;
  server?: string;
  wwwAuthenticate?: string;
  rateLimit?: string;
  responseFormat?: 'json-array' | 'json-object' | 'html' | 'text' | 'binary' | 'empty';
  responseSchema?: string;
  error?: string;
}

const INSPECT_UA = 'TALOS-EndpointInventory/1.0 (+https://osirisai.live)';
const SAMPLE_LIMIT = 64 * 1024;

async function readBodySample(res: Response, limit = SAMPLE_LIMIT): Promise<string> {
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
    // Partial samples are still evidence; fall through.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Already closed.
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

/**
 * Tolerant JSON shape scanner for truncated samples: walks the text tracking
 * string/escape state and bracket depth, collecting key names at depth 1 for
 * a root object, or at depth 2 inside the first element of a root array.
 * Never throws; partial samples still yield partial key evidence.
 */
function scanJsonKeys(sample: string): { kind: 'array' | 'object'; keys: string[] } | null {
  const trimmed = sample.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  const rootIsArray = trimmed.startsWith('[');
  const keys: string[] = [];
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  let token = '';
  let tokenIsKeyCandidate = false;
  let arrayFirstObjectKeysDone = false;

  const targetDepth = rootIsArray ? 2 : 1;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
        tokenIsKeyCandidate = true;
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      token = '';
      continue;
    }
    if (ch === '{' || ch === '[') {
      tokenIsKeyCandidate = false;
      stack.push(ch);
      continue;
    }
    if (ch === '}' || ch === ']') {
      const open = stack.pop();
      if (rootIsArray && open === '{' && stack.length === 1) arrayFirstObjectKeysDone = true;
      if (!stack.length) break;
      tokenIsKeyCandidate = false;
      continue;
    }
    if (ch === ':') {
      const inKeyObject = rootIsArray
        ? stack.length === targetDepth && stack[1] === '{' && !arrayFirstObjectKeysDone
        : stack.length === targetDepth && stack[0] === '{';
      if (inKeyObject && tokenIsKeyCandidate && token) {
        if (!keys.includes(token)) keys.push(token);
      }
      tokenIsKeyCandidate = false;
      token = '';
      continue;
    }
    if (ch === ',') {
      tokenIsKeyCandidate = false;
      token = '';
    }
  }
  if (!keys.length) return null;
  return { kind: rootIsArray ? 'array' : 'object', keys: keys.slice(0, 40) };
}

/**
 * Summarize a response body's shape without storing the body itself. JSON
 * bodies yield a key/type sketch of the first object; everything else yields
 * a format label. Bodies are never persisted — only these summaries.
 */
export function inferResponseSchema(
  sample: string,
  contentType: string | undefined,
): Pick<EndpointInspection, 'responseFormat' | 'responseSchema'> {
  const trimmed = sample.trim();
  if (!trimmed) return { responseFormat: 'empty' };
  const ct = (contentType ?? '').toLowerCase();
  const looksJson = ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[');
  if (looksJson) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const describe = (obj: Record<string, unknown>): string =>
        Object.entries(obj)
          .slice(0, 32)
          .map(([k, v]) => `${k}:${Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v}`)
          .join(',');
      if (Array.isArray(parsed)) {
        const first = parsed[0];
        const inner =
          first && typeof first === 'object' && !Array.isArray(first)
            ? `<{${describe(first as Record<string, unknown>)}}>`
            : '';
        return { responseFormat: 'json-array', responseSchema: `array${inner}` };
      }
      if (parsed && typeof parsed === 'object') {
        return {
          responseFormat: 'json-object',
          responseSchema: `{${describe(parsed as Record<string, unknown>)}}`,
        };
      }
      return { responseFormat: 'json-object', responseSchema: typeof parsed };
    } catch {
      // The 64KB sample cap truncates large responses. Arrays can usually be
      // recovered by closing them after the last complete element, which is
      // enough to describe the element shape — the common CCTV index case.
      if (trimmed.startsWith('[')) {
        const lastClose = trimmed.lastIndexOf('}');
        if (lastClose > 0) {
          try {
            const partial: unknown = JSON.parse(`${trimmed.slice(0, lastClose + 1)}]`);
            if (Array.isArray(partial) && partial.length && typeof partial[0] === 'object' && partial[0]) {
              const inner = Object.entries(partial[0] as Record<string, unknown>)
                .slice(0, 32)
                .map(([k, v]) => `${k}:${Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v}`)
                .join(',');
              return { responseFormat: 'json-array', responseSchema: `array<{${inner}}> (truncated sample)` };
            }
          } catch {
            // Irrecoverable truncation — fall through.
          }
        }
      }
      const scanned = scanJsonKeys(trimmed);
      if (scanned) {
        const schema =
          scanned.kind === 'array'
            ? `array<{${scanned.keys.join(',')}}> (truncated sample)`
            : `{${scanned.keys.join(',')}} (truncated sample)`;
        return {
          responseFormat: scanned.kind === 'array' ? 'json-array' : 'json-object',
          responseSchema: schema,
        };
      }
      return { responseFormat: ct.includes('json') ? 'json-object' : 'text' };
    }
  }
  if (ct.includes('text/html') || /^<!doctype html/i.test(trimmed) || /^<html/i.test(trimmed)) {
    return { responseFormat: 'html' };
  }
  if (/[^\x20-\x7e\t\r\n]/.test(trimmed.slice(0, 64))) return { responseFormat: 'binary' };
  return { responseFormat: 'text' };
}

/**
 * Inspect one endpoint live: a single GET, capped body read, no credential
 * headers, no redirects beyond the platform default. The caller is
 * responsible for access policy — see inventoryEndpoints, which never calls
 * this for non-inspectable access classes or non-https URLs.
 */
export async function inspectEndpoint(
  url: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<EndpointInspection> {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const res = await doFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': INSPECT_UA, Accept: 'application/json, text/html, */*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const contentType = res.headers.get('content-type') ?? undefined;
    const sample = await readBodySample(res);
    const shape = inferResponseSchema(sample, contentType);
    const rateHeaders = [
      'ratelimit-limit',
      'ratelimit-remaining',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'x-rate-limit-limit',
      'retry-after',
    ]
      .map(h => {
        const v = res.headers.get(h);
        return v ? `${h}=${v}` : null;
      })
      .filter((v): v is string => v !== null);
    return {
      url,
      finalUrl: res.url !== url ? res.url : undefined,
      httpStatus: res.status,
      contentType,
      server: res.headers.get('server') ?? undefined,
      wwwAuthenticate: res.headers.get('www-authenticate') ?? undefined,
      rateLimit: rateHeaders.length ? rateHeaders.join('; ') : undefined,
      ...shape,
    };
  } catch (err) {
    return { url, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Combine observed facts with the owning source's access class into a single
 * recorded authentication requirement. A 401/403 proves authentication is
 * required regardless of what the registry expected; a 2xx on a public
 * endpoint with no challenge records 'none'; metadata-only classes never
 * produce network-derived claims.
 */
export function inferAuthMethod(
  accessClass: AccessClass | string,
  inspection?: EndpointInspection,
): AuthMethod {
  if (inspection) {
    const challenged = authFromWwwAuthenticate(inspection.wwwAuthenticate);
    if (challenged) return challenged;
    if (inspection.httpStatus === 401 || inspection.httpStatus === 403) return 'unknown';
    if (
      inspection.httpStatus &&
      inspection.httpStatus >= 200 &&
      inspection.httpStatus < 400 &&
      (accessClass === 'PUBLIC_VERIFIED' || accessClass === 'UNKNOWN')
    ) {
      return 'none';
    }
  }
  if (accessClass === 'AUTHORIZED_VERIFIED' || accessClass === 'RESTRICTED') return 'unknown';
  return 'unknown';
}

export interface EndpointRow {
  id: number;
  source_id: string;
  source_name: string;
  access_class: string;
  url: string;
  kind: string;
  protocol: EndpointProtocol;
  method: string;
  content_type: string | null;
  auth_method: AuthMethod;
  api_version: string | null;
  parameters: string | null;
  response_schema: string | null;
  rate_limit: string | null;
  access_requirement: AccessRequirement | null;
  http_status: number | null;
  server_header: string | null;
  final_url: string | null;
  verified_status: string;
  last_checked_at: string | null;
  classified_at: string | null;
  evidence_count: number;
}

/** Read-side: the full endpoint inventory joined with source context. */
export function listEndpointInventory(db: PlatformDatabase): EndpointRow[] {
  return db.prepare(`
    SELECT e.id, e.source_id, s.name AS source_name, s.access_class_id AS access_class,
           e.url, e.kind, e.protocol, e.method, e.content_type, e.auth_method,
           e.api_version, e.parameters, e.response_schema, e.rate_limit,
           e.access_requirement, e.http_status, e.server_header, e.final_url,
           e.verified_status, e.last_checked_at, e.classified_at,
           (SELECT COUNT(*) FROM endpoint_evidence ev WHERE ev.endpoint_id = e.id) AS evidence_count
    FROM api_endpoints e
    JOIN cctv_sources s ON s.id = e.source_id
    ORDER BY e.source_id, e.id
  `).all() as EndpointRow[];
}

export interface InventoryOptions {
  /** Perform live network inspection where policy permits. Default false. */
  probe?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface EndpointInventoryResult {
  endpointId: number;
  sourceId: string;
  url: string;
  protocol: EndpointProtocol;
  authMethod: AuthMethod;
  accessRequirement: AccessRequirement;
  inspected: boolean;
  skippedPolicy: boolean;
  httpStatus?: number;
  error?: string;
}

export interface InventorySummary {
  endpoints: number;
  inspected: number;
  skippedPolicy: number;
  evidenceWritten: number;
  byProtocol: Record<string, number>;
  byAuthMethod: Record<string, number>;
  byAccessRequirement: Record<string, number>;
  results: EndpointInventoryResult[];
}

/**
 * Endpoint inventory engine: classify every recorded endpoint, optionally
 * inspect the inspectable ones live, persist metadata, and write evidence
 * rows for every classification. Probe evidence is append-only history;
 * inference evidence is deduplicated by (endpoint, kind, note).
 */
export async function inventoryEndpoints(
  db: PlatformDatabase,
  options: InventoryOptions = {},
): Promise<InventorySummary> {
  interface RawRow {
    id: number;
    source_id: string;
    access_class: string;
    url: string;
    kind: string;
  }
  const rows = db.prepare(`
    SELECT e.id, e.source_id, s.access_class_id AS access_class, e.url, e.kind
    FROM api_endpoints e JOIN cctv_sources s ON s.id = e.source_id
    ORDER BY e.id
  `).all() as RawRow[];

  const update = db.prepare(`
    UPDATE api_endpoints SET
      protocol = ?, method = ?, content_type = ?, auth_method = ?, api_version = ?,
      parameters = ?, response_schema = ?, rate_limit = ?, access_requirement = ?,
      http_status = ?, server_header = ?, final_url = ?, classified_at = ?,
      last_checked_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE last_checked_at END,
      verified_status = CASE WHEN ? THEN ? ELSE verified_status END
    WHERE id = ?
  `);
  const insProbeEvidence = db.prepare(
    `INSERT INTO endpoint_evidence (endpoint_id, kind, url, note, detail) VALUES (?, ?, ?, ?, ?)`,
  );
  const insInferenceEvidence = db.prepare(
    `INSERT INTO endpoint_evidence (endpoint_id, kind, url, note, detail)
     SELECT ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM endpoint_evidence WHERE endpoint_id = ? AND kind = ? AND note = ?
     )`,
  );

  const results: EndpointInventoryResult[] = [];
  let evidenceWritten = 0;

  for (const row of rows) {
    const baseProtocol = classifyProtocol(row.url);
    const accessRequirement = accessRequirementFor(row.access_class);
    const apiVersion = inferApiVersion(row.url);
    const parameters = extractParameters(row.url);
    const inspectable = INSPECTABLE.has(row.access_class) && row.url.startsWith('https://');

    let inspection: EndpointInspection | undefined;
    if (options.probe && inspectable) {
      inspection = await inspectEndpoint(row.url, {
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
      });
    }

    const protocol = refineProtocol(baseProtocol, inspection?.contentType);
    const authMethod = inferAuthMethod(row.access_class, inspection);
    const reachable =
      inspection?.httpStatus !== undefined && inspection.httpStatus >= 200 && inspection.httpStatus < 400;
    const verifiedStatus = inspection
      ? inspection.error
        ? 'unreachable'
        : reachable
          ? 'reachable'
          : 'unreachable'
      : null;
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      update.run(
        protocol,
        'GET',
        inspection?.contentType ?? null,
        authMethod,
        apiVersion,
        parameters.length ? JSON.stringify(parameters) : null,
        inspection?.responseSchema ?? null,
        inspection?.rateLimit ?? null,
        accessRequirement,
        inspection?.httpStatus ?? null,
        inspection?.server ?? null,
        inspection?.finalUrl ?? null,
        now,
        inspection ? 1 : 0,
        verifiedStatus ? 1 : 0,
        verifiedStatus,
        row.id,
      );
      if (inspection) {
        insProbeEvidence.run(
          row.id,
          'inspection',
          row.url,
          inspection.error
            ? `Inspection failed: ${inspection.error}`
            : `HTTP ${inspection.httpStatus}; content-type ${inspection.contentType ?? 'unknown'}; format ${inspection.responseFormat ?? 'unknown'}`,
          JSON.stringify({
            httpStatus: inspection.httpStatus ?? null,
            contentType: inspection.contentType ?? null,
            server: inspection.server ?? null,
            wwwAuthenticate: inspection.wwwAuthenticate ?? null,
            rateLimit: inspection.rateLimit ?? null,
            finalUrl: inspection.finalUrl ?? null,
            responseFormat: inspection.responseFormat ?? null,
            error: inspection.error ?? null,
          }),
        );
        evidenceWritten++;
      }
      insInferenceEvidence.run(
        row.id,
        'inference',
        null,
        `Protocol ${protocol} from URL/content-type; access requirement ${accessRequirement} from source class ${row.access_class}${inspectable ? '' : ' (metadata-only, not probed per policy)'}`,
        null,
        row.id,
        'inference',
        `Protocol ${protocol} from URL/content-type; access requirement ${accessRequirement} from source class ${row.access_class}${inspectable ? '' : ' (metadata-only, not probed per policy)'}`,
      );
      evidenceWritten++;
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    results.push({
      endpointId: row.id,
      sourceId: row.source_id,
      url: row.url,
      protocol,
      authMethod,
      accessRequirement,
      inspected: Boolean(inspection),
      skippedPolicy: options.probe === true && !inspectable,
      httpStatus: inspection?.httpStatus,
      error: inspection?.error,
    });
  }

  const tally = (key: (r: EndpointInventoryResult) => string) => {
    const out: Record<string, number> = {};
    for (const r of results) out[key(r)] = (out[key(r)] ?? 0) + 1;
    return out;
  };

  return {
    endpoints: rows.length,
    inspected: results.filter(r => r.inspected).length,
    skippedPolicy: results.filter(r => r.skippedPolicy).length,
    evidenceWritten,
    byProtocol: tally(r => r.protocol),
    byAuthMethod: tally(r => r.authMethod),
    byAccessRequirement: tally(r => r.accessRequirement),
    results,
  };
}

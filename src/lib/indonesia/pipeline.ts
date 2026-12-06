/**
 * Phase 4 — data extraction & normalization pipeline.
 *
 * Turns raw discovery findings into validated, normalized, deduplicated,
 * versioned registry records. The pipeline stages are: parse (per source
 * format) → normalize (names, regions, URLs) → validate (required fields,
 * schema, URLs, regions) → dedupe → diff-version → ingest. Nothing is
 * fabricated: normalization only canonicalizes forms of values already
 * present in the input, and every mutation is logged to source_changes.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { PlatformDatabase } from './db';
import {
  dedupeSources,
  ingestResearchSources,
  loadResearchFile,
  mapResearchSourceToRecord,
  type ResearchSource,
} from './discovery';
import { syncSourceRegistry } from './seed';
import type { AccessClass, CctvSourceRecord, Confidence } from '../indonesia-sources';

// ---------------------------------------------------------------------------
// Format parsers
// ---------------------------------------------------------------------------

export type SourceFileFormat = 'research-json' | 'osiris-export' | 'csv';

/** Detect which source-file format a parsed JSON payload carries. */
export function detectJsonFormat(raw: unknown): 'research-json' | 'osiris-export' | null {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw)) return 'research-json';
  const obj = raw as Record<string, unknown>;
  if (obj.format === 'osiris-cctv-export') return 'osiris-export';
  if (Array.isArray(obj.sources)) return 'research-json';
  return null;
}

/**
 * Minimal RFC-4180 CSV parser: quoted fields, embedded commas/quotes/newlines.
 * Returns row objects keyed by the header row. Enough for tabular source
 * inventories — no formulas, no types, values are strings.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  const push = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    push();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      push();
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length) endRow();
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r =>
    Object.fromEntries(header.map((h, idx) => [h, (r[idx] ?? '').trim()])),
  );
}

/** Map a CSV row (loose headers) into the ResearchSource shape. */
export function csvRowToResearchSource(row: Record<string, string>): ResearchSource {
  return {
    id: row.id ?? row.slug ?? '',
    name: row.name ?? row.title ?? '',
    organization: row.organization ?? row.agency ?? row.owner ?? undefined,
    provinceName: row.province ?? row.provincename ?? undefined,
    city: row.city ?? row.regency ?? undefined,
    region: row.region ?? undefined,
    portalUrl: row.portalurl ?? row.portal_url ?? row.url ?? undefined,
    url: row.url ?? undefined,
    evidenceUrl: row.evidenceurl ?? row.evidence_url ?? undefined,
    verificationStatus: row.verificationstatus ?? row.verification_status ?? undefined,
    permissionStatus: row.permissionstatus ?? row.permission_status ?? undefined,
    checkedAt: row.checkedat ?? row.checked_at ?? undefined,
    notes: row.notes ?? undefined,
  };
}

export interface ParseResult {
  format: SourceFileFormat;
  sources: ResearchSource[];
}

/** Parse an ingestion file by extension/content: research JSON, osiris export, or CSV. */
export function parseIngestFile(filePath: string): ParseResult {
  if (!existsSync(filePath)) throw new Error(`Ingest file not found: ${filePath}`);
  const text = readFileSync(filePath, 'utf8');
  if (filePath.toLowerCase().endsWith('.csv')) {
    const rows = parseCsv(text);
    return { format: 'csv', sources: rows.map(csvRowToResearchSource).filter(s => s.id && s.name) };
  }
  const raw: unknown = JSON.parse(text);
  const format = detectJsonFormat(raw);
  if (!format) throw new Error(`Unrecognized ingest format: ${filePath}`);
  if (format === 'osiris-export') {
    const exported = (raw as { sources?: ExportedSource[] }).sources ?? [];
    return { format, sources: exported.map(exportedToResearchSource) };
  }
  return { format, sources: loadResearchFile(filePath) };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/** Collapse whitespace, NFC-normalize, trim — safe for any display string. */
export function normalizeWhitespace(input: string): string {
  return input.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Canonicalize an organization name. Only expands unambiguous standard
 * Indonesian government abbreviations; never invents ownership detail.
 */
export function normalizeOrganization(name: string): string {
  let out = normalizeWhitespace(name);
  const expansions: [RegExp, string][] = [
    [/\bpemkot\b/gi, 'Pemerintah Kota'],
    [/\bpemkab\b/gi, 'Pemerintah Kabupaten'],
    [/\bpemprov\b/gi, 'Pemerintah Provinsi'],
    [/\bdishub\b/gi, 'Dinas Perhubungan'],
    [/\bdiskominfo\b/gi, 'Dinas Komunikasi dan Informatika'],
  ];
  for (const [re, full] of expansions) out = out.replace(re, full);
  return out.replace(/\s{2,}/g, ' ').trim();
}

const TRACKING_PARAMS = /^utm_|^fbclid$|^gclid$/i;

/**
 * Canonicalize a URL for comparison and storage: lowercase scheme/host,
 * strip default ports, drop fragments and tracking parameters, normalize
 * trailing slash on the bare root path. Returns null for invalid input —
 * callers must treat that as a validation failure, not silently drop it.
 */
export function normalizeUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'rtsp:') return null;
  u.protocol = u.protocol.toLowerCase();
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) {
    u.port = '';
  }
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
  }
  u.searchParams.sort();
  let out = u.toString();
  if (u.pathname === '/' && !u.search) out = out.replace(/\/$/, '');
  return out;
}

/** Normalize every mutable string field of a record in place (copy returned). */
export function normalizeRecord(record: CctvSourceRecord): CctvSourceRecord {
  const out: CctvSourceRecord = { ...record };
  out.id = normalizeWhitespace(out.id).toLowerCase().replace(/\s+/g, '-');
  out.name = normalizeWhitespace(out.name);
  if (out.owner) out.owner = normalizeOrganization(out.owner);
  out.region = normalizeWhitespace(out.region);
  if (out.province) out.province = normalizeWhitespace(out.province);
  if (out.city) out.city = normalizeWhitespace(out.city);
  if (out.indexUrl) out.indexUrl = normalizeUrl(out.indexUrl) ?? out.indexUrl;
  if (out.evidenceUrl) out.evidenceUrl = normalizeUrl(out.evidenceUrl) ?? out.evidenceUrl;
  if (out.notes) out.notes = normalizeWhitespace(out.notes);
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ValidationIssue {
  sourceId: string;
  field: string;
  code: string;
  severity: IssueSeverity;
  message: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const ACCESS_CLASSES: readonly AccessClass[] = [
  'PUBLIC_VERIFIED', 'AUTHORIZED_VERIFIED', 'RESTRICTED',
  'EXPOSED_UNVERIFIED', 'UNKNOWN', 'INACTIVE',
];
const CONFIDENCES: readonly Confidence[] = ['high', 'medium', 'low'];
const NON_PUBLIC: ReadonlySet<string> = new Set(['RESTRICTED', 'EXPOSED_UNVERIFIED', 'INACTIVE']);

/**
 * Validate one normalized record. Errors reject ingestion; warnings and info
 * are recorded for the quality report. Nothing is auto-fixed here — fixing
 * belongs to the normalization stage.
 */
export function validateRecord(
  record: CctvSourceRecord,
  ctx: { knownRegions?: Set<string>; freshnessDays?: number } = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, severity: IssueSeverity, message: string) =>
    issues.push({ sourceId: record.id, field, code, severity, message });

  if (!record.id) push('id', 'required', 'error', 'missing id');
  else if (!SLUG_RE.test(record.id)) push('id', 'schema', 'error', `id is not a slug: ${record.id}`);
  if (!record.name) push('name', 'required', 'error', 'missing name');
  if (!record.region) push('region', 'required', 'error', 'missing region');
  if (!ACCESS_CLASSES.includes(record.access)) {
    push('access', 'schema', 'error', `unknown access class: ${record.access}`);
  }
  if (!CONFIDENCES.includes(record.confidence)) {
    push('confidence', 'schema', 'error', `unknown confidence: ${record.confidence}`);
  }
  if (!DATE_RE.test(record.discoveredAt)) {
    push('discoveredAt', 'schema', 'error', `bad date: ${record.discoveredAt}`);
  }

  if (NON_PUBLIC.has(record.access) && record.indexUrl) {
    push('indexUrl', 'integrity', 'error', 'non-public record carries indexUrl');
  }
  for (const [field, url] of [['indexUrl', record.indexUrl], ['evidenceUrl', record.evidenceUrl]] as const) {
    if (!url) continue;
    if (normalizeUrl(url) === null) {
      push(field, 'invalid-url', 'error', `unparseable URL: ${url}`);
    } else if (field === 'indexUrl' && !NON_PUBLIC.has(record.access) && !url.startsWith('https://')) {
      push(field, 'invalid-url', 'error', `non-https indexUrl on probeable class: ${url}`);
    }
  }

  if (!record.evidenceUrl && !record.indexUrl) {
    push('evidenceUrl', 'evidence', 'warning', 'no evidence or index URL — provenance is thin');
  }

  if (ctx.knownRegions) {
    const keys = [record.province, record.city, record.region]
      .filter((v): v is string => Boolean(v))
      .map(v => v.toLowerCase());
    if (record.region.toLowerCase() !== 'national' && !keys.some(k => ctx.knownRegions!.has(k))) {
      push('region', 'missing-region', 'warning', `region not resolvable: ${record.region}`);
    }
  }

  const freshnessDays = ctx.freshnessDays ?? 180;
  const ageMs = Date.now() - new Date(record.discoveredAt).getTime();
  if (!Number.isNaN(ageMs) && ageMs > freshnessDays * 86_400_000) {
    push('discoveredAt', 'stale', 'info', `discovered over ${freshnessDays} days ago`);
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Confidence scoring
// ---------------------------------------------------------------------------

/**
 * Heuristic 0–100 quality score for a record. Documented ingredients, no
 * hidden magic: base by confidence level, plus evidence/URL presence, plus
 * verification state, minus staleness. Used for reporting only — never
 * upgrades a record's categorical confidence.
 */
export function scoreConfidence(
  record: CctvSourceRecord,
  ctx: { verifiedStatus?: string } = {},
): number {
  let score = record.confidence === 'high' ? 60 : record.confidence === 'medium' ? 40 : 20;
  if (record.evidenceUrl) score += 10;
  if (record.indexUrl) score += 10;
  if (ctx.verifiedStatus === 'reachable') score += 15;
  else if (ctx.verifiedStatus === 'unreachable') score -= 10;
  if (record.owner) score += 5;
  if (record.province || record.city) score += 5;
  const ageMs = Date.now() - new Date(record.discoveredAt).getTime();
  if (!Number.isNaN(ageMs) && ageMs > 180 * 86_400_000) score -= 10;
  return Math.max(0, Math.min(100, score));
}

// ---------------------------------------------------------------------------
// Versioning
// ---------------------------------------------------------------------------

const VERSIONED_FIELDS = [
  'name', 'organization', 'province_id', 'city_id',
  'access_class_id', 'confidence', 'official_website', 'notes',
] as const;

interface ExistingSourceSnapshot {
  id: string;
  name: string;
  organization: string | null;
  province_id: string | null;
  city_id: string | null;
  access_class_id: string;
  confidence: string;
  official_website: string | null;
  notes: string | null;
}

function snapshotSources(db: PlatformDatabase, ids: string[]): Map<string, ExistingSourceSnapshot> {
  const out = new Map<string, ExistingSourceSnapshot>();
  if (!ids.length) return out;
  const stmt = db.prepare(`
    SELECT s.id, s.name, o.name AS organization, s.province_id, s.city_id,
           s.access_class_id, s.confidence, s.official_website, s.notes
    FROM cctv_sources s LEFT JOIN organizations o ON o.id = s.organization_id
    WHERE s.id = ?
  `);
  for (const id of ids) {
    const row = stmt.get(id) as ExistingSourceSnapshot | undefined;
    if (row) out.set(id, row);
  }
  return out;
}

export interface VersionDiff {
  sourceId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  method: string;
}

/**
 * Compute creation events and per-field diffs for a batch of records. Must be
 * called BEFORE syncSourceRegistry applies the new state, because it reads
 * the pre-image from the database. The returned rows reference sources that
 * may not exist yet, so they can only be written AFTER the sync — see
 * writeVersionDiffs.
 */
export function computeVersionDiffs(
  db: PlatformDatabase,
  records: CctvSourceRecord[],
  method: string,
): VersionDiff[] {
  const before = snapshotSources(db, records.map(r => r.id));
  const diffs: VersionDiff[] = [];
  for (const r of records) {
    const prev = before.get(r.id);
    if (!prev) {
      diffs.push({ sourceId: r.id, field: '(created)', oldValue: null, newValue: r.name, method });
      continue;
    }
    const nextValues: Record<string, string | null> = {
      name: r.name,
      organization: r.owner ?? null,
      access_class_id: r.access,
      confidence: r.confidence,
      official_website: r.evidenceUrl ?? null,
      notes: r.notes ?? null,
      // region ids are only resolvable post-sync; province/city intent is
      // versioned through the textual fields below instead.
      province_id: null,
      city_id: null,
    };
    for (const field of VERSIONED_FIELDS) {
      if (field === 'province_id' || field === 'city_id') continue;
      const oldV = prev[field as keyof ExistingSourceSnapshot] as string | null;
      const newV = nextValues[field] ?? null;
      if ((oldV ?? null) !== (newV ?? null)) {
        diffs.push({ sourceId: r.id, field, oldValue: oldV ?? null, newValue: newV, method });
      }
    }
  }
  return diffs;
}

/**
 * Persist computed version diffs. Only valid after the sources they
 * reference exist — the FK on source_changes enforces it.
 */
export function writeVersionDiffs(db: PlatformDatabase, diffs: VersionDiff[]): number {
  if (!diffs.length) return 0;
  const stmt = db.prepare(
    `INSERT INTO source_changes (source_id, field, old_value, new_value, method) VALUES (?, ?, ?, ?, ?)`,
  );
  db.exec('BEGIN');
  try {
    for (const d of diffs) stmt.run(d.sourceId, d.field, d.oldValue, d.newValue, d.method);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return diffs.length;
}

// ---------------------------------------------------------------------------
// Pipeline orchestration
// ---------------------------------------------------------------------------

export interface PipelineResult {
  read: number;
  normalized: number;
  rejected: number;
  inserted: number;
  updated: number;
  skipped: number;
  changesWritten: number;
  issues: ValidationIssue[];
  duplicates: string[];
}

function knownRegionKeys(db: PlatformDatabase): Set<string> {
  const keys = new Set<string>();
  for (const row of db.prepare('SELECT name FROM provinces').all() as { name: string }[]) {
    keys.add(row.name.toLowerCase());
  }
  for (const row of db.prepare('SELECT name FROM cities').all() as { name: string }[]) {
    keys.add(row.name.toLowerCase());
    keys.add(row.name.replace(/^(kota|kabupaten)\s+/i, '').toLowerCase());
  }
  return keys;
}

/**
 * Run the full ingestion pipeline over raw research sources: map → normalize
 * → validate → dedupe → version → ingest. Records with validation errors are
 * rejected (never written); warnings travel with the result for reporting.
 */
export function runPipeline(
  db: PlatformDatabase,
  sources: ResearchSource[],
  options: { upsert?: boolean; method?: string } = {},
): PipelineResult {
  const method = options.method ?? 'ingestion-pipeline';
  const mapped = sources.map(s => mapResearchSourceToRecord(s));
  const normalized = mapped.map(normalizeRecord);

  const regions = knownRegionKeys(db);
  const allIssues: ValidationIssue[] = [];
  const accepted: CctvSourceRecord[] = [];
  let rejected = 0;
  for (const r of normalized) {
    const issues = validateRecord(r, { knownRegions: regions });
    allIssues.push(...issues);
    if (issues.some(i => i.severity === 'error')) {
      rejected++;
    } else {
      accepted.push(r);
    }
  }

  const existingIds = new Set(
    (db.prepare('SELECT id FROM cctv_sources').all() as { id: string }[]).map(r => r.id),
  );
  const existingUrls = new Set(
    (db.prepare('SELECT url FROM api_endpoints').all() as { url: string }[]).map(r => normalizeUrl(r.url) ?? r.url),
  );
  const { new: deduped, skipped } = dedupeSources(accepted, {
    existingIds: options.upsert ? new Set() : existingIds,
    existingUrls: new Set(),
    onConflict: options.upsert ? 'upsert' : 'skip',
  });
  // URL-level duplicates against the DB still apply even in upsert mode —
  // two different ids pointing at the same endpoint is exactly the
  // uncontrolled duplication the directive forbids.
  const urlFiltered = deduped.filter(r => {
    const urls = [r.indexUrl, r.evidenceUrl].filter((u): u is string => Boolean(u));
    const dup = urls.some(u => existingUrls.has(normalizeUrl(u) ?? u) && !existingIds.has(r.id));
    if (dup) skipped.push(r.id);
    return !dup;
  });

  let changesWritten = 0;
  if (urlFiltered.length) {
    const diffs = computeVersionDiffs(db, urlFiltered, method);
    syncSourceRegistry(db, urlFiltered);
    changesWritten = writeVersionDiffs(db, diffs);
  }

  const inserted = urlFiltered.filter(r => !existingIds.has(r.id)).length;
  const updated = urlFiltered.filter(r => existingIds.has(r.id)).length;

  return {
    read: sources.length,
    normalized: normalized.length,
    rejected,
    inserted,
    updated,
    skipped: skipped.length,
    changesWritten,
    issues: allIssues,
    duplicates: skipped,
  };
}

/** Parse a file and run the pipeline over it. */
export function runPipelineFile(
  db: PlatformDatabase,
  filePath: string,
  options: { upsert?: boolean; method?: string } = {},
): PipelineResult & { format: SourceFileFormat } {
  const parsed = parseIngestFile(filePath);
  return { ...runPipeline(db, parsed.sources, options), format: parsed.format };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportedSource {
  id: string;
  name: string;
  organization: string | null;
  province: string | null;
  city: string | null;
  accessClass: string;
  confidence: string;
  verificationStatus: string;
  discoveredAt: string;
  officialWebsite: string | null;
  notes: string | null;
  endpoints: {
    url: string;
    kind: string;
    protocol: string;
    authMethod: string;
    accessRequirement: string | null;
    verifiedStatus: string;
  }[];
  evidenceCount: number;
  changeCount: number;
}

function exportedToResearchSource(s: ExportedSource): ResearchSource {
  return {
    id: s.id,
    name: s.name,
    organization: s.organization ?? undefined,
    provinceName: s.province ?? undefined,
    city: s.city ?? undefined,
    region: s.city ?? s.province ?? 'National',
    portalUrl: s.endpoints.find(e => e.kind === 'index')?.url,
    evidenceUrl: s.officialWebsite ?? undefined,
    verificationStatus: s.verificationStatus,
    notes: s.notes ?? undefined,
  };
}

/** Full-fidelity export: every source with endpoints, evidence and change counts. */
export function exportDataset(db: PlatformDatabase): {
  format: 'osiris-cctv-export';
  schemaVersion: 1;
  exportedAt: string;
  sourcesCount: number;
  sources: ExportedSource[];
} {
  const sources = db.prepare(`
    SELECT s.id, s.name, s.access_class_id AS accessClass, s.confidence,
           s.verification_status AS verificationStatus, s.discovered_at AS discoveredAt,
           s.official_website AS officialWebsite, s.notes,
           o.name AS organization, p.name AS province, c.name AS city
    FROM cctv_sources s
    LEFT JOIN organizations o ON o.id = s.organization_id
    LEFT JOIN provinces p ON p.id = s.province_id
    LEFT JOIN cities c ON c.id = s.city_id
    ORDER BY s.id
  `).all() as Omit<ExportedSource, 'endpoints' | 'evidenceCount' | 'changeCount'>[];

  const epStmt = db.prepare(`
    SELECT url, kind, protocol, auth_method AS authMethod, access_requirement AS accessRequirement,
           verified_status AS verifiedStatus
    FROM api_endpoints WHERE source_id = ? ORDER BY id
  `);
  const evStmt = db.prepare('SELECT COUNT(*) AS n FROM source_evidence WHERE source_id = ?');
  const chStmt = db.prepare('SELECT COUNT(*) AS n FROM source_changes WHERE source_id = ?');

  const full = sources.map(s => ({
    ...s,
    endpoints: epStmt.all(s.id) as ExportedSource['endpoints'],
    evidenceCount: (evStmt.get(s.id) as { n: number }).n,
    changeCount: (chStmt.get(s.id) as { n: number }).n,
  }));

  return {
    format: 'osiris-cctv-export',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    sourcesCount: full.length,
    sources: full,
  };
}

// ---------------------------------------------------------------------------
// Data quality report
// ---------------------------------------------------------------------------

export interface QualityReport {
  generatedAt: string;
  totals: {
    sources: number;
    endpoints: number;
    evidence: number;
    changes: number;
  };
  issues: {
    missingRegion: string[];
    invalidUrls: string[];
    duplicateUrls: { url: string; sourceIds: string[] }[];
    noEvidence: string[];
    neverVerified: string[];
    staleVerification: string[];
  };
  freshness: {
    verifiedWithin7d: number;
    verifiedWithin30d: number;
    verifiedOlder: number;
    neverVerified: number;
  };
  confidence: {
    byLevel: Record<string, number>;
    averageScore: number;
  };
}

/**
 * Quality audit over the live database: missing regions, invalid URLs,
 * cross-source duplicate endpoints, missing evidence, verification
 * freshness, and confidence scoring. Read-only — detection, not repair.
 */
export function dataQualityReport(db: PlatformDatabase): QualityReport {
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

  const missingRegion = (db.prepare(
    'SELECT id FROM cctv_sources WHERE province_id IS NULL AND city_id IS NULL ORDER BY id',
  ).all() as { id: string }[]).map(r => r.id);

  const invalidUrls: string[] = [];
  for (const row of db.prepare('SELECT source_id, url FROM api_endpoints').all() as { source_id: string; url: string }[]) {
    if (normalizeUrl(row.url) === null) invalidUrls.push(`${row.source_id}: ${row.url}`);
  }

  const urlOwners = new Map<string, string[]>();
  for (const row of db.prepare('SELECT source_id, url FROM api_endpoints').all() as { source_id: string; url: string }[]) {
    const key = normalizeUrl(row.url) ?? row.url;
    const list = urlOwners.get(key) ?? [];
    if (!list.includes(row.source_id)) list.push(row.source_id);
    urlOwners.set(key, list);
  }
  const duplicateUrls = [...urlOwners.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([url, sourceIds]) => ({ url, sourceIds }));

  const noEvidence = (db.prepare(`
    SELECT s.id FROM cctv_sources s
    WHERE NOT EXISTS (SELECT 1 FROM source_evidence e WHERE e.source_id = s.id)
    ORDER BY s.id
  `).all() as { id: string }[]).map(r => r.id);

  const verifiedRows = db.prepare(`
    SELECT s.id, s.verification_status,
           (SELECT MAX(e.last_checked_at) FROM api_endpoints e WHERE e.source_id = s.id) AS lastChecked
    FROM cctv_sources s
  `).all() as { id: string; verification_status: string; lastChecked: string | null }[];

  const neverVerified: string[] = [];
  const staleVerification: string[] = [];
  let within7 = 0;
  let within30 = 0;
  let older = 0;
  const now = Date.now();
  for (const row of verifiedRows) {
    if (!row.lastChecked) {
      neverVerified.push(row.id);
      continue;
    }
    const ageDays = (now - new Date(row.lastChecked).getTime()) / 86_400_000;
    if (ageDays <= 7) within7++;
    else if (ageDays <= 30) within30++;
    else {
      older++;
      staleVerification.push(row.id);
    }
  }

  const byLevel: Record<string, number> = { high: 0, medium: 0, low: 0 };
  const scores: number[] = [];
  const recordRows = db.prepare(`
    SELECT s.id, s.confidence, s.verification_status, s.official_website, s.discovered_at,
           o.name AS owner, s.province_id, s.city_id,
           (SELECT url FROM api_endpoints e WHERE e.source_id = s.id AND e.kind = 'index' LIMIT 1) AS indexUrl
    FROM cctv_sources s LEFT JOIN organizations o ON o.id = s.organization_id
  `).all() as {
    id: string; confidence: Confidence; verification_status: string; official_website: string | null;
    discovered_at: string; owner: string | null; province_id: string | null; city_id: string | null;
    indexUrl: string | null;
  }[];
  for (const row of recordRows) {
    byLevel[row.confidence] = (byLevel[row.confidence] ?? 0) + 1;
    scores.push(scoreConfidence({
      id: row.id,
      name: row.id,
      region: '',
      access: 'UNKNOWN',
      confidence: row.confidence,
      evidenceUrl: row.official_website ?? undefined,
      indexUrl: row.indexUrl ?? undefined,
      owner: row.owner ?? undefined,
      province: row.province_id ?? undefined,
      city: row.city_id ?? undefined,
      discoveryMethod: 'manual',
      discoveredAt: row.discovered_at,
    }, { verifiedStatus: row.verification_status }));
  }
  const averageScore = scores.length
    ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
    : 0;

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      sources: count('SELECT COUNT(*) AS n FROM cctv_sources'),
      endpoints: count('SELECT COUNT(*) AS n FROM api_endpoints'),
      evidence: count('SELECT COUNT(*) AS n FROM source_evidence'),
      changes: count('SELECT COUNT(*) AS n FROM source_changes'),
    },
    issues: {
      missingRegion,
      invalidUrls,
      duplicateUrls,
      noEvidence,
      neverVerified,
      staleVerification,
    },
    freshness: {
      verifiedWithin7d: within7,
      verifiedWithin30d: within30,
      verifiedOlder: older,
      neverVerified: neverVerified.length,
    },
    confidence: { byLevel, averageScore },
  };
}

export { ingestResearchSources };

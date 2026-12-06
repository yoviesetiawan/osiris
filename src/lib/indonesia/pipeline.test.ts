import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MIGRATIONS_DIR, migrateDatabase } from './db';
import { openDatabase } from './node-driver';
import { seedRegions, syncSourceRegistry } from './seed';
import {
  csvRowToResearchSource,
  dataQualityReport,
  detectJsonFormat,
  exportDataset,
  normalizeOrganization,
  normalizeRecord,
  normalizeUrl,
  normalizeWhitespace,
  parseCsv,
  parseIngestFile,
  runPipeline,
  scoreConfidence,
  validateRecord,
  computeVersionDiffs,
  writeVersionDiffs,
} from './pipeline';
import type { CctvSourceRecord } from '../indonesia-sources';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  seedRegions(db);
  return db;
}

const BASE_RECORD: CctvSourceRecord = {
  id: 'test-source',
  name: 'Test Source',
  region: 'Bali',
  access: 'PUBLIC_VERIFIED',
  discoveryMethod: 'manual',
  discoveredAt: new Date().toISOString().slice(0, 10),
  confidence: 'medium',
};

describe('csv parsing', () => {
  it('parses quoted fields with embedded commas, quotes, and newlines', () => {
    const rows = parseCsv('id,name,notes\na1,"Name, with comma","say ""hi"""\na2,Plain,"line1\nline2"\n');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ id: 'a1', name: 'Name, with comma', notes: 'say "hi"' });
    expect(rows[1].notes).toBe('line1\nline2');
  });
  it('maps loose headers into research sources', () => {
    const s = csvRowToResearchSource({ id: 'x', name: 'X', agency: 'Dishub Kota', portal_url: 'https://a.go.id' });
    expect(s.organization).toBe('Dishub Kota');
    expect(s.portalUrl).toBe('https://a.go.id');
  });
});

describe('format detection', () => {
  it('detects research-json, osiris-export, and rejects unknown shapes', () => {
    expect(detectJsonFormat([])).toBe('research-json');
    expect(detectJsonFormat({ sources: [] })).toBe('research-json');
    expect(detectJsonFormat({ format: 'osiris-cctv-export' })).toBe('osiris-export');
    expect(detectJsonFormat({ random: true })).toBeNull();
  });
  it('parses csv files by extension', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const file = join(dir, 'sources.csv');
    writeFileSync(file, 'id,name,province\nx1,Test One,Bali\n');
    const parsed = parseIngestFile(file);
    expect(parsed.format).toBe('csv');
    expect(parsed.sources).toHaveLength(1);
    expect(parsed.sources[0].provinceName).toBe('Bali');
  });
});

describe('normalization', () => {
  it('collapses whitespace and NFC-normalizes', () => {
    expect(normalizeWhitespace('  Dinas   Perhubungan\nKota  ')).toBe('Dinas Perhubungan Kota');
  });
  it('expands standard government abbreviations without inventing detail', () => {
    expect(normalizeOrganization('Pemkot Bandung')).toBe('Pemerintah Kota Bandung');
    expect(normalizeOrganization('Dishub Provinsi Jatim')).toBe('Dinas Perhubungan Provinsi Jatim');
    expect(normalizeOrganization('Diskominfo')).toBe('Dinas Komunikasi dan Informatika');
  });
  it('canonicalizes URLs for comparison', () => {
    expect(normalizeUrl('HTTPS://Example.GO.ID:443/path?utm_source=x&b=2')).toBe('https://example.go.id/path?b=2');
    expect(normalizeUrl('https://x.go.id/#frag')).toBe('https://x.go.id');
    expect(normalizeUrl('http://x.go.id:80/a')).toBe('http://x.go.id/a');
    expect(normalizeUrl('not a url')).toBeNull();
    expect(normalizeUrl('ftp://x.go.id/a')).toBeNull();
  });
  it('normalizes records: slug casing, org expansion, url canonicalization', () => {
    const out = normalizeRecord({
      ...BASE_RECORD,
      id: 'My Source',
      owner: 'Pemkab  Badung',
      indexUrl: 'HTTPS://CCTV.GO.ID:443/feed?utm_medium=x',
    });
    expect(out.id).toBe('my-source');
    expect(out.owner).toBe('Pemerintah Kabupaten Badung');
    expect(out.indexUrl).toBe('https://cctv.go.id/feed');
  });
});

describe('validation', () => {
  it('accepts a well-formed record with no errors', () => {
    const issues = validateRecord(BASE_RECORD);
    expect(issues.filter(i => i.severity === 'error')).toHaveLength(0);
  });
  it('rejects missing required fields and bad schema values', () => {
    const bad = { ...BASE_RECORD, id: 'Bad Slug!', name: '', discoveredAt: 'yesterday' };
    const issues = validateRecord(bad);
    const codes = issues.filter(i => i.severity === 'error').map(i => i.code);
    expect(codes).toContain('schema');
    expect(codes).toContain('required');
  });
  it('rejects non-public records carrying an indexUrl', () => {
    const issues = validateRecord({ ...BASE_RECORD, access: 'RESTRICTED', indexUrl: 'https://x.go.id' });
    expect(issues.some(i => i.code === 'integrity' && i.severity === 'error')).toBe(true);
  });
  it('flags invalid and non-https URLs as errors', () => {
    const issues = validateRecord({ ...BASE_RECORD, indexUrl: 'http://x.go.id' });
    expect(issues.some(i => i.code === 'invalid-url')).toBe(true);
  });
  it('warns when the region cannot be resolved', () => {
    const issues = validateRecord(BASE_RECORD, { knownRegions: new Set(['jawa barat']) });
    expect(issues.some(i => i.code === 'missing-region')).toBe(true);
  });
  it('flags stale discovery dates as info', () => {
    const issues = validateRecord({ ...BASE_RECORD, discoveredAt: '2020-01-01' }, { freshnessDays: 180 });
    expect(issues.some(i => i.code === 'stale' && i.severity === 'info')).toBe(true);
  });
});

describe('confidence scoring', () => {
  it('scores verified high-confidence records above bare low-confidence ones', () => {
    const rich = scoreConfidence(
      { ...BASE_RECORD, confidence: 'high', evidenceUrl: 'https://e.go.id', indexUrl: 'https://i.go.id', owner: 'O', province: 'Bali' },
      { verifiedStatus: 'reachable' },
    );
    const bare = scoreConfidence({ ...BASE_RECORD, confidence: 'low' });
    expect(rich).toBeGreaterThan(bare);
    expect(rich).toBeLessThanOrEqual(100);
    expect(bare).toBeGreaterThanOrEqual(0);
  });
});

describe('pipeline end-to-end', () => {
  const importSource = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Source ${id}`,
    organization: 'Pemkot Denpasar',
    provinceId: 'prov-bali',
    cityId: 'city-denpasar',
    portalUrl: `https://cctv-${id}.go.id/`,
    verificationStatus: 'playback_verified',
    permissionStatus: 'confirmed',
    checkedAt: '2026-12-01',
    ...extra,
  });

  it('ingests valid sources, normalizes, and logs creation versions', () => {
    const db = freshDb();
    const result = runPipeline(db, [importSource('pipe-one')]);
    expect(result.inserted).toBe(1);
    expect(result.rejected).toBe(0);
    const row = db.prepare('SELECT s.*, o.name AS org FROM cctv_sources s LEFT JOIN organizations o ON o.id = s.organization_id WHERE s.id = ?')
      .get('pipe-one') as { org: string; access_class_id: string; city_id: string | null };
    expect(row.org).toBe('Pemerintah Kota Denpasar');
    expect(row.access_class_id).toBe('PUBLIC_VERIFIED');
    expect(row.city_id).not.toBeNull();
    const change = db.prepare("SELECT * FROM source_changes WHERE source_id = 'pipe-one'").all() as { field: string }[];
    expect(change.some(c => c.field === '(created)')).toBe(true);
    db.close();
  });

  it('rejects invalid records without writing anything', () => {
    const db = freshDb();
    const result = runPipeline(db, [{ id: 'bad', name: '', verificationStatus: 'unknown' }]);
    expect(result.rejected).toBe(1);
    expect(result.inserted).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM cctv_sources').get() as { n: number }).n).toBe(0);
    db.close();
  });

  it('records per-field diffs when upserting changed records', () => {
    const db = freshDb();
    runPipeline(db, [importSource('pipe-two', { notes: 'original' })]);
    const result = runPipeline(db, [importSource('pipe-two', { notes: 'updated notes' })], { upsert: true });
    expect(result.updated).toBe(1);
    const diffs = db.prepare(
      "SELECT * FROM source_changes WHERE source_id = 'pipe-two' AND field = 'notes'",
    ).all() as { old_value: string; new_value: string }[];
    expect(diffs).toHaveLength(1);
    expect(diffs[0].new_value).toContain('updated notes');
    db.close();
  });

  it('skips duplicate ids and cross-id duplicate URLs', () => {
    const db = freshDb();
    runPipeline(db, [importSource('pipe-three')]);
    const dup = importSource('pipe-four', { portalUrl: 'https://cctv-pipe-three.go.id/' });
    const result = runPipeline(db, [dup]);
    expect(result.inserted).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.duplicates).toContain('pipe-four');
    db.close();
  });

  it('exports a full dataset that re-imports as duplicates, not errors', () => {
    const db = freshDb();
    runPipeline(db, [importSource('pipe-five')]);
    const exported = exportDataset(db);
    expect(exported.format).toBe('osiris-cctv-export');
    expect(exported.sourcesCount).toBe(1);
    expect(exported.sources[0].evidenceCount).toBeGreaterThan(0);
    expect(exported.sources[0].changeCount).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const file = join(dir, 'export.json');
    writeFileSync(file, JSON.stringify(exported));
    const roundtrip = runPipeline(db, parseIngestFile(file).sources);
    expect(roundtrip.inserted).toBe(0);
    db.close();
  });
});

describe('dataQualityReport', () => {
  it('detects missing regions, never-verified sources, and duplicate urls', () => {
    const db = freshDb();
    syncSourceRegistry(db, [
      { ...BASE_RECORD, id: 'q-one', region: 'National', evidenceUrl: 'https://e1.go.id' },
      { ...BASE_RECORD, id: 'q-two', region: 'National', evidenceUrl: 'https://e2.go.id' },
    ]);
    db.prepare("INSERT INTO api_endpoints (source_id, url, kind) VALUES ('q-one', 'https://dup.go.id', 'index')").run();
    db.prepare("INSERT INTO api_endpoints (source_id, url, kind) VALUES ('q-two', 'https://dup.go.id/', 'index')").run();
    const report = dataQualityReport(db);
    expect(report.totals.sources).toBe(2);
    expect(report.issues.missingRegion).toEqual(['q-one', 'q-two']);
    expect(report.issues.duplicateUrls).toHaveLength(1);
    expect(report.issues.duplicateUrls[0].sourceIds.sort()).toEqual(['q-one', 'q-two']);
    expect(report.issues.neverVerified.length).toBe(2);
    expect(report.freshness.neverVerified).toBe(2);
    expect(report.issues.invalidUrls).toHaveLength(0);
    expect(report.confidence.averageScore).toBeGreaterThan(0);
    db.close();
  });

  it('flags unparseable urls as invalid', () => {
    const db = freshDb();
    syncSourceRegistry(db, [{ ...BASE_RECORD, id: 'q-three', region: 'National' }]);
    db.prepare("INSERT INTO api_endpoints (source_id, url, kind) VALUES ('q-three', 'ht!tp://bad', 'index')").run();
    const report = dataQualityReport(db);
    expect(report.issues.invalidUrls).toHaveLength(1);
    db.close();
  });
});

describe('version diffs', () => {
  it('computes creation events pre-sync and writes them post-sync', () => {
    const db = freshDb();
    const diffs = computeVersionDiffs(db, [BASE_RECORD], 'test');
    expect(diffs).toHaveLength(1);
    expect(diffs[0].field).toBe('(created)');
    syncSourceRegistry(db, [BASE_RECORD]);
    const n = writeVersionDiffs(db, diffs);
    expect(n).toBe(1);
    const row = db.prepare('SELECT * FROM source_changes WHERE source_id = ?').get('test-source') as { method: string };
    expect(row.method).toBe('test');
    db.close();
  });
});

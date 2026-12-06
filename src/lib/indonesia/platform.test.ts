import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_DIR, REGIONS_FILE, migrateDatabase } from './db';
import { openDatabase } from './node-driver';
import { seedRegions, syncSourceRegistry } from './seed';
import { listSources, platformStats, recordVerification } from './repo';
import { fail, ok } from './api';
import { INDONESIA_CCTV_SOURCES } from '../indonesia-sources';
import type { ProbeResult } from '../indonesia-sources';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  return db;
}

const TABLES = [
  'provinces', 'cities', 'districts', 'organizations', 'cctv_sources',
  'api_endpoints', 'access_classifications', 'source_evidence',
  'discovery_logs', 'verification_logs',
];

describe('schema migrations', () => {
  it('creates every Phase 1 table plus _migrations', () => {
    const db = freshDb();
    const names = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map(r => r.name),
    );
    for (const t of [...TABLES, '_migrations']) expect(names.has(t), t).toBe(true);
    db.close();
  });

  it('seeds the six access classifications', () => {
    const db = freshDb();
    const rows = db.prepare('SELECT id FROM access_classifications ORDER BY id').all() as { id: string }[];
    expect(rows.map(r => r.id)).toEqual([
      'AUTHORIZED_VERIFIED', 'EXPOSED_UNVERIFIED', 'INACTIVE',
      'PUBLIC_VERIFIED', 'RESTRICTED', 'UNKNOWN',
    ]);
    db.close();
  });

  it('is idempotent — re-running applies nothing twice', () => {
    const db = freshDb();
    expect(migrateDatabase(db, MIGRATIONS_DIR)).toEqual([]);
    db.close();
  });
});

describe('geographic seed', () => {
  it('regions JSON exists and covers all 38 provinces', () => {
    expect(existsSync(REGIONS_FILE)).toBe(true);
    const data = JSON.parse(readFileSync(REGIONS_FILE, 'utf8')) as {
      provinces: { id: string; name: string; regencies: unknown[] }[];
    };
    expect(data.provinces).toHaveLength(38);
    const totalRegencies = data.provinces.reduce((n, p) => n + p.regencies.length, 0);
    expect(totalRegencies).toBeGreaterThanOrEqual(500);
  });

  it('seedRegions populates provinces, cities, districts with valid types', () => {
    const db = freshDb();
    const result = seedRegions(db, REGIONS_FILE);
    expect(result.provinces).toBe(38);
    expect(result.cities).toBeGreaterThanOrEqual(500);
    expect(result.districts).toBeGreaterThan(5000);
    const provinces = db.prepare('SELECT COUNT(*) AS n FROM provinces').get() as { n: number };
    expect(provinces.n).toBe(38);
    const badTypes = db.prepare(
      "SELECT COUNT(*) AS n FROM cities WHERE city_type NOT IN ('kabupaten','kota')",
    ).get() as { n: number };
    expect(badTypes.n).toBe(0);
    const dki = db.prepare("SELECT city_type FROM cities WHERE province_id='31' ORDER BY name").all() as { city_type: string }[];
    expect(dki.some(r => r.city_type === 'kota')).toBe(true);
    expect(dki.filter(r => r.city_type === 'kabupaten')).toHaveLength(1);
    db.close();
  });
});

describe('source registry sync', () => {
  it('upserts all registry records with access class and region links', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const result = syncSourceRegistry(db);
    expect(result.sources).toBe(INDONESIA_CCTV_SOURCES.length);

    const sources = listSources(db);
    expect(sources).toHaveLength(INDONESIA_CCTV_SOURCES.length);
    const bali = sources.find(s => s.id === 'bali-satudata')!;
    expect(bali.access_class).toBe('PUBLIC_VERIFIED');
    expect(bali.province).toBe('Bali');
    expect(bali.endpoints.some(e => e.url.includes('balisatudata'))).toBe(true);

    const banyuwangi = sources.find(s => s.id === 'banyuwangi-live-cctv')!;
    expect(banyuwangi.city).toBeTruthy();

    const restricted = sources.find(s => s.id === 'indonesia-national-its-portals')!;
    expect(restricted.access_class).toBe('RESTRICTED');
    expect(restricted.endpoints).toHaveLength(0);
    db.close();
  });

  it('is idempotent across re-syncs', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    syncSourceRegistry(db);
    const before = platformStats(db);
    syncSourceRegistry(db);
    const after = platformStats(db);
    expect(after.sources).toBe(before.sources);
    expect(after.endpoints).toBe(before.endpoints);
    const evidenceCount = db.prepare('SELECT COUNT(*) AS n FROM source_evidence').get() as { n: number };
    expect(evidenceCount.n).toBe(INDONESIA_CCTV_SOURCES.length);
    db.close();
  });
});

describe('verification recording', () => {
  it('recordVerification writes logs and updates statuses', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    syncSourceRegistry(db);
    const result: ProbeResult = {
      id: 'bali-satudata', outcome: 'reachable', reachable: true,
      httpStatus: 200, contentType: 'application/json',
    };
    recordVerification(db, 'bali-satudata', result);
    const src = db.prepare(
      "SELECT verification_status FROM cctv_sources WHERE id='bali-satudata'",
    ).get() as { verification_status: string };
    expect(src.verification_status).toBe('reachable');
    const logs = db.prepare(
      "SELECT outcome, http_status FROM verification_logs WHERE source_id='bali-satudata'",
    ).all() as { outcome: string; http_status: number }[];
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ outcome: 'reachable', http_status: 200 });
    const ep = db.prepare(
      "SELECT verified_status FROM api_endpoints WHERE source_id='bali-satudata' AND kind='index'",
    ).get() as { verified_status: string };
    expect(ep.verified_status).toBe('reachable');
    db.close();
  });

  it('ignores skipped-policy and no-index-url outcomes', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    syncSourceRegistry(db);
    recordVerification(db, 'bali-satudata', { id: 'x', outcome: 'skipped-policy', reachable: false });
    recordVerification(db, 'bali-satudata', { id: 'x', outcome: 'no-index-url', reachable: false });
    const logs = db.prepare('SELECT COUNT(*) AS n FROM verification_logs').get() as { n: number };
    expect(logs.n).toBe(0);
    db.close();
  });
});

describe('platform stats + api envelope', () => {
  it('platformStats reports honest coverage', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    syncSourceRegistry(db);
    const stats = platformStats(db);
    expect(stats.sources).toBe(INDONESIA_CCTV_SOURCES.length);
    expect(stats.regions.provinces).toBe(38);
    expect(stats.regions.cities).toBeGreaterThanOrEqual(500);
    expect(stats.regions.districts).toBeGreaterThan(5000);
    expect(stats.provincesCovered).toContain('Bali');
    expect(stats.byAccess.RESTRICTED).toBeGreaterThanOrEqual(1);
    db.close();
  });

  it('ok/fail produce the standard envelope', () => {
    expect(ok({ a: 1 })).toEqual({ ok: true, data: { a: 1 } });
    expect(ok({ a: 1 }, { page: 1 })).toEqual({ ok: true, data: { a: 1 }, meta: { page: 1 } });
    expect(fail('bad', 'nope')).toEqual({ ok: false, error: { code: 'bad', message: 'nope' } });
  });
});

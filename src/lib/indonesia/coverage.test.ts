import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrateDatabase, REGIONS_FILE } from './db';
import { openDatabase } from './node-driver';
import { seedRegions, syncSourceRegistry } from './seed';
import { coverageMatrix } from './coverage';
import type { CctvSourceRecord } from '../indonesia-sources';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  return db;
}

describe('coverageMatrix', () => {
  it('reports all provinces as gaps before any source is added', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const matrix = coverageMatrix(db);
    expect(matrix.totals.sources).toBe(0);
    expect(matrix.provinces).toHaveLength(0);
    expect(matrix.gapProvinces.length).toBe(38);
    expect(matrix.gapCities.length).toBeGreaterThan(500);
    db.close();
  });

  it('counts a verified public source against its province and city', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const record: CctvSourceRecord = {
      id: 'test-denpasar',
      name: 'Test ATCS Denpasar',
      owner: 'Dinas Perhubungan Kota Denpasar',
      region: 'Kota Denpasar',
      province: 'Bali',
      city: 'Kota Denpasar',
      access: 'PUBLIC_VERIFIED',
      indexUrl: 'https://example.denpasar/',
      evidenceUrl: 'https://example.denpasar/',
      discoveryMethod: 'live-probe',
      discoveredAt: '2026-12-07',
      confidence: 'high',
    };
    syncSourceRegistry(db, [record]);

    const matrix = coverageMatrix(db);
    expect(matrix.totals.sources).toBe(1);
    expect(matrix.totals.verified).toBe(1);
    expect(matrix.totals.unverified).toBe(0);
    expect(matrix.totals.provincesCovered).toBe(1);
    expect(matrix.totals.provincesWithVerified).toBe(1);
    expect(matrix.totals.citiesCovered).toBe(1);
    expect(matrix.totals.citiesWithVerified).toBe(1);

    const bali = matrix.provinces.find(p => p.province === 'Bali');
    expect(bali).toBeDefined();
    expect(bali!.sourceCount).toBe(1);
    expect(bali!.verifiedCount).toBe(1);
    expect(bali!.cities[0].city).toBe('Kota Denpasar');

    const baliGap = matrix.gapProvinces.find(p => p.province === 'Bali');
    expect(baliGap).toBeUndefined();
    const denpasarGap = matrix.gapCities.find(c => c.city === 'Kota Denpasar');
    expect(denpasarGap).toBeUndefined();
    db.close();
  });

  it('counts unverified sources separately from verified', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const record: CctvSourceRecord = {
      id: 'test-unknown',
      name: 'Test Unknown Source',
      region: 'Jawa Barat',
      province: 'Jawa Barat',
      city: 'Kota Bandung',
      access: 'UNKNOWN',
      indexUrl: 'https://unknown.example/',
      evidenceUrl: 'https://unknown.example/',
      discoveryMethod: 'manual',
      discoveredAt: '2026-12-07',
      confidence: 'low',
    };
    syncSourceRegistry(db, [record]);
    const matrix = coverageMatrix(db);
    expect(matrix.totals.verified).toBe(0);
    expect(matrix.totals.unverified).toBe(1);
    expect(matrix.totals.provincesWithVerified).toBe(0);
    db.close();
  });
});

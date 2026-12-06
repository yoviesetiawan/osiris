import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrateDatabase, REGIONS_FILE } from './db';
import { openDatabase } from './node-driver';
import { seedRegions } from './seed';
import {
  dedupeSources,
  ingestResearchSources,
  mapResearchSourceToRecord,
  type ResearchSource,
} from './discovery';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  return db;
}

describe('mapResearchSourceToRecord', () => {
  it('maps a playback-verified source to PUBLIC_VERIFIED with high confidence', () => {
    const s: ResearchSource = {
      id: 'src-denpasar',
      name: 'ATCS Kota Denpasar',
      organization: 'Dinas Perhubungan Kota Denpasar',
      provinceId: 'prov-bali',
      cityId: 'city-denpasar',
      portalUrl: 'https://atcs.denpasarkota.go.id/streaming',
      verificationStatus: 'playback_verified',
      permissionStatus: 'confirmed',
      checkedAt: '2026-10-16T10:00:00.000Z',
      notes: '164 titik CCTV aktif.',
    };
    const r = mapResearchSourceToRecord(s, '2026-10-16');
    expect(r.access).toBe('PUBLIC_VERIFIED');
    expect(r.confidence).toBe('high');
    expect(r.discoveryMethod).toBe('live-probe');
    expect(r.province).toBe('Bali');
    expect(r.city).toBe('Kota Denpasar');
    expect(r.region).toBe('Kota Denpasar');
    expect(r.indexUrl).toBe('https://atcs.denpasarkota.go.id/streaming');
    expect(r.evidenceUrl).toBe('https://atcs.denpasarkota.go.id/streaming');
  });

  it('maps a portal-only pending source to UNKNOWN with low confidence', () => {
    const s: ResearchSource = {
      id: 'src-cirebon',
      name: 'CCTV Cirebon Mata Hatiku',
      organization: 'Diskominfo Pemerintah Kota Cirebon',
      provinceId: 'prov-jabar',
      cityId: 'city-cirebon',
      portalUrl: 'https://cctv.cirebonkota.go.id/',
      verificationStatus: 'portal_only',
      permissionStatus: 'pending',
      checkedAt: '2026-10-16',
    };
    const r = mapResearchSourceToRecord(s);
    expect(r.access).toBe('UNKNOWN');
    expect(r.confidence).toBe('low');
    expect(r.discoveryMethod).toBe('manual');
    expect(r.city).toBe('Kota Cirebon');
    expect(r.indexUrl).toBe('https://cctv.cirebonkota.go.id/');
  });

  it('strips index URLs for RESTRICTED findings', () => {
    const s: ResearchSource = {
      id: 'src-restricted',
      name: 'Internal Command Center',
      provinceId: 'prov-jatim',
      cityId: 'city-surabaya',
      portalUrl: 'https://internal.example.gov/cctv',
      verificationStatus: 'requires_permission',
      permissionStatus: 'restricted',
    };
    const r = mapResearchSourceToRecord(s);
    expect(r.access).toBe('RESTRICTED');
    expect(r.indexUrl).toBeUndefined();
    expect(r.evidenceUrl).toBe('https://internal.example.gov/cctv');
  });

  it('handles national sources', () => {
    const s: ResearchSource = {
      id: 'src-nasional',
      name: 'Jalan Nasional Non-Tol',
      provinceId: 'prov-nasional',
      cityId: 'city-nontol',
      portalUrl: 'https://binamarga.pu.go.id/cctv-non-tol',
      verificationStatus: 'portal_only',
      permissionStatus: 'pending',
    };
    const r = mapResearchSourceToRecord(s);
    expect(r.region).toBe('National');
    expect(r.province).toBeUndefined();
    expect(r.city).toBeUndefined();
  });
});

describe('dedupeSources', () => {
  it('skips sources whose id or URL is already known', () => {
    const records = [
      mapResearchSourceToRecord({ id: 'a', name: 'A', portalUrl: 'https://a.example' }),
      mapResearchSourceToRecord({ id: 'b', name: 'B', portalUrl: 'https://b.example' }),
      mapResearchSourceToRecord({ id: 'c', name: 'C', portalUrl: 'https://a.example' }),
    ];
    const { new: filtered, skipped } = dedupeSources(records, {
      existingIds: new Set(['b']),
      existingUrls: new Set(),
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('a');
    expect(skipped).toContain('b');
    expect(skipped).toContain('c');
  });
});

describe('ingestResearchSources', () => {
  it('inserts a new source with evidence, endpoint and geographic links', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const s: ResearchSource = {
      id: 'src-test-bandung',
      name: 'Test ATCS Bandung',
      organization: 'Dinas Perhubungan Kota Bandung',
      provinceId: 'prov-jabar',
      cityId: 'city-bandung',
      portalUrl: 'https://atcs.example.bandung/',
      verificationStatus: 'portal_only',
      permissionStatus: 'pending',
      checkedAt: '2026-12-07',
    };
    const result = ingestResearchSources(db, [s]);
    expect(result.read).toBe(1);
    expect(result.inserted).toBe(1);
    expect(result.skipped).toBe(0);

    const row = db.prepare("SELECT s.id, p.name AS province, c.name AS city FROM cctv_sources s LEFT JOIN provinces p ON p.id=s.province_id LEFT JOIN cities c ON c.id=s.city_id WHERE s.id='src-test-bandung'").get() as { id: string; province: string; city: string };
    expect(row.province).toBe('Jawa Barat');
    expect(row.city).toBe('Kota Bandung');

    const ep = db.prepare("SELECT url FROM api_endpoints WHERE source_id='src-test-bandung'").get() as { url: string } | undefined;
    expect(ep?.url).toBe('https://atcs.example.bandung/');

    const ev = db.prepare("SELECT kind FROM source_evidence WHERE source_id='src-test-bandung'").get() as { kind: string } | undefined;
    expect(ev?.kind).toBe('manual');

    db.close();
  });

  it('skips duplicate sources when they already exist', () => {
    const db = freshDb();
    seedRegions(db, REGIONS_FILE);
    const s: ResearchSource = {
      id: 'src-dup',
      name: 'Dup Source',
      provinceId: 'prov-bali',
      cityId: 'city-denpasar',
      portalUrl: 'https://dup.example',
      verificationStatus: 'portal_only',
      permissionStatus: 'pending',
    };
    ingestResearchSources(db, [s]);
    const result = ingestResearchSources(db, [s]);
    expect(result.read).toBe(1);
    expect(result.inserted).toBe(0);
    expect(result.skipped).toBe(1);
    db.close();
  });
});

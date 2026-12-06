/**
 * Seeds the CCTV Indonesia database: administrative regions from
 * data/indonesia-regions.json (emsifa/Kemendagri hierarchy) and the CCTV
 * source registry from src/lib/indonesia-sources.ts.
 *
 * Both seeders are idempotent (INSERT OR IGNORE / upsert-by-natural-key) so
 * they are safe to run on every deploy and in tests.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { PlatformDatabase } from './db';
import { INDONESIA_CCTV_SOURCES, type CctvSourceRecord } from '../indonesia-sources';
import { REGIONS_FILE } from './db';

interface RegionsFile {
  provinces: {
    id: string;
    name: string;
    regencies: { id: string; name: string; districts: { id: string; name: string }[] }[];
  }[];
}

export interface SeedResult {
  provinces: number;
  cities: number;
  districts: number;
  sources: number;
  endpoints: number;
  evidence: number;
  organizations: number;
  skipped?: string;
}

function cityType(name: string, provinceId: string): 'kabupaten' | 'kota' {
  // Kemendagri names carry the type prefix ("Kabupaten X" / "Kota X" /
  // "Kota Administrasi X"). Anything unprefixed is only expected inside DKI,
  // where Kepulauan Seribu is the lone kabupaten administrasi.
  if (/^kota\b/i.test(name)) return 'kota';
  if (/^kabupaten\b/i.test(name)) return 'kabupaten';
  if (provinceId === '31') return /kepulauan seribu/i.test(name) ? 'kabupaten' : 'kota';
  return 'kabupaten';
}

/** Normalize a region name for matching: strip "Kota "/"Kabupaten " prefixes. */
function normalizeRegionName(name: string): string {
  return name.replace(/^(kota|kabupaten|kab)\s+/i, '').trim().toLowerCase();
}

export function seedRegions(db: PlatformDatabase, filePath: string = REGIONS_FILE): Pick<SeedResult, 'provinces' | 'cities' | 'districts' | 'skipped'> {
  if (!existsSync(filePath)) {
    return { provinces: 0, cities: 0, districts: 0, skipped: `regions file missing: ${filePath}` };
  }
  const data = JSON.parse(readFileSync(filePath, 'utf8')) as RegionsFile;
  const insProvince = db.prepare('INSERT OR IGNORE INTO provinces (id, name) VALUES (?, ?)');
  const insCity = db.prepare(
    'INSERT OR IGNORE INTO cities (id, province_id, name, city_type) VALUES (?, ?, ?, ?)',
  );
  const insDistrict = db.prepare('INSERT OR IGNORE INTO districts (id, city_id, name) VALUES (?, ?, ?)');
  let cities = 0;
  let districts = 0;
  db.exec('BEGIN');
  try {
    for (const p of data.provinces) {
      insProvince.run(p.id, p.name);
      for (const r of p.regencies) {
        insCity.run(r.id, p.id, r.name, cityType(r.name, p.id));
        cities++;
        for (const d of r.districts) {
          insDistrict.run(d.id, r.id, d.name);
          districts++;
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { provinces: data.provinces.length, cities, districts };
}

const METHOD_TO_EVIDENCE_KIND: Record<CctvSourceRecord['discoveryMethod'], 'documentation' | 'probe' | 'code' | 'manual'> = {
  'official-docs': 'documentation',
  codebase: 'code',
  'live-probe': 'probe',
  aggregator: 'documentation',
  manual: 'manual',
};

/**
 * Upsert every INDONESIA_CCTV_SOURCES record into cctv_sources plus its
 * organization, region links, index endpoint, evidence row, and a discovery
 * log entry. Re-running updates mutable fields but never resets
 * verification_status, so recorded probe results survive re-syncs.
 */
export function syncSourceRegistry(
  db: PlatformDatabase,
  records: readonly CctvSourceRecord[] = INDONESIA_CCTV_SOURCES,
): Pick<SeedResult, 'sources' | 'endpoints' | 'evidence' | 'organizations'> {
  const provinceByName = new Map(
    (db.prepare('SELECT id, name FROM provinces').all() as { id: string; name: string }[])
      .map(p => [normalizeRegionName(p.name), p.id]),
  );
  const cityRows = db.prepare('SELECT id, province_id, name FROM cities').all() as
    { id: string; province_id: string; name: string }[];
  const cityByName = new Map<string, { id: string; province_id: string }[]>();
  const cityByFullName = new Map<string, { id: string; province_id: string }>();
  for (const c of cityRows) {
    const key = normalizeRegionName(c.name);
    const list = cityByName.get(key) ?? [];
    list.push(c);
    cityByName.set(key, list);
    cityByFullName.set(c.name.trim().toLowerCase(), c);
  }

  function resolveProvince(name: string | undefined): string | null {
    if (!name) return null;
    return provinceByName.get(normalizeRegionName(name)) ?? null;
  }

  function resolveCity(
    name: string | undefined,
    provinceId: string | null,
  ): { id: string; province_id: string } | null {
    if (!name) return null;
    const exact = cityByFullName.get(name.trim().toLowerCase());
    if (exact) return exact;
    const list = cityByName.get(normalizeRegionName(name));
    if (!list || list.length === 0) return null;
    if (provinceId) return list.find(c => c.province_id === provinceId) ?? list[0];
    return list[0];
  }

  const upsertOrg = db.prepare(
    'INSERT INTO organizations (name) VALUES (?) ON CONFLICT(name) DO NOTHING',
  );
  const orgId = db.prepare('SELECT id FROM organizations WHERE name = ?');
  const upsertSource = db.prepare(`
    INSERT INTO cctv_sources
      (id, name, organization_id, province_id, city_id, official_website,
       access_class_id, confidence, discovered_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      organization_id = excluded.organization_id,
      province_id = excluded.province_id,
      city_id = excluded.city_id,
      official_website = excluded.official_website,
      access_class_id = excluded.access_class_id,
      confidence = excluded.confidence,
      discovered_at = excluded.discovered_at,
      notes = excluded.notes,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  `);
  const insEndpoint = db.prepare(
    `INSERT OR IGNORE INTO api_endpoints (source_id, url, kind) VALUES (?, ?, 'index')`,
  );
  const insEvidence = db.prepare(
    `INSERT INTO source_evidence (source_id, kind, url, note)
     SELECT ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM source_evidence
       WHERE source_id = ? AND kind = ? AND IFNULL(url, '') = IFNULL(?, '')
     )`,
  );
  const insDiscovery = db.prepare(
    `INSERT INTO discovery_logs (source_id, method, detail, logged_at)
     SELECT ?, ?, 'Registry sync', ?
     WHERE NOT EXISTS (
       SELECT 1 FROM discovery_logs WHERE source_id = ? AND method = ? AND detail = 'Registry sync'
     )`,
  );

  let endpoints = 0;
  let evidence = 0;
  let organizations = 0;
  db.exec('BEGIN');
  try {
    for (const r of records) {
      let org: number | null = null;
      if (r.owner) {
        upsertOrg.run(r.owner);
        org = (orgId.get(r.owner) as { id: number }).id;
        organizations++;
      }
      let provinceId: string | null = null;
      let cityId: string | null = null;
      const regionKey = normalizeRegionName(r.region);
      if (regionKey !== 'national') {
        const regionIsProvince = provinceByName.has(regionKey);
        const provinceName = r.province ?? (regionIsProvince ? r.region : undefined);
        const cityName = r.city ?? (regionIsProvince ? undefined : r.region);
        provinceId = resolveProvince(provinceName);
        const city = resolveCity(cityName, provinceId);
        if (city) {
          provinceId = city.province_id;
          cityId = city.id;
        }
      }
      upsertSource.run(
        r.id, r.name, org, provinceId, cityId,
        r.evidenceUrl ?? null, r.access, r.confidence, r.discoveredAt, r.notes ?? null,
      );
      if (r.indexUrl) {
        insEndpoint.run(r.id, r.indexUrl);
        endpoints++;
      }
      insEvidence.run(r.id, METHOD_TO_EVIDENCE_KIND[r.discoveryMethod], r.evidenceUrl ?? null,
        `Discovery method: ${r.discoveryMethod}; confidence: ${r.confidence}`,
        r.id, METHOD_TO_EVIDENCE_KIND[r.discoveryMethod], r.evidenceUrl ?? null);
      evidence++;
      insDiscovery.run(r.id, r.discoveryMethod, r.discoveredAt, r.id, r.discoveryMethod);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { sources: records.length, endpoints, evidence, organizations };
}

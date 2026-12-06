/**
 * Phase 2 — Nationwide source discovery ingestion.
 *
 * Accepts external research datasets (legacy JSON, hand-written inventories,
 * partner exports) and merges them into the canonical `CctvSourceRecord`
 * shape. Handles slug-based geographic mapping, access-class inference,
 * duplicate detection by source id and URL, and safe database upsert.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { PlatformDatabase } from './db';
import { REGIONS_FILE } from './db';
import { seedRegions, syncSourceRegistry } from './seed';
import type { AccessClass, CctvSourceRecord, Confidence, DiscoveryMethod } from '../indonesia-sources';

export interface ResearchSource {
  id: string;
  name: string;
  organization?: string;
  agency?: string;
  provinceId?: string;
  provinceName?: string;
  cityId?: string;
  city?: string;
  region?: string;
  portalUrl?: string;
  url?: string;
  secondaryUrl?: string;
  evidenceUrl?: string;
  sourceType?: string;
  verificationStatus?: string;
  permissionStatus?: string;
  checkedAt?: string;
  notes?: string;
  description?: string;
  integrationNotes?: string;
  cameraCountEstimate?: number;
}

export interface ResearchFile {
  schemaVersion?: number;
  sourcesCount?: number;
  generatedAt?: string;
  sources?: ResearchSource[];
}

export interface IngestOptions {
  /** If true, overwrite existing source ids. Default false (skip duplicates). */
  upsert?: boolean;
  /** ISO date used when the record lacks a checkedAt timestamp. */
  defaultDiscoveredAt?: string;
  /** Limit how many records are synced per batch. 0 = unlimited. */
  batchSize?: number;
}

export interface IngestResult {
  read: number;
  skipped: number;
  inserted: number;
  updated: number;
  duplicates: string[];
}

const PROVINCE_SLUGS: Record<string, string> = {
  'prov-bali': 'Bali',
  'prov-jabar': 'Jawa Barat',
  'prop-jawa-barat': 'Jawa Barat',
  'prov-jateng': 'Jawa Tengah',
  'prop-jawa-tengah': 'Jawa Tengah',
  'prov-jatim': 'Jawa Timur',
  'prop-jawa-timur': 'Jawa Timur',
  'prov-sumut': 'Sumatera Utara',
  'prop-sumatera-utara': 'Sumatera Utara',
  'prov-sumbar': 'Sumatera Barat',
  'prop-sumatera-barat': 'Sumatera Barat',
  'prov-riau': 'Riau',
  'prop-riau': 'Riau',
  'prov-kepri': 'Kepulauan Riau',
  'prop-kepulauan-riau': 'Kepulauan Riau',
  'prov-jambi': 'Jambi',
  'prop-jambi': 'Jambi',
  'prov-sumsel': 'Sumatera Selatan',
  'prop-sumatera-selatan': 'Sumatera Selatan',
  'prov-lampung': 'Lampung',
  'prop-lampung': 'Lampung',
  'prov-banten': 'Banten',
  'prop-banten': 'Banten',
  'prov-dki': 'DKI Jakarta',
  'prov-dki-jakarta': 'DKI Jakarta',
  'prop-dki-jakarta': 'DKI Jakarta',
  'prov-diy': 'Daerah Istimewa Yogyakarta',
  'prop-diy': 'Daerah Istimewa Yogyakarta',
  'prop-kalimantan-barat': 'Kalimantan Barat',
  'prov-kalbar': 'Kalimantan Barat',
  'prop-kalimantan-timur': 'Kalimantan Timur',
  'prov-kaltim': 'Kalimantan Timur',
  'prop-kalimantan-utara': 'Kalimantan Utara',
  'prov-kalut': 'Kalimantan Utara',
  'prop-kalimantan-selatan': 'Kalimantan Selatan',
  'prov-kalsel': 'Kalimantan Selatan',
  'prop-sulawesi-utara': 'Sulawesi Utara',
  'prov-sulut': 'Sulawesi Utara',
  'prop-sulawesi-selatan': 'Sulawesi Selatan',
  'prov-sulsel': 'Sulawesi Selatan',
  'prop-ntb': 'Nusa Tenggara Barat',
  'prov-ntb': 'Nusa Tenggara Barat',
  'prop-ntt': 'Nusa Tenggara Timur',
  'prov-ntt': 'Nusa Tenggara Timur',
  'prop-aceh': 'Aceh',
  'prov-aceh': 'Aceh',
  'prov-nasional': 'National',
  'prov-jalan-tol': 'National',
  'prop-agregator': 'National',
};

const CITY_SLUGS: Record<string, string> = {
  'city-denpasar': 'Kota Denpasar',
  'city-bandung': 'Kota Bandung',
  'city-bandungkab': 'Kabupaten Bandung',
  'city-kbb': 'Kabupaten Bandung Barat',
  'city-bogorkab': 'Kabupaten Bogor',
  'city-cirebon': 'Kota Cirebon',
  'city-tasikmalaya': 'Kota Tasikmalaya',
  'city-purwakarta': 'Kabupaten Purwakarta',
  'city-banjar': 'Kota Banjar',
  'city-bekasi': 'Kota Bekasi',
  'city-banyumas': 'Kabupaten Banyumas',
  'city-semarang': 'Kota Semarang',
  'city-kediri': 'Kota Kediri',
  'city-trenggalek': 'Kabupaten Trenggalek',
  'city-tulungagung': 'Kabupaten Tulungagung',
  'city-pontianak': 'Kota Pontianak',
  'city-banjarmasin': 'Kota Banjarmasin',
  'city-samarinda': 'Kota Samarinda',
  'city-balikpapan': 'Kota Balikpapan',
  'city-batam': 'Kota Batam',
  'city-bandarlampung': 'Kota Bandar Lampung',
  'city-metro': 'Kota Metro',
  'city-pekanbaru': 'Kota Pekanbaru',
  'city-makassar': 'Kota Makassar',
  'city-manado': 'Kota Manado',
  'city-padang': 'Kota Padang',
  'city-palembang': 'Kota Palembang',
  'city-jambi': 'Kota Jambi',
  'city-medan': 'Kota Medan',
  'city-tangerang': 'Kota Tangerang',
  'city-tangerangkab': 'Kabupaten Tangerang',
  'city-surabaya': 'Kota Surabaya',
  'city-jogja': 'Kota Yogyakarta',
  'city-yogyakarta': 'Kota Yogyakarta',
  'city-malang': 'Kota Malang',
  'city-tuban': 'Kabupaten Tuban',
  'city-jombang': 'Kabupaten Jombang',
  'city-serang': 'Kota Serang',
  'city-nganjuk': 'Kabupaten Nganjuk',
  'city-banda-aceh': 'Kota Banda Aceh',
  'city-jepara': 'Kabupaten Jepara',
  'city-banjarbaru': 'Kota Banjarbaru',
  'city-pemalang': 'Kabupaten Pemalang',
  'city-sukoharjo': 'Kabupaten Sukoharjo',
  'city-bengkalis': 'Kabupaten Bengkalis',
  'city-martapura': 'Kabupaten Banjar',
  'city-magelang': 'Kota Magelang',
  'city-kudus': 'Kabupaten Kudus',
  'city-mojokerto': 'Kabupaten Mojokerto',
  'city-kebumen': 'Kabupaten Kebumen',
  'city-paser': 'Kabupaten Paser',
  'city-garut': 'Kabupaten Garut',
  'city-pekalongan': 'Kota Pekalongan',
  'city-wonosobo': 'Kabupaten Wonosobo',
  'city-situbondo': 'Kabupaten Situbondo',
  'city-mataram': 'Kota Mataram',
  'city-magetan': 'Kabupaten Magetan',
  'city-ende': 'Kabupaten Ende',
  'city-tarakan': 'Kota Tarakan',
  // province/national markers
  'city-jateng-prov': '',
  'city-nontol': '',
  'city-tol': '',
};

function normalizeProvinceSlug(slug: string): string | undefined {
  return PROVINCE_SLUGS[slug.toLowerCase()];
}

function normalizeCitySlug(slug: string): string | undefined {
  const name = CITY_SLUGS[slug.toLowerCase()];
  return name === '' ? undefined : name;
}

function isoDate(input?: string, fallback = new Date().toISOString().slice(0, 10)): string {
  if (!input) return fallback;
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toISOString().slice(0, 10);
}

function inferAccessClass(s: ResearchSource): AccessClass {
  const v = (s.verificationStatus ?? '').toLowerCase();
  const p = (s.permissionStatus ?? '').toLowerCase();
  if (p === 'confirmed' && (v === 'playback_verified' || v === 'playlist_validated')) return 'PUBLIC_VERIFIED';
  if (p === 'restricted' || v === 'requires_permission') return 'RESTRICTED';
  if (v === 'unavailable' || v === 'inactive' || v === 'dead') return 'INACTIVE';
  if (v === 'stream_candidate' || v === 'exposed' || v === 'exposed_unverified') return 'EXPOSED_UNVERIFIED';
  return 'UNKNOWN';
}

function inferConfidence(s: ResearchSource): Confidence {
  const v = (s.verificationStatus ?? '').toLowerCase();
  const p = (s.permissionStatus ?? '').toLowerCase();
  if (p === 'confirmed' && (v === 'playback_verified' || v === 'playlist_validated')) return 'high';
  if (p === 'confirmed') return 'medium';
  if (p === 'restricted' || v === 'requires_permission') return 'medium';
  if (v === 'stream_candidate') return 'low';
  return 'low';
}

function inferDiscoveryMethod(s: ResearchSource): DiscoveryMethod {
  const v = (s.verificationStatus ?? '').toLowerCase();
  if (v === 'playback_verified' || v === 'playlist_validated' || v === 'live') return 'live-probe';
  if ((s.sourceType ?? '').toLowerCase() === 'hls') return 'live-probe';
  return 'manual';
}

function buildNotes(s: ResearchSource): string | undefined {
  const parts: string[] = [];
  if (s.description) parts.push(s.description);
  if (s.integrationNotes) parts.push(s.integrationNotes);
  if (s.notes) parts.push(s.notes);
  if (s.cameraCountEstimate) parts.push(`Estimated cameras: ${s.cameraCountEstimate}`);
  if (s.sourceType) parts.push(`Source type: ${s.sourceType}`);
  if (s.verificationStatus) parts.push(`Verification status: ${s.verificationStatus}`);
  if (s.permissionStatus) parts.push(`Permission status: ${s.permissionStatus}`);
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

function resolveRegion(s: ResearchSource): { province: string | undefined; city: string | undefined; region: string } {
  const province = s.provinceName ?? normalizeProvinceSlug(s.provinceId ?? '');
  const city = s.city ?? normalizeCitySlug(s.cityId ?? '');
  if (province === 'National' || s.provinceId?.toLowerCase() === 'prov-nasional') {
    return { province: undefined, city: undefined, region: 'National' };
  }
  if (city && province) return { province, city, region: city };
  if (province) return { province, city: undefined, region: province };
  if (city) return { province: undefined, city, region: city };
  if (s.region && s.region.toLowerCase() !== 'national') return { province: undefined, city: undefined, region: s.region };
  return { province: undefined, city: undefined, region: 'National' };
}

function resolveUrls(s: ResearchSource, access: AccessClass): { indexUrl?: string; evidenceUrl?: string } {
  const candidates = [s.evidenceUrl, s.portalUrl, s.url, s.secondaryUrl].filter((u): u is string => !!u);
  const evidenceUrl = candidates[0];
  // Only store index URLs for classes the probe policy allows.
  const noIndex: ReadonlySet<AccessClass> = new Set(['RESTRICTED', 'EXPOSED_UNVERIFIED', 'INACTIVE']);
  const indexUrl = noIndex.has(access) ? undefined : (s.portalUrl ?? s.url);
  return { indexUrl, evidenceUrl };
}

export function mapResearchSourceToRecord(
  s: ResearchSource,
  defaultDiscoveredAt = new Date().toISOString().slice(0, 10),
): CctvSourceRecord {
  const access = inferAccessClass(s);
  const { province, city, region } = resolveRegion(s);
  const { indexUrl, evidenceUrl } = resolveUrls(s, access);
  const discoveredAt = isoDate(s.checkedAt, defaultDiscoveredAt);

  const record: CctvSourceRecord = {
    id: s.id,
    name: s.name,
    owner: s.organization ?? s.agency,
    region,
    access,
    indexUrl,
    evidenceUrl,
    discoveryMethod: inferDiscoveryMethod(s),
    discoveredAt,
    confidence: inferConfidence(s),
    notes: buildNotes(s),
  };

  if (province) record.province = province;
  if (city) record.city = city;

  return record;
}

export function loadResearchFile(filePath: string): ResearchSource[] {
  if (!existsSync(filePath)) throw new Error(`Research file not found: ${filePath}`);
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as ResearchFile | ResearchSource[];
  if (Array.isArray(raw)) return raw;
  return raw.sources ?? [];
}

function existingSourceUrls(db: PlatformDatabase): Set<string> {
  const endpoints = (db.prepare('SELECT url FROM api_endpoints WHERE url IS NOT NULL').all() as { url: string }[])
    .map(r => r.url);
  const evidence = (db.prepare('SELECT url FROM source_evidence WHERE url IS NOT NULL').all() as { url: string }[])
    .map(r => r.url);
  return new Set([...endpoints, ...evidence]);
}

export function dedupeSources(
  records: CctvSourceRecord[],
  options: {
    existingIds?: Set<string>;
    existingUrls?: Set<string>;
    onConflict?: 'skip' | 'upsert';
  } = {},
): { new: CctvSourceRecord[]; skipped: string[] } {
  const existingIds = options.existingIds ?? new Set<string>();
  const existingUrls = options.existingUrls ?? new Set<string>();
  const onConflict = options.onConflict ?? 'skip';
  const result: CctvSourceRecord[] = [];
  const skipped: string[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  for (const r of records) {
    const idDup = existingIds.has(r.id) || seenIds.has(r.id);
    const urlDup = (r.indexUrl && (existingUrls.has(r.indexUrl) || seenUrls.has(r.indexUrl))) ||
      (r.evidenceUrl && (existingUrls.has(r.evidenceUrl) || seenUrls.has(r.evidenceUrl)));
    if (idDup && onConflict === 'skip') {
      skipped.push(r.id);
      continue;
    }
    if (urlDup) {
      skipped.push(r.id);
      continue;
    }
    result.push(r);
    seenIds.add(r.id);
    if (r.indexUrl) seenUrls.add(r.indexUrl);
    if (r.evidenceUrl) seenUrls.add(r.evidenceUrl);
  }
  return { new: result, skipped };
}

function ensureRegions(db: PlatformDatabase): void {
  const provinces = (db.prepare('SELECT COUNT(*) AS n FROM provinces').get() as { n: number }).n;
  if (provinces === 0 && existsSync(REGIONS_FILE)) {
    seedRegions(db, REGIONS_FILE);
  }
}

/**
 * Ingest an array of research sources into the platform database.
 * Regions are seeded if the DB is empty. Duplicates are skipped by default.
 */
export function ingestResearchSources(
  db: PlatformDatabase,
  sources: ResearchSource[],
  options: IngestOptions = {},
): IngestResult {
  ensureRegions(db);

  const defaultDate = options.defaultDiscoveredAt ?? new Date().toISOString().slice(0, 10);
  const records = sources.map(s => mapResearchSourceToRecord(s, defaultDate));

  const existingIds = new Set(
    (db.prepare('SELECT id FROM cctv_sources').all() as { id: string }[]).map(r => r.id),
  );
  const existingUrls = existingSourceUrls(db);

  const onConflict = options.upsert ? 'upsert' : 'skip';
  const { new: newRecords, skipped } = dedupeSources(records, { existingIds, existingUrls, onConflict });

  const insertedRecords = options.upsert
    ? newRecords.filter(r => !existingIds.has(r.id))
    : newRecords;
  const updatedRecords = options.upsert
    ? newRecords.filter(r => existingIds.has(r.id))
    : [];

  if (newRecords.length > 0) {
    // syncSourceRegistry treats its input as the canonical registry and upserts
    // by id. When `upsert` is false we have already removed existing ids.
    syncSourceRegistry(db, newRecords);
  }

  const inserted = insertedRecords.length;
  const updated = updatedRecords.length;

  return {
    read: sources.length,
    skipped: skipped.length,
    inserted,
    updated,
    duplicates: skipped,
  };
}

/**
 * Load a research JSON file and ingest it.
 */
export function ingestResearchFile(
  db: PlatformDatabase,
  filePath: string,
  options: IngestOptions = {},
): IngestResult {
  const sources = loadResearchFile(filePath);
  return ingestResearchSources(db, sources, options);
}

export { syncSourceRegistry };

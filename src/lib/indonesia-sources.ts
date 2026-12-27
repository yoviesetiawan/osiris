/**
 * CCTV Indonesia — API source registry, access classification, and safe
 * connectivity probing.
 *
 * Every record answers: what is the source, who appears to own it, where does
 * it operate, how was it discovered, what access class does the evidence
 * support, and when was it last recorded. Reachable is not the same as
 * authorized — `probeCctvSource` refuses to touch RESTRICTED,
 * EXPOSED_UNVERIFIED, or INACTIVE records, and only ever requests documented
 * index/listing endpoints (never stream URLs, never with credentials).
 */

export type AccessClass =
  | 'PUBLIC_VERIFIED'
  | 'AUTHORIZED_VERIFIED'
  | 'RESTRICTED'
  | 'EXPOSED_UNVERIFIED'
  | 'UNKNOWN'
  | 'INACTIVE';

export type DiscoveryMethod =
  | 'official-docs'
  | 'codebase'
  | 'live-probe'
  | 'aggregator'
  | 'manual';

export type Confidence = 'high' | 'medium' | 'low';

export interface CctvSourceRecord {
  /** Stable slug, unique across the registry. */
  id: string;
  /** Human-readable source name. */
  name: string;
  /** Owning institution when known; omitted rather than guessed. */
  owner?: string;
  /** Province, city, or 'National' scope. */
  region: string;
  /** Optional explicit province name for geographic matching. */
  province?: string;
  /** Optional explicit city/regency name for geographic matching. */
  city?: string;
  access: AccessClass;
  /**
   * Machine-readable index/listing endpoint only. Stream URLs, camera
   * playback URLs, and credential-bearing endpoints are never stored here.
   * Must be absent on RESTRICTED / EXPOSED_UNVERIFIED / INACTIVE records.
   */
  indexUrl?: string;
  /** Documentation or reference URL supporting the access classification. */
  evidenceUrl?: string;
  discoveryMethod: DiscoveryMethod;
  /** ISO date (YYYY-MM-DD) the record was discovered or last confirmed. */
  discoveredAt: string;
  confidence: Confidence;
  notes?: string;
}

/** Classes the probe is permitted to touch at all. */
const PROBABLE: ReadonlySet<AccessClass> = new Set([
  'PUBLIC_VERIFIED',
  'AUTHORIZED_VERIFIED',
  'UNKNOWN',
]);

/**
 * Indonesian CCTV / camera-index sources known to this codebase.
 * indexUrl values are limited to endpoints actually observed in the
 * repository (generators, fetchers, generated catalogues, route comments).
 */
export const INDONESIA_CCTV_SOURCES: readonly CctvSourceRecord[] = [
  {
    id: 'bali-satudata',
    name: 'Bali Satu Data — public CCTV index',
    owner: 'Pemerintah Provinsi Bali',
    region: 'Bali',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://balisatudata.baliprov.go.id/api/v1/report-cctv',
    evidenceUrl: 'https://balisatudata.baliprov.go.id',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      'Province-wide public camera index consumed by tools/generate-bali-catalogue.mjs and src/app/api/cctv/bali.ts at runtime with generated fallback.',
  },
  {
    id: 'banyuwangi-live-cctv',
    name: 'Pemkab Banyuwangi live CCTV portal',
    owner: 'Pemerintah Kabupaten Banyuwangi',
    region: 'Banyuwangi',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://live.banyuwangikab.go.id',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      'Public portal lists cameras via its own API; playback sessions are origin-locked behind a SameSite=Strict cookie, so src/app/api/cctv/banyuwangi-stream relays the portal\'s own public session flow server-side for ~336 public cameras.',
  },
  {
    id: 'bpjt-tol-cctv',
    name: 'BPJT / Ditjen Bina Marga toll-road CCTV',
    owner: 'Badan Pengatur Jalan Tol / Kementerian Pekerjaan Umum',
    region: 'National',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://bpjt.pu.go.id/cctv/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      'Public CCTV page for Indonesian toll roads; playlist URLs validated offline into indonesia.generated.ts (BUJT operators incl. Jasa Marga camera.jtd.co.id hosts).',
  },
  {
    id: 'kemenhub-bina-marga-cctv',
    name: 'Kementerian Perhubungan / Ditjen Bina Marga CCTV',
    owner: 'Kementerian Perhubungan RI',
    region: 'National',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://binamarga.pu.go.id',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Public HLS streams on mitradarat-vidstream.kemenhub.go.id referenced from binamarga.pu.go.id play pages; per-playlist CORS/validation applied before inclusion.',
  },
  {
    id: 'badilag-ma-cctv',
    name: 'Ditjen Badilag Mahkamah Agung court CCTV',
    owner: 'Mahkamah Agung RI — Badilag',
    region: 'National',
    access: 'PUBLIC_VERIFIED',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Per-court public play pages on *.cctvbadilag.my.id / *.cctvbadilag2.my.id / cctvstream.badilag.net hosts (catalogue also labels 2 feeds "CCTV Nusantara"); no single index endpoint observed, so indexUrl is intentionally absent.',
  },
  {
    id: 'semarang-livepantau',
    name: 'Pemkot Semarang livepantau CCTV',
    owner: 'Pemerintah Kota Semarang',
    region: 'Semarang',
    access: 'PUBLIC_VERIFIED',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Runtime-validating fetcher in src/app/api/cctv/semarang.ts; exported catalogue treated as stale, so no static indexUrl is recorded here.',
  },
  {
    id: 'opencctv-aggregator',
    name: 'OpenCCTV directory (Indonesia coverage)',
    owner: 'OpenCCTV project (third-party aggregator)',
    region: 'National',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://opencctv.org/api/cameras/markers',
    evidenceUrl: 'https://opencctv.org',
    discoveryMethod: 'aggregator',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      'Aggregator republishes cameras from official operators; per-camera rights remain with originating bodies. Used by src/app/api/cctv/opencctv.ts for the seasia region.',
  },
  {
    id: 'cctvbanyuwangi-24hour-mirror',
    name: 'cctvbanyuwangi.24hour.id — third-party mirror',
    owner: '24hour.id (third-party; republishes Pemkab Banyuwangi catalog)',
    region: 'Banyuwangi',
    access: 'RESTRICTED',
    discoveryMethod: 'aggregator',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Mirror publishes the same camera catalog and snapshot URLs as the official portal, but its /hls/{id}/index.m3u8 endpoints answer 403 even with portal Referer. Metadata finding only — the official portal remains the access path.',
  },
  {
    id: 'dishub-jatim-pelabuhan-boom',
    name: 'Dishub Jatim Pelabuhan Boom Banyuwangi CCTV',
    owner: 'Dinas Perhubungan Provinsi Jawa Timur',
    region: 'Banyuwangi',
    access: 'EXPOSED_UNVERIFIED',
    discoveryMethod: 'manual',
    discoveredAt: '2026-12-06',
    confidence: 'low',
    notes:
      'Official page observed publishing a stream URL containing plaintext credentials. Treated as compromised exposure: not used, not stored, owner verification required before any access.',
  },
  {
    id: 'indonesia-national-its-portals',
    name: 'Indonesian national ITS / city CCTV portals (surveyed)',
    region: 'National',
    access: 'RESTRICTED',
    discoveryMethod: 'manual',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Surveyed via the opencctv.ts source notes: national and municipal portals gate machine-readable camera indexes behind API keys or sessions. Metadata only — never probed, no credentials sought.',
  },
  {
    id: 'src-bandung',
    name: 'ATCS Dishub Kota Bandung',
    owner: 'Dinas Perhubungan Kota Bandung',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://atcs-dishub.bandung.go.id/',
    evidenceUrl: 'https://atcs-dishub.bandung.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal ATCS memuat daftar titik simpang dan live streaming kota Bandung; memerlukan verifikasi tiap feed.',
  },
  {
    id: 'src-cirebon',
    name: 'CCTV Cirebon Mata Hatiku',
    owner: 'Diskominfo Pemerintah Kota Cirebon',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv.cirebonkota.go.id/',
    evidenceUrl: 'https://cctv.cirebonkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Peta titik CCTV kota dengan laporan status aktif/tidak aktif. Integrasi media HLS memerlukan verifikasi endpoint.',
  },
  {
    id: 'src-tasikmalaya',
    name: 'ATCS Kota Tasikmalaya',
    owner: 'Dinas Perhubungan Kota Tasikmalaya',
    region: 'Jawa Barat',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://atcs.tasikmalayakota.go.id/',
    evidenceUrl: 'https://atcs.tasikmalayakota.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 20 playlists/embeds confirmed playable via generated catalogue. Memuat daftar titik jalan kota dan jalan nasional Tasikmalaya. Integrasi langsung memerlukan adapter khusus.',
  },
  {
    id: 'src-kbb',
    name: 'ATCS Dishub Kabupaten Bandung Barat',
    owner: 'Dinas Perhubungan Kabupaten Bandung Barat',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://atcs.bandungbaratkab.go.id/',
    evidenceUrl: 'https://atcs.bandungbaratkab.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal ATCS kabupaten memantau titik kamera jalan raya Bandung Barat.',
  },
  {
    id: 'src-bogorkab',
    name: 'ATCS Dishub Kabupaten Bogor',
    owner: 'Dinas Perhubungan Kabupaten Bogor',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://itscctv-dishub.bogorkab.go.id/',
    evidenceUrl: 'https://itscctv-dishub.bogorkab.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal ITS live CCTV lalu lintas Kabupaten Bogor; status feed perlu diuji berkala.',
  },
  {
    id: 'src-purwakarta',
    name: 'Papais CCTV Kabupaten Purwakarta',
    owner: 'Diskominfo Pemerintah Kabupaten Purwakarta',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv.purwakartakab.go.id/',
    evidenceUrl: 'https://cctv.purwakartakab.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Dashboard peta CCTV kabupaten menampilkan status online/offline kamera simpang Purwakarta.',
  },
  {
    id: 'src-bandungkab',
    name: 'CCTV Dashboard Kabupaten Bandung',
    owner: 'Dinas Perhubungan Kabupaten Bandung',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://dishub.bandungkab.go.id/cctv/',
    evidenceUrl: 'https://dishub.bandungkab.go.id/cctv/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Dashboard grid CCTV Dishub Kabupaten Bandung menampilkan pantauan lalu lintas pemkab.',
  },
  {
    id: 'src-banjar',
    name: 'ATCS Kota Banjar',
    owner: 'Dinas Perhubungan Kota Banjar',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://atcs.banjarkota.go.id/',
    evidenceUrl: 'https://atcs.banjarkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Menyediakan pemantauan kamera simpang dan ruas jalan Kota Banjar.',
  },
  {
    id: 'src-banyumas',
    name: 'ATCS Kabupaten Banyumas',
    owner: 'Dinas Perhubungan Kabupaten Banyumas',
    region: 'Jawa Tengah',
    access: 'RESTRICTED',
    evidenceUrl: 'https://atcs.banyumaskab.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'PERHATIAN KEPATUHAN: Situs ATCS Banyumas secara tegas melarang pengunduhan, penangkapan, proxy, atau scraping rekaman streaming tanpa izin resmi tertulis.',
  },
  {
    id: 'src-semarang',
    name: 'PANTAUSEMAR Peta CCTV Kota Semarang',
    owner: 'Pemerintah Kota Semarang',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    indexUrl: 'https://pantausemar.semarangkota.go.id/',
    evidenceUrl: 'https://pantausemar.semarangkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal peta komprehensif CCTV Kota Semarang mencakup 2.029 kamera dari 7 kategori: lalu lintas, pompa air, genangan, pariwisata, kantor pemerintahan, sungai, dan RT/RW.',
  },
  {
    id: 'src-kediri',
    name: 'Live Streaming ATCS Kota Kediri',
    owner: 'Dinas Perhubungan Kota Kediri',
    region: 'Jawa Timur',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://dishub.kedirikota.go.id/live-streaming-atcs/',
    evidenceUrl: 'https://dishub.kedirikota.go.id/live-streaming-atcs/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 17 playlists/embeds confirmed playable via generated catalogue. Layanan live streaming ATCS resmi pada situs Dinas Perhubungan Kota Kediri.',
  },
  {
    id: 'src-trenggalek',
    name: 'GEOTIK Kabupaten Trenggalek',
    owner: 'Pemerintah Kabupaten Trenggalek',
    region: 'Jawa Timur',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://geotik.trenggalekkab.go.id/',
    evidenceUrl: 'https://geotik.trenggalekkab.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 11 playlists/embeds confirmed playable via generated catalogue. Geoportal kabupaten Trenggalek dengan fitur tab Live Streaming CCTV publik.',
  },
  {
    id: 'src-medan',
    name: 'ITS / ATCS Kota Medan',
    owner: 'Dinas Perhubungan Kota Medan',
    region: 'Sumatera Utara',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://atcsdishub.medan.go.id/',
    evidenceUrl: 'https://atcsdishub.medan.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 86 playlists/embeds confirmed playable via generated catalogue. Portal Intelligent Transportation System Medan; status kamera perlu verifikasi berkala.',
  },
  {
    id: 'src-padang',
    name: 'Stream CCTV Pemerintah Kota Padang',
    owner: 'Diskominfo Pemerintah Kota Padang',
    region: 'Sumatera Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://streamcctv.padang.go.id/',
    evidenceUrl: 'https://streamcctv.padang.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Layanan resmi Stream CCTV Kota Padang terverifikasi melalui katalog layanan resmi pemkot.',
  },
  {
    id: 'src-jambi',
    name: 'CCTV Kota Jambi',
    owner: 'Pemerintah Kota Jambi',
    region: 'Jambi',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv.jambikota.go.id/',
    evidenceUrl: 'https://cctv.jambikota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Menampilkan kamera publik simpang dan tugu utama; CCTV lingkungan RT dibatasi hak aksesnya.',
  },
  {
    id: 'src-palembang',
    name: 'CCTV Kota Palembang',
    owner: 'Dishub & Diskominfo Kota Palembang',
    region: 'Sumatera Selatan',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.palembang.go.id/',
    evidenceUrl: 'https://cctv.palembang.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 15 playlists/embeds confirmed playable via generated catalogue. Peta pemantauan kamera lalu lintas Dishub dan Diskominfo Kota Palembang.',
  },
  {
    id: 'src-bandarlampung',
    name: 'Seribu Wajah Kota Bandar Lampung',
    owner: 'Pemerintah Kota Bandar Lampung',
    region: 'Lampung',
    access: 'UNKNOWN',
    indexUrl: 'https://seribuwajah.bandarlampungkota.go.id/',
    evidenceUrl: 'https://seribuwajah.bandarlampungkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal CCTV kota Bandar Lampung dengan pemetaan lalu lintas dan fasilitas publik.',
  },
  {
    id: 'src-metro',
    name: 'CCTV Kota Metro',
    owner: 'Kesbangpol Pemerintah Kota Metro',
    region: 'Lampung',
    access: 'UNKNOWN',
    indexUrl: 'https://kesbangpol.metrokota.go.id/cctv/',
    evidenceUrl: 'https://kesbangpol.metrokota.go.id/cctv/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman menyertakan contoh script HLS (rstp2hls.metrokota.go.id); endpoint mentah wajib diuji secara aman.',
  },
  {
    id: 'src-bekasi',
    name: 'Pantau Kota Bekasi',
    owner: 'Pemerintah Kota Bekasi',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    indexUrl: 'https://bekasikota.go.id/cctv',
    evidenceUrl: 'https://bekasikota.go.id/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal resmi Kota Bekasi untuk memilih titik CCTV jalan; status pemuatan kamera perlu diverifikasi.',
  },
  {
    id: 'src-tangerangkab',
    name: 'CCTVS Dishub Kabupaten Tangerang',
    owner: 'Dinas Perhubungan Kabupaten Tangerang',
    region: 'Banten',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv-dishub.tangerangkab.go.id/cctv',
    evidenceUrl: 'https://cctv-dishub.tangerangkab.go.id/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Menampilkan titik CCTV lalu lintas jalan raya dan label Live publik mirroring.',
  },
  {
    id: 'src-batam',
    name: 'Matanya Batam',
    owner: 'Diskominfo Kota Batam',
    region: 'Kepulauan Riau',
    access: 'UNKNOWN',
    indexUrl: 'https://matanya.batam.go.id/',
    evidenceUrl: 'https://matanya.batam.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Daftar kamera streaming persimpangan dan landmark Batam; izin penggunaan ulang feed perlu dipastikan.',
  },
  {
    id: 'src-samarinda',
    name: 'Pantau CCTV Samarinda',
    owner: 'Diskominfo Kota Samarinda',
    region: 'Kalimantan Timur',
    access: 'UNKNOWN',
    indexUrl: 'https://samarindakota.go.id/layanan/cctv',
    evidenceUrl: 'https://samarindakota.go.id/layanan/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal memetakan titik CCTV kota Samarinda dengan player yang mengintegrasikan YouTube embed.',
  },
  {
    id: 'src-banjarmasin',
    name: 'ATCS Kota Banjarmasin',
    owner: 'Dinas Perhubungan Kota Banjarmasin',
    region: 'Kalimantan Selatan',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://atcs.banjarmasinkota.go.id/',
    evidenceUrl: 'https://atcs.banjarmasinkota.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      'Validated 2026-12-06: 26 playlists confirmed playable via generated catalogue; upstream recovered since the earlier unavailable reading. Imported into indonesia.generated.ts.',
  },
  {
    id: 'src-binamarga-nontol',
    name: 'CCTV Jalan Non-Tol Ditjen Bina Marga',
    owner: 'Direktorat Jenderal Bina Marga Kementerian PUPR',
    region: 'National',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://binamarga.pu.go.id/cctv-non-tol',
    evidenceUrl: 'https://binamarga.pu.go.id/cctv-non-tol',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Validated 2026-12-06: 11 playlists/embeds confirmed playable via generated catalogue. Portal agregator pemantauan CCTV ruas jalan nasional lintas provinsi di Indonesia.',
  },
  {
    id: 'src-binamarga-tol',
    name: 'CCTV Jalan Tol Ditjen Bina Marga',
    owner: 'Direktorat Jenderal Bina Marga Kementerian PUPR',
    region: 'National',
    access: 'UNKNOWN',
    indexUrl: 'https://binamarga.pu.go.id/contents/cctv_tol',
    evidenceUrl: 'https://binamarga.pu.go.id/contents/cctv_tol',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal agregasi CCTV ruas jalan tol Indonesia oleh BPJT / Ditjen Bina Marga.',
  },
  {
    id: 'src-denpasar-beranda',
    name: 'Beranda ATCS Denpasar',
    owner: 'Dinas Perhubungan Kota Denpasar',
    region: 'Bali',
    access: 'UNKNOWN',
    evidenceUrl: 'https://atcs.denpasarkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Halaman beranda portal ATCS Denpasar menuju daftar kamera dan informasi sistem.',
  },
  {
    id: 'buleleng-satudata',
    name: 'Buleleng Satu Data — CCTV Kabupaten Buleleng',
    owner: 'Pemerintah Kabupaten Buleleng',
    region: 'Bali',
    province: 'Bali',
    city: 'Buleleng',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://satudata.bulelengkab.go.id/cctv',
    evidenceUrl: 'https://satudata.bulelengkab.go.id/cctv',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Peta CCTV resmi Pemkab Buleleng dengan 17 marker MP4 (Shinobi) tertanam di halaman; dikonsumsi oleh src/app/api/cctv/bali.ts dan tools/generate-bali-catalogue.mjs.',
  },
  {
    id: 'tabanan-cctv',
    name: 'CCTV Kabupaten Tabanan',
    owner: 'Pemerintah Kabupaten Tabanan',
    region: 'Bali',
    province: 'Bali',
    city: 'Tabanan',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.tabanankab.go.id/view.php?target=dashboard',
    evidenceUrl: 'https://cctv.tabanankab.go.id/view.php?target=dashboard',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes: 'Dashboard resmi CCTV Tabanan (view.php?target=dashboard); origin saat ini di balik Cloudflare 523 sehingga belum bisa diverifikasi stream-nya.',
  },
  {
    id: 'klungkung-cctv-app',
    name: 'CCTV Kabupaten Klungkung — aplikasi Android',
    owner: 'Pemerintah Kabupaten Klungkung',
    region: 'Bali',
    province: 'Bali',
    city: 'Klungkung',
    access: 'RESTRICTED',
    evidenceUrl: 'https://www.klungkungkab.go.id/cctv',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes: 'Halaman resmi hanya merilis aplikasi Android (com.oxiware.cctvklungkung) untuk pemantauan CCTV; endpoint kamera tidak dipublikasikan di web.',
  },
  {
    id: 'punggul-cctv',
    name: 'CCTV Desa Punggul — pantau CCTV & fasilitas publik',
    owner: 'Pemerintah Desa Punggul, Kecamatan Abiansemal',
    region: 'Bali',
    province: 'Bali',
    city: 'Badung',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.punggul.desa.id/api/map-data',
    evidenceUrl: 'https://cctv.punggul.desa.id/',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-27',
    confidence: 'high',
    notes: 'Portal resmi Pemdes Punggul mempublikasikan 21+ kamera dengan nama, koordinat, status dan hls_url di api/map-data; stream HLS fMP4 di stream.punggul.desa.id terbuka (CORS *, tanpa auth). Dikonsumsi oleh src/app/api/cctv/bali.ts saat runtime. ATCS Badung milik Dishub tidak dipublikasikan sejak 2024 (server vendor pihak ketiga diputus).',
  },
  {
    id: 'jembrana-cctv',
    name: 'CCTV Jembrana — peta kamera publik Diskominfo',
    owner: 'Dinas Komunikasi dan Informatika Kabupaten Jembrana',
    region: 'Bali',
    province: 'Bali',
    city: 'Jembrana',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.jembranakab.go.id/api/cctvs',
    evidenceUrl: 'https://cctv.jembranakab.go.id/',
    discoveryMethod: 'official-docs',
    discoveredAt: '2026-12-27',
    confidence: 'high',
    notes: 'Peta CCTV resmi Diskominfo Jembrana dengan API publik /api/cctvs (nama, koordinat, stream_key). Player go2rtc di api-cctv.jembranakab.go.id/stream.html?src=<key> dapat di-iframe (tanpa X-Frame-Options); HLS internal /hls/* dibatasi ACL. Dikonsumsi oleh src/app/api/cctv/bali.ts; pin menggantikan baris provinsi mati dalam radius 2km.',
  },
  {
    id: 'bali-weather-webcam',
    name: 'Bali Weather Live Webcam — panorama Bukit Jimbaran',
    owner: 'Bali Weather (bali-weather.com)',
    region: 'Bali',
    province: 'Bali',
    city: 'Badung',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://bali-weather.com/webcam/',
    evidenceUrl: 'https://www.youtube.com/@Bali_Weather/live',
    discoveryMethod: 'manual',
    discoveredAt: '2026-12-28',
    confidence: 'medium',
    notes: 'Webcam cuaca komunitas di Bukit Jimbaran (~170 m ASL, Badung) dengan panorama 160° South Bali. Operator meng-embed live_stream?channel=UCjc3XanPPTV1Ar1ec6ElXTg di situsnya sendiri, jadi embed youtube-nocookie diizinkan. Dipasang sebagai pin statis di src/app/api/cctv/bali.ts.',
  },
  {
    id: 'src-padang-katalog',
    name: 'Katalog Layanan Stream CCTV Kota Padang',
    owner: 'Pemerintah Kota Padang',
    region: 'Sumatera Barat',
    access: 'UNKNOWN',
    evidenceUrl: 'https://padang.go.id/layanan/stream-cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Katalog layanan publik resmi Pemkot Padang yang merujuk layanan streaming CCTV.',
  },
  {
    id: 'src-pekanbaru-map',
    name: 'Pekanbaru GeoPortal CCTV Map',
    owner: 'Pemerintah Kota Pekanbaru',
    region: 'Riau',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv-map.pekanbaru.go.id/',
    evidenceUrl: 'https://cctv-map.pekanbaru.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Geoportal peta CCTV lalu lintas Kota Pekanbaru; implementasi akses publik per kamera perlu dipastikan.',
  },
  {
    id: 'src-batam-appinfo',
    name: 'Informasi Aplikasi Matanya Batam',
    owner: 'Diskominfo Kota Batam',
    region: 'Kepulauan Riau',
    access: 'UNKNOWN',
    evidenceUrl: 'https://kominfo.batam.go.id/aplikasidiskominfobatam/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman informasi Diskominfo Batam mengenai aplikasi pemantauan CCTV kota.',
  },
  {
    id: 'src-palembang-dishub',
    name: 'Dinas Perhubungan Kota Palembang',
    owner: 'Dinas Perhubungan Kota Palembang',
    region: 'Sumatera Selatan',
    access: 'UNKNOWN',
    evidenceUrl: 'https://dishub.palembang.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Website resmi Dishub Kota Palembang terkait pengelolaan transportasi dan ATCS.',
  },
  {
    id: 'src-restabandarlampung',
    name: 'Portal CCTV Polresta Bandar Lampung',
    owner: 'Polresta Bandar Lampung',
    region: 'Lampung',
    access: 'RESTRICTED',
    evidenceUrl: 'https://restabandarlampung.lampung.polri.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Portal kepolisian menampilkan CCTV kota; memerlukan konfirmasi izin penayangan di aplikasi pihak ketiga.',
  },
  {
    id: 'src-tangerangkota-atcsinfo',
    name: 'Informasi ATCS Dishub Kota Tangerang',
    owner: 'Dinas Perhubungan Kota Tangerang',
    region: 'Banten',
    access: 'UNKNOWN',
    evidenceUrl: 'https://dishub.tangerangkota.go.id/pengumuman/area-traffic-control-system-atcs',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman pengumuman ATCS; bukan tautan streaming langsung.',
  },
  {
    id: 'src-cirebon-layanan',
    name: 'Layanan CCTV Portal Resmi Kota Cirebon',
    owner: 'Pemerintah Kota Cirebon',
    region: 'Jawa Barat',
    access: 'UNKNOWN',
    evidenceUrl: 'https://cirebonkota.go.id/layanan/cctv-kota-cirebon',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman pengarah layanan pemkot Cirebon menuju portal CCTV.',
  },
  {
    id: 'src-cirebon-palindo',
    name: 'Portal P-SAT Palindo Cirebon',
    owner: 'Palindo (Pihak Ketiga Mitra Dishub Cirebon)',
    region: 'Jawa Barat',
    access: 'RESTRICTED',
    evidenceUrl: 'https://p-sat.palindo.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Platform pihak ketiga penyedia akses CCTV; keberlanjutan akses publik dan izin pakai belum dipastikan.',
  },
  {
    id: 'src-bandungkab-haribesar',
    name: 'Portal Siaga Mudik Kabupaten Bandung',
    owner: 'Dinas Perhubungan Kabupaten Bandung',
    region: 'Jawa Barat',
    access: 'INACTIVE',
    evidenceUrl: 'https://dishub.bandungkab.go.id/haribesar/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal musiman dengan bagian live CCTV, umumnya aktif saat arus mudik/hari besar.',
  },
  {
    id: 'src-semarang-pantaubanjir',
    name: 'CCTV Pantau Banjir Kota Semarang',
    owner: 'Pemerintah Kota Semarang',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    indexUrl: 'https://mail.pantaubanjir.semarangkota.go.id/cctv',
    evidenceUrl: 'https://mail.pantaubanjir.semarangkota.go.id/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Kamera pantau sungai, genangan air, dan rumah pompa Kota Semarang.',
  },
  {
    id: 'src-semarang-lalin',
    name: 'ATCS Dishub Kota Semarang — Pusat Kota',
    owner: 'Dinas Perhubungan Kota Semarang',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    indexUrl: 'https://lalin.dishub.semarangkota.go.id/pusat-kota/',
    evidenceUrl: 'https://lalin.dishub.semarangkota.go.id/pusat-kota/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Kamera pantau arus lalu lintas persimpangan pusat kota Semarang.',
  },
  {
    id: 'src-semarang-broadcast',
    name: 'Broadcast Live Dishub Kota Semarang',
    owner: 'Dinas Perhubungan Kota Semarang',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    evidenceUrl: 'https://dishub.semarangkota.go.id/broadcast-live/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman memuat riwayat referensi endpoint m3u8 hanoman.stream.',
  },
  {
    id: 'src-banyumas-pemkab',
    name: 'CCTV Live Pemkab Banyumas',
    owner: 'Pemerintah Kabupaten Banyumas',
    region: 'Jawa Tengah',
    access: 'RESTRICTED',
    evidenceUrl: 'https://www.banyumaskab.go.id/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Kanal CCTV terpadu Pemkab Banyumas; tunduk pada larangan capture/redistribusi ATCS Banyumas.',
  },
  {
    id: 'src-jateng-gis',
    name: 'GIS Perhubungan Jawa Tengah — CCTV',
    owner: 'Dinas Perhubungan Provinsi Jawa Tengah',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    indexUrl: 'https://gis.perhubungan.jatengprov.go.id/cctv',
    evidenceUrl: 'https://gis.perhubungan.jatengprov.go.id/cctv',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Peta direktori pemantauan CCTV kabupaten/kota di seluruh Jawa Tengah.',
  },
  {
    id: 'src-jogja-cctv',
    name: 'CCTV Kota Yogyakarta',
    owner: 'Pemerintah Kota Yogyakarta',
    region: 'Daerah Istimewa Yogyakarta',
    access: 'UNKNOWN',
    indexUrl: 'https://cctv.jogjakota.go.id/',
    evidenceUrl: 'https://cctv.jogjakota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal CCTV pemkot Yogyakarta; ketersediaan player live publik memerlukan pengujian.',
  },
  {
    id: 'src-surabaya-playstore',
    name: 'Aplikasi SITS CCTV Surabaya (Google Play)',
    owner: 'Dinas Perhubungan Kota Surabaya',
    region: 'Jawa Timur',
    access: 'RESTRICTED',
    evidenceUrl: 'https://play.google.com/store/apps/details?id=com.edishub.sitsdishubsurabaya',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Rujukan aplikasi mobile Android, bukan endpoint streaming web mentah.',
  },
  {
    id: 'src-surabaya-rekamaninfo',
    name: 'Informasi Akses Rekaman CCTV Dishub Surabaya',
    owner: 'Dinas Perhubungan Kota Surabaya',
    region: 'Jawa Timur',
    access: 'RESTRICTED',
    evidenceUrl: 'https://dishub.surabaya.go.id/portal/post/20250829131456',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'PERHATIAN KEPATUHAN: Dishub Surabaya menegaskan rekaman CCTV dilarang direkam ulang atau disebarluaskan.',
  },
  {
    id: 'src-kediri-info',
    name: 'Informasi ATCS Kota Kediri',
    owner: 'Dinas Perhubungan Kota Kediri',
    region: 'Jawa Timur',
    access: 'UNKNOWN',
    evidenceUrl: 'https://dishub.kedirikota.go.id/atcs-area-traffic-control-sytem/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Daftar titik persimpangan bersinyal ATCS di wilayah Kota Kediri.',
  },
  {
    id: 'src-pontianak-berita',
    name: 'Berita Pemkot Pontianak Tambah Titik CCTV',
    owner: 'Pemerintah Kota Pontianak',
    region: 'Kalimantan Barat',
    access: 'UNKNOWN',
    evidenceUrl: 'https://www.pontianak.go.id/pontianak-hari-ini/berita/Dishub-Pontianak-Tambah-Titik-Lokasi-CCTV',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'medium',
    notes: 'Berita resmi rilis Pemkot memuat daftar lengkap 17 tautan YouTube Live simpang jalan.',
  },
  {
    id: 'src-balikpapan-bconnect',
    name: 'B-CONNECT Dishub Kota Balikpapan',
    owner: 'Dinas Perhubungan Kota Balikpapan',
    region: 'Kalimantan Timur',
    access: 'UNKNOWN',
    evidenceUrl: 'https://dishub.balikpapan.go.id/halaman/b-connect-balikpapan-connectivity',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Halaman resmi platform transportasi cerdas Balikpapan Connectivity.',
  },
  {
    id: 'src-manado-portal',
    name: 'Portal Pemerintah Kota Manado',
    owner: 'Pemerintah Kota Manado',
    region: 'Sulawesi Utara',
    access: 'UNKNOWN',
    evidenceUrl: 'https://www.manadokota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal resmi Kota Manado; penelusuran belum menemukan endpoint stream live publik.',
  },
  {
    id: 'src-makassar-portal',
    name: 'Portal Pemerintah Kota Makassar',
    owner: 'Pemerintah Kota Makassar',
    region: 'Sulawesi Selatan',
    access: 'UNKNOWN',
    evidenceUrl: 'https://makassarkota.go.id/',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Portal resmi Makassar; pemantauan CCTV internal keamanan belum dibuka sebagai feed publik.',
  },
  {
    id: 'cand-metro-hls',
    name: 'Kandidat HLS Kota Metro',
    owner: 'Pemerintah Kota Metro Lampung',
    region: 'Lampung',
    access: 'UNKNOWN',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Unverified stream candidate observed: https://rstp2hls.metrokota.go.id/hls/7706111029938412651/index.m3u8. Endpoint mentah yang tercantum pada skrip pemutar halaman CCTV Kesbangpol Metro; wajib diuji playbacknya.',
  },
  {
    id: 'cand-semarang-hanoman',
    name: 'Kandidat HLS Hanoman Semarang',
    owner: 'Dinas Perhubungan Kota Semarang',
    region: 'Jawa Tengah',
    access: 'UNKNOWN',
    discoveryMethod: 'manual',
    discoveredAt: '2026-10-16',
    confidence: 'low',
    notes: 'Unverified stream candidate observed: http://www.lalinsemarang.info:1935/live/hanoman.stream/playlist.m3u8. Endpoint historis protokol HTTP port 1935 non-standar; berisiko mixed-content dan tidak aktif.',
  },
  {
    id: 'src-denpasar',
    name: 'ATCS Kota Denpasar',
    owner: 'Dinas Perhubungan Kota Denpasar',
    region: 'Bali',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://atcs.denpasarkota.go.id/streaming',
    evidenceUrl: 'https://atcs.denpasarkota.go.id/streaming',
    discoveryMethod: 'live-probe',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: '118 playlists validated #EXTM3U + CORS *; imported into indonesia.generated.ts.',
  },
  {
    id: 'src-tulungagung',
    name: 'CCTV Dishub Tulungagung',
    owner: 'Dinas Perhubungan Kabupaten Tulungagung',
    region: 'Jawa Timur',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctvdishub.tulungagung.go.id/',
    evidenceUrl: 'https://cctvdishub.tulungagung.go.id/',
    discoveryMethod: 'live-probe',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: '2 playlists validated #EXTM3U + CORS *; imported into indonesia.generated.ts.',
  },
  {
    id: 'src-pontianak',
    name: 'Kanal Resmi CCTV Dishub Kota Pontianak (YouTube)',
    owner: 'Dinas Perhubungan Kota Pontianak',
    region: 'Kalimantan Barat',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://www.youtube.com/@CCTVDISHUBKOTAPONTIANAK/streams',
    evidenceUrl: 'https://www.youtube.com/@CCTVDISHUBKOTAPONTIANAK/streams',
    discoveryMethod: 'live-probe',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes: 'Official Dishub YouTube live channel; embeds validated in catalogue.',
  },
  {
    id: 'nganjuk-diskominfo-cctv',
    name: 'Diskominfo Kabupaten Nganjuk CCTV',
    owner: 'Dinas Komunikasi dan Informatika Kabupaten Nganjuk',
    region: 'Jawa Timur',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.nganjukkab.go.id/',
    evidenceUrl: 'https://cctv.nganjukkab.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      '235 playlists validated #EXTM3U + CORS * during catalogue build; streams served from wxyz.nganjukkab.go.id. Imported into indonesia.generated.ts.',
  },
  {
    id: 'mataram-atcs-cctv',
    name: 'ATCS Dishub Kota Mataram CCTV',
    owner: 'Dinas Perhubungan Kota Mataram',
    region: 'Nusa Tenggara Barat',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://cctv.mataramkota.go.id/',
    evidenceUrl: 'https://cctv.mataramkota.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      '8 playlists validated #EXTM3U + CORS * during catalogue build; imported into indonesia.generated.ts.',
  },
  {
    id: 'panda-pontianak-cctv',
    name: 'PANDA Pontianak CCTV (Diskominfo Kota Pontianak)',
    owner: 'Dinas Komunikasi dan Informatika Kota Pontianak',
    region: 'Kalimantan Barat',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://embedpanda.pontianak.go.id/',
    evidenceUrl: 'https://embedpanda.pontianak.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    notes:
      '16 official YouTube live embeds validated via embedpanda.pontianak.go.id; imported into indonesia.generated.ts. Distinct from the Dishub YouTube channel (src-pontianak).',
  },
  {
    id: 'kemenhub-uppkb-cekik',
    name: 'Kementerian Perhubungan UPPKB Cekik CCTV',
    owner: 'Kementerian Perhubungan RI — UPPKB Cekik',
    region: 'Bali',
    access: 'PUBLIC_VERIFIED',
    indexUrl: 'https://hubnet.kemenhub.go.id/',
    evidenceUrl: 'https://hubnet.kemenhub.go.id/',
    discoveryMethod: 'codebase',
    discoveredAt: '2026-12-06',
    confidence: 'medium',
    notes:
      'Five official HLS streams on mitradarat-vidstream.kemenhub.go.id (timbangan + arah Gilimanuk/Denpasar) referenced from hubnet.kemenhub.go.id camera pages; upstream intermittently timed out during audit but access is public and unauthenticated.',
  },
];

export type ProbeOutcome =
  | 'reachable'
  | 'unreachable'
  | 'skipped-policy'
  | 'no-index-url';

export interface ProbeResult {
  id: string;
  outcome: ProbeOutcome;
  reachable: boolean;
  httpStatus?: number;
  contentType?: string;
  error?: string;
}

export interface ProbeOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_UA = 'TALOS-SourceVerify/1.0 (+https://osirisai.live)';

/**
 * Safely probe a source's index endpoint.
 *
 * Policy (directive §D): only PUBLIC_VERIFIED, AUTHORIZED_VERIFIED, and
 * UNKNOWN records with an https indexUrl are contacted. RESTRICTED,
 * EXPOSED_UNVERIFIED, and INACTIVE records are skipped without any network
 * call. At most one HEAD and one GET fallback are issued; no Authorization,
 * Cookie, or other credential headers are ever sent; stream URLs are never
 * stored on records so they cannot be probed by accident.
 */
export async function probeCctvSource(
  record: CctvSourceRecord,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const base: ProbeResult = { id: record.id, outcome: 'unreachable', reachable: false };
  if (!PROBABLE.has(record.access)) {
    return { ...base, outcome: 'skipped-policy' };
  }
  if (!record.indexUrl) {
    return { ...base, outcome: 'no-index-url' };
  }
  let url: URL;
  try {
    url = new URL(record.indexUrl);
  } catch {
    return { ...base, error: 'invalid-index-url' };
  }
  if (url.protocol !== 'https:') {
    return { ...base, error: 'non-https-index-url' };
  }

  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = { 'User-Agent': options.userAgent ?? DEFAULT_UA, Accept: 'application/json, text/html' };

  const attempt = async (method: 'HEAD' | 'GET'): Promise<Response> =>
    doFetch(url, {
      method,
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });

  try {
    let res = await attempt('HEAD');
    if (res.status === 405 || res.status === 501) res = await attempt('GET');
    const contentType = res.headers.get('content-type') ?? undefined;
    const reachable = res.status >= 200 && res.status < 400;
    return {
      ...base,
      outcome: reachable ? 'reachable' : 'unreachable',
      reachable,
      httpStatus: res.status,
      contentType,
    };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface SourceSummary {
  total: number;
  byAccess: Record<AccessClass, number>;
  provincesCovered: string[];
  verifiedPublic: number;
}

const ACCESS_CLASSES: readonly AccessClass[] = [
  'PUBLIC_VERIFIED',
  'AUTHORIZED_VERIFIED',
  'RESTRICTED',
  'EXPOSED_UNVERIFIED',
  'UNKNOWN',
  'INACTIVE',
];

/**
 * Honest coverage rollup. `provincesCovered` lists distinct regions that have
 * at least one PUBLIC_VERIFIED or AUTHORIZED_VERIFIED record — metadata-only
 * findings never inflate the map.
 */
export function summarizeSources(
  records: readonly CctvSourceRecord[] = INDONESIA_CCTV_SOURCES,
): SourceSummary {
  const byAccess = Object.fromEntries(ACCESS_CLASSES.map(c => [c, 0])) as Record<AccessClass, number>;
  const verifiedRegions = new Set<string>();
  for (const r of records) {
    byAccess[r.access] += 1;
    if (r.access === 'PUBLIC_VERIFIED' || r.access === 'AUTHORIZED_VERIFIED') {
      verifiedRegions.add(r.region);
    }
  }
  return {
    total: records.length,
    byAccess,
    provincesCovered: [...verifiedRegions].sort(),
    verifiedPublic: byAccess.PUBLIC_VERIFIED + byAccess.AUTHORIZED_VERIFIED,
  };
}

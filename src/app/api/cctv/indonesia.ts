import { INDONESIA_VALIDATED_CAMERAS } from './indonesia.generated';
import { fetchBanyuwangiCameras } from './banyuwangi';
import { fetchBaliCameras } from './bali';
import type { CctvCamera } from './types';

/**
 * TALOS — Indonesian public CCTV cameras.
 *
 * Static because the expensive part already happened offline: the source
 * catalogue was read, every candidate HTTPS playlist was fetched, and only
 * playlists answering #EXTM3U on hosts with browser-usable CORS were kept.
 * Runtime fetching every playlist again would make a viewport over Indonesia
 * wait on thousands of municipal upstreams for no benefit.
 */
const KETAPANG_GILIMANUK_OFFICIAL: CctvCamera[] = [
  {
    id: 'id-kemenhub-gilimanuk-1',
    lat: -8.1622884,
    lng: 114.4371026,
    name: 'CCTV Gilimanuk 1 - Pelabuhan Gilimanuk',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/GLMNKCCTVGILIMANUK1/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://binamarga.pu.go.id/play-hls/102/kemenhub',
    source: 'Kementerian Perhubungan / Ditjen Bina Marga',
  },
  {
    id: 'id-kemenhub-gilimanuk-2',
    lat: -8.1620884,
    lng: 114.4374026,
    name: 'CCTV Gilimanuk 2 - Pelabuhan Gilimanuk',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/GLMNKCCTVGILIMANUK2/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://binamarga.pu.go.id/play-hls/102/kemenhub',
    source: 'Kementerian Perhubungan / Ditjen Bina Marga',
  },
  {
    id: 'id-kemenhub-cekik-timbangan-1-belakang',
    lat: -8.1867984,
    lng: 114.4396424,
    name: 'CCTV UPPKB Cekik - Timbangan 1 Belakang',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/CKITIMBANGAN1BELAKANG/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://hubnet.kemenhub.go.id/backend/api/show-cctv?id=mitra-darat-138',
    source: 'Kementerian Perhubungan / UPPKB Cekik',
  },
  {
    id: 'id-kemenhub-cekik-timbangan-2-depan',
    lat: -8.1871984,
    lng: 114.4400424,
    name: 'CCTV UPPKB Cekik - Timbangan 2 Depan',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/CKITIMBANGAN2DEPAN/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://hubnet.kemenhub.go.id/backend/api/show-cctv?id=uppkb_CKITB133',
    source: 'Kementerian Perhubungan / UPPKB Cekik',
  },
  {
    id: 'id-kemenhub-cekik-timbangan-2-belakang',
    lat: -8.1869984,
    lng: 114.4398424,
    name: 'CCTV UPPKB Cekik - Timbangan 2 Belakang',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/CKITIMBANGAN2BELAKANG/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://hubnet.kemenhub.go.id/backend/api/show-cctv?id=uppkb_CKITB134',
    source: 'Kementerian Perhubungan / UPPKB Cekik',
  },
  {
    id: 'id-kemenhub-cekik-arah-gilimanuk',
    lat: -8.1865984,
    lng: 114.4402424,
    name: 'CCTV UPPKB Cekik - Arah Gilimanuk',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/CKICCTVARAHGILIMANUK/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://hubnet.kemenhub.go.id/backend/api/show-cctv?id=uppkb_CKITB135',
    source: 'Kementerian Perhubungan / UPPKB Cekik',
  },
  {
    id: 'id-kemenhub-cekik-arah-denpasar',
    lat: -8.1873984,
    lng: 114.4394424,
    name: 'CCTV UPPKB Cekik - Arah Denpasar',
    city: 'Gilimanuk',
    country: 'Indonesia',
    stream_url: 'https://mitradarat-vidstream.kemenhub.go.id/stream/CKICCTVARAHDEPASAR/index.m3u8?cookieCheck=1',
    stream_type: 'hls',
    external_url: 'https://hubnet.kemenhub.go.id/backend/api/show-cctv?id=uppkb_CKITB136',
    source: 'Kementerian Perhubungan / UPPKB Cekik',
  },
];

/**
 * Pemkab Banyuwangi's public CCTV catalogue (~336 cameras: ASDP Ketapan
 * ferries, town crossings, tourist sites). Playback sessions are
 * origin-locked behind a SameSite=Strict cookie, so stream_url points at
 * /api/cctv/banyuwangi-stream — a narrow relay that performs the portal's own
 * public session flow server-side. external_url keeps the official viewer
 * one click away. Cameras whose upstream feed is offline simply error in the
 * player until the regency brings them back.
 */
const BANYUWANGI_KETAPANG_VIEWERS: CctvCamera[] = [
  { id: 'bwi-cam-107', lat: -8.1416368, lng: 114.3992375, name: 'ASDP Arah Pintu Masuk Stasiun Ketapan', city: 'Ketapang', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=107&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/107', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-235', lat: -8.1422879, lng: 114.3993847, name: 'ASDP Pintu Masuk Loket', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=235&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/235', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-236', lat: -8.1438026, lng: 114.3997147, name: 'ASDP Arah Utara', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=236&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/236', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-262', lat: -8.1440352, lng: 114.4002258, name: 'ASDP Pintu Dalam', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=262&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/262', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-263', lat: -8.1441498, lng: 114.3999182, name: 'ASDP Pintu Keluar', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=263&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/263', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-237', lat: -8.1443823, lng: 114.3998594, name: 'ASDP Arah Selatan', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=237&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/237', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-225', lat: -8.1341758, lng: 114.3989829, name: 'Jl Lingkar Selatan', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=225&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/225', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-120', lat: -8.151715, lng: 114.3971992, name: 'SIMP3 Farly Utara', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=120&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/120', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-121', lat: -8.151715, lng: 114.3971992, name: 'SIMP3 Farly Selatan', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=121&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/121', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-224', lat: -8.1269451, lng: 114.3975369, name: 'Jl Lingkar Utara', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=224&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/224', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-301', lat: -8.1201528, lng: 114.3983195, name: 'Depan Terminal Sritanjung Selatan', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=301&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/301', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-119', lat: -8.1198448, lng: 114.3984046, name: 'Depan Terminal Sritanjung Utara', city: 'Ketapan', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=119&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/119', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-293', lat: -8.106905, lng: 114.4072398, name: 'Timbangan Watudodol Selatan', city: 'Banyuwangi', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=293&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/293', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-294', lat: -8.1065449, lng: 114.4073563, name: 'Timbangan Watudodol Utara', city: 'Banyuwangi', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=294&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/294', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-297', lat: -8.1774653, lng: 114.3831244, name: 'Double W Klatak Utara', city: 'Banyuwangi', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=297&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/297', source: 'Pemkab Banyuwangi CCTV' },
  { id: 'bwi-cam-298', lat: -8.1781029, lng: 114.3829387, name: 'Double W Klatak Selatan', city: 'Banyuwangi', country: 'Indonesia', stream_url: '/api/cctv/banyuwangi-stream?cam=298&path=index.m3u8', stream_type: 'hls', external_url: 'https://live.banyuwangikab.go.id/cctv/298', source: 'Pemkab Banyuwangi CCTV' },
];

/*
 * Kota Denpasar's ATCS portal hotlink-protects /stream/{id}/ — 403 without
 * the portal's own Referer, and its CORS allowlist is the portal origin — so
 * the catalogue's direct playlists cannot play in a browser. The
 * denpasar-stream relay asks server-side with the referer the portal
 * expects, the same flow its own player uses. Rewritten here rather than in
 * the generated catalogue so regenerating the catalogue keeps working.
 */
const DENPASAR_STREAM = /^https:\/\/atcs\.denpasarkota\.go\.id\/stream\/+([\w-]+)\/index\.m3u8$/i;

export function relayDenpasarStreams(cams: CctvCamera[]): CctvCamera[] {
  return cams.map(cam => {
    const m = cam.stream_url?.match(DENPASAR_STREAM);
    return m ? { ...cam, stream_url: `/api/cctv/denpasar-stream?cam=${m[1]}&path=index.m3u8` } : cam;
  });
}

const INDONESIA_STATIC = relayDenpasarStreams(INDONESIA_VALIDATED_CAMERAS);

/*
 * The ATCS Denpasar portal is a Next.js app whose public viewer calls a
 * public API at /api/v3/pv/*. Its JS bundle ships the x-client-id/secret it
 * uses, so the same headers work server-side. The device list grows over
 * time (panoramic twins, new junctions) beyond the generated catalogue, so
 * cameras missing from the static set are fetched at runtime and get the
 * same relayed stream_url as catalogued ones.
 *
 * About half of the API's is_active devices have no stream up at any time —
 * the MediaMTX upstream answers them 404 or not at all — so every relayed
 * key's playlist is probed before its stream_url survives (see
 * gateDenpasarStreams). A pin whose stream is off stays on the map as a
 * link to the official viewer instead of a preview tile that only reads
 * UPSTREAM OFFLINE.
 */
export const DENPASAR_API_URL = 'https://atcs.denpasarkota.go.id/api/v3/pv';
export const DENPASAR_VIEWER_URL = 'https://atcs.denpasarkota.go.id/streaming';
const DENPASAR_CLIENT_HEADERS = {
  'User-Agent': 'TALOS/1.0 (+https://osirisai.live)',
  'x-client-id': 'a194e6ae-d4dd-4b62-a0ac-388922f09303',
  'x-client-secret': 'f430fde38a031fb657a2a7d6f84644a9aed767a4c22314d4b7c565648acc2396',
  Accept: 'application/json',
};
const DENPASAR_CAM_KEY = /^[A-Z0-9][A-Z0-9-]{0,60}$/i;
const DENPASAR_BOUNDS = { minLat: -8.9, maxLat: -8.5, minLng: 115.0, maxLng: 115.4 };

/** One device row of the public ATCS Denpasar API (only the fields we read). */
export interface DenpasarDeviceRow {
  id_device?: number | string | null;
  id_lokasi?: number | string | null;
  nama?: string | null;
  name_proxy_cam?: string | null;
  is_active?: boolean | null;
}

/** One location row — devices carry id_lokasi, coordinates live here. */
export interface DenpasarLokasiRow {
  id_lokasi?: number | string | null;
  nama_lokasi?: string | null;
  ket_lokasi?: string | null;
  lat_lokasi?: number | string | null;
  lon_lokasi?: number | string | null;
}

/** Rows come back under { data: [...] }. Exported for tests. */
export function readDenpasarRows<T>(body: unknown): T[] {
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as T[]) : [];
}

/** Map one device + its location row to a relayed camera marker. Exported for tests. */
export function mapDenpasarDevice(
  row: DenpasarDeviceRow,
  loc: DenpasarLokasiRow | undefined,
  seenKeys: ReadonlySet<string>,
): CctvCamera[] {
  const id = Number(row?.id_device);
  const key = String(row?.name_proxy_cam ?? '').trim();
  const lat = Number(loc?.lat_lokasi);
  const lng = Number(loc?.lon_lokasi);
  if (!Number.isInteger(id) || id <= 0) return [];
  if (row?.is_active !== true) return [];
  if (!DENPASAR_CAM_KEY.test(key) || seenKeys.has(key)) return [];
  if (!(lat > DENPASAR_BOUNDS.minLat && lat < DENPASAR_BOUNDS.maxLat && lng > DENPASAR_BOUNDS.minLng && lng < DENPASAR_BOUNDS.maxLng)) return [];
  const name = String(row?.nama ?? loc?.nama_lokasi ?? '').replace(/\s+/g, ' ').trim() || `ATCS Denpasar ${id}`;
  return [{
    id: `dps-atcs-${id}`,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    name,
    city: 'Denpasar',
    country: 'Indonesia',
    stream_url: `/api/cctv/denpasar-stream?cam=${key}&path=index.m3u8`,
    stream_type: 'hls',
    external_url: DENPASAR_VIEWER_URL,
    source: 'ATCS Kota Denpasar (Dishub Denpasar)',
  }];
}

async function fetchDenpasarApi(path: string): Promise<unknown[]> {
  const get = async (page: number) => {
    const res = await fetch(`${DENPASAR_API_URL}/${path}?page=${page}`, { headers: DENPASAR_CLIENT_HEADERS, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`ATCS Denpasar ${path} HTTP ${res.status}`);
    return res.json();
  };
  const first = await get(1);
  const rows = readDenpasarRows(first);
  const pages = Math.min(Math.max(Number((first as { meta?: { pages?: number } })?.meta?.pages) || 1, 1), 12);
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => get(i + 2).catch(() => null)));
  for (const body of rest) rows.push(...readDenpasarRows(body));
  return rows;
}

/** True when the upstream MediaMTX serves this key's master playlist. Exported for tests. */
export async function denpasarUpstreamPlays(key: string): Promise<boolean> {
  try {
    const res = await fetch(`https://atcs.denpasarkota.go.id/stream/${key}/index.m3u8`, {
      headers: { 'User-Agent': DENPASAR_CLIENT_HEADERS['User-Agent'], Referer: DENPASAR_VIEWER_URL },
      signal: AbortSignal.timeout(6000),
    });
    return res.ok && (await res.text()).startsWith('#EXTM3U');
  } catch {
    return false;
  }
}

/** Extra ATCS Denpasar cameras the generated catalogue does not list yet. */
async function fetchDenpasarExtraCameras(): Promise<CctvCamera[]> {
  try {
    const [devices, lokasi] = await Promise.all([fetchDenpasarApi('device'), fetchDenpasarApi('lokasi')]);
    const locById = new Map((lokasi as DenpasarLokasiRow[]).map(l => [Number(l?.id_lokasi), l]));
    const seenKeys = new Set(
      INDONESIA_STATIC
        .map(c => c.stream_url?.match(/denpasar-stream\?cam=([\w-]+)/i)?.[1])
        .filter((k): k is string => !!k),
    );
    return (devices as DenpasarDeviceRow[]).flatMap(d => mapDenpasarDevice(d, locById.get(Number(d?.id_lokasi)), seenKeys));
  } catch (e) {
    console.warn('[TALOS] ATCS Denpasar public API unavailable — static catalogue only:', e instanceof Error ? e.message : e);
    return [];
  }
}

/** Every camera pointing at the Denpasar relay whose upstream answers its playlist keeps its stream. */
async function gateDenpasarStreams(cams: CctvCamera[]): Promise<void> {
  const queue = cams.filter(c => c.stream_url?.includes('denpasar-stream'));
  await Promise.all(Array.from({ length: Math.min(16, queue.length) }, async () => {
    for (let cam = queue.shift(); cam; cam = queue.shift()) {
      const key = cam.stream_url?.match(/cam=([\w-]+)/)?.[1];
      if (!key || !(await denpasarUpstreamPlays(key))) {
        delete cam.stream_url;
        delete cam.stream_type;
      }
    }
  }));
}

export async function fetchIndonesiaCameras(): Promise<CctvCamera[]> {
  const [live, bali, denpasar] = await Promise.all([
    fetchBanyuwangiCameras().catch(() => [] as CctvCamera[]),
    fetchBaliCameras().catch(() => [] as CctvCamera[]),
    fetchDenpasarExtraCameras(),
  ]);
  const seen = new Set(live.map(c => c.id));
  const fallback = BANYUWANGI_KETAPANG_VIEWERS.filter(c => !seen.has(c.id));
  const existing = new Set(INDONESIA_STATIC.map(c => c.id));
  const baliNew = bali.filter(c => !existing.has(c.id));
  const denpasarNew = denpasar.filter(c => !existing.has(c.id));
  const cams = [...INDONESIA_STATIC, ...KETAPANG_GILIMANUK_OFFICIAL, ...fallback, ...live, ...baliNew, ...denpasarNew];
  await gateDenpasarStreams(cams);
  return cams;
}

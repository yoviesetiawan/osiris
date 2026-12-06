import { stealthFetch } from '@/lib/stealthFetch';
import { type CctvCamera } from './types';
import { HCMC_CAMID_POS, HCMC_WINDY_IDS, HCMC_POS_KEYS } from './hcmc-cameras';
export { HCMC_WINDY_IDS, HCMC_POS_KEYS };

/**
 * OSIRIS — Ho Chi Minh City's own traffic cameras (Sở Giao thông Vận tải
 * TP.HCM, giaothong.hochiminhcity.gov.vn).
 *
 * The portal stores its ~680-camera index in a legacy AjaxPro backend:
 * `FolderAjax.SearchQuery` against '/root/vdms/tangthu/data/layerdata/camera'
 * returns Ajax.Web.DataTable literals, one row per published camera carrying
 * CamId — and that is all a working feed needs, because every camera's live
 * frame is served at:
 *
 *   GET /render/ImageHandler.ashx?Id={CamId}   → image/jpeg, refreshed
 *   server-side every few seconds (measured: new bytes within ~25 s, versus
 *   the ~2.5-minute cadence of the windy-providers snapshots OpenCCTV
 *   republishes for these same cameras).
 *
 * The index does not carry geometry (Location comes back null), so positions
 * are joined offline in hcmc-cameras.ts — now sourced from the operator's own
 * TTGT platform camera API at api.notis.vn/v4 (the backend of the official
 * TTGT app, package com.fts.notis, FPT Technology Solutions), which returns
 * authoritative GeoJSON loc for 707 cameras, merged with the windy-derived
 * positions for the three ids it lacks.
 *
 * api.notis.vn/v4/cameras?lat=&lng= (and /cameras/bybbox) is a public,
 * unauthenticated JSON index — same Mongo _id namespace as the DoT CamId —
 * also serving per-camera snapshots at /v4/cameras/{_id}/snapshot. If the
 * legacy AjaxPro index fails, the same fetcher emits cameras straight from
 * the notis index instead.
 *
 * The index still advertises VideoUrl on ~69 cameras under two schemes —
 * camera.thongtingiaothong.vn/s/{CamId}/index.m3u8 (34 cams) and
 * 125.234.114.126:11984/api/stream.m3u8?src={name}&mp4 (33 cams) — but every
 * stream route 404s or times out, including on the operator's own site
 * (public/global.js embeds VideoUrl verbatim, so DoT video is dead there
 * too). The domain itself is alive: a maintained Express API at /api/
 * (fresh LE cert 2026-11) whose routes are undocumented — likely the video
 * backend's successor, still gated. So every camera is emitted as a
 * snapshot feed; there is no public video upstream to point at today.
 */

const ORIGIN = 'https://giaothong.hochiminhcity.gov.vn';
const AJAX = `${ORIGIN}/ajaxpro/VDMS.Web.Library.AJAX.FolderAjax,VDMS.Web.Library.ashx`;
const CAM_PATH = '/root/vdms/tangthu/data/layerdata/camera';
const RETURN_FIELDS = [
  'DisplayName', 'CamId', 'Code', 'SnapshotUrl', 'CamType', 'Disctrict',
  'Publish', 'ManagementUnit', 'CamStatus', 'VideoUrl', 'VideoStreaming',
];
const FILTER = ['Publish:true AND CamStatus:UP'];

interface AjaxRow { [k: string]: string | null }

/**
 * The response is JSON up to the first `new Ajax.Web.DataTable(cols, rows)`
 * constructor embedded inside it. Extracts each table's two array arguments
 * by scanning balanced brackets while honouring string literals, then parses
 * the whole argument list as one JSON array.
 */
/** Rows of a DataTable as objects keyed by its column spec. */
export function tableRows(body: string): AjaxRow[] {
  const out: AjaxRow[] = [];
  const tag = 'new Ajax.Web.DataTable(';
  let i = 0;
  for (;;) {
    i = body.indexOf(tag, i);
    if (i < 0) break;
    const start = i + tag.length;
    let depth = 1, k = start, inStr = false, esc = false;
    while (k < body.length && depth > 0) {
      const c = body[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '[' || c === '(') depth++;
      else if (c === ']' || c === ')') depth--;
      k++;
    }
    try {
      const args = JSON.parse(`[${body.slice(start, k - 1)}]`);
      const cols: string[] = (args[0] as string[][]).map(c => c[0]);
      for (const r of args[1] as string[][]) {
        const row: AjaxRow = {};
        cols.forEach((col, j) => { row[col] = r[j] ?? null; });
        if (row.DisplayName && row.DisplayName !== 'Tên camera') out.push(row);
      }
    } catch { /* skip malformed table */ }
    i = k;
  }
  return out;
}

/** Anonymous session cookie the AjaxPro layer wants before answering. */
async function sessionCookies(): Promise<string> {
  const res = await stealthFetch(`${ORIGIN}/`, {
    signal: AbortSignal.timeout(20000),
    headers: { Accept: 'text/html' },
  });
  const set = typeof (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
    ? (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
    : [];
  return set.map(c => c.split(';')[0]).join('; ');
}

const NOTIS_API = 'https://api.notis.vn/v4';

interface NotisCamera {
  _id: string;
  id?: string;
  name?: string;
  dist?: string;
  loc?: { coordinates?: [number, number] };
  liveviewUrl?: string;
}

const NOTIS_ID = /^[0-9a-f]{24}$/;

/** One notis record -> catalogue camera (its GeoJSON loc is authoritative). */
export function mapNotisCamera(c: NotisCamera): CctvCamera | null {
  if (!c._id || !NOTIS_ID.test(c._id)) return null;
  const [lng, lat] = c.loc?.coordinates ?? [];
  if (!lat || !lng || lat < 8 || lat > 24 || lng < 100 || lng > 112) return null;
  return {
    id: `hcmc-${c._id}`,
    lat, lng,
    name: (c.name || '').trim() || 'Camera',
    city: c.dist && !c.dist.startsWith('Quận') && !c.dist.startsWith('Huyện') && !c.dist.startsWith('Phường')
      ? c.dist : 'Ho Chi Minh City',
    country: 'Vietnam',
    feed_url: `/api/cctv/hcmc-stream?id=${c._id}`,
    external_url: 'https://giaothong.hochiminhcity.gov.vn/',
    source: 'HCMC DoT — Trung tâm Quản lý Giao thông',
  };
}

/** The official TTGT app's own index — public JSON, authoritative coords. */
async function fetchNotisCameras(): Promise<CctvCamera[]> {
  const res = await stealthFetch(
    `${NOTIS_API}/cameras/bybbox?lat1=9.9&lng1=105.9&lat2=11.4&lng2=107.4`,
    { signal: AbortSignal.timeout(30000) },
  );
  if (!res.ok) throw new Error(`notis cameras HTTP ${res.status}`);
  const rows = (await res.json()) as NotisCamera[];
  const seen = new Set<string>();
  const cams = rows.map(mapNotisCamera).filter((c): c is CctvCamera =>
    !!c && !seen.has(c.id) && (seen.add(c.id), true));
  console.log(`[OSIRIS] Ho Chi Minh City — TTGT notis index: ${cams.length} cameras`);
  return cams;
}

export async function fetchHcmcCameras(): Promise<CctvCamera[]> {
  const cookie = await sessionCookies();

  const res = await stealthFetch(AJAX, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-AjaxPro-Method': 'SearchQuery',
      Referer: `${ORIGIN}/`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({
      path: CAM_PATH,
      isInTree: false,
      searchKey: '',
      layer: ['CAMERA'],
      detail: false,
      page: 1,
      limit: 3000,
      filterQuery: FILTER,
      sortby: { SortInfo: [{ Field: 'ModifiedDate', Direction: 1 }] },
      returnFields: RETURN_FIELDS,
    }),
  });
  if (!res.ok) {
    console.warn(`[OSIRIS] HCMC SearchQuery HTTP ${res.status} — falling back to notis index`);
    return fetchNotisCameras();
  }

  const rows = tableRows(await res.text());
  const cams: CctvCamera[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const camId = (r.CamId || '').trim();
    if (!camId || seen.has(camId)) continue;
    const pos = HCMC_CAMID_POS[camId];
    if (!pos) continue; // no verified position — never pin a guessed camera
    seen.add(camId);
    cams.push({
      id: `hcmc-${camId}`,
      lat: pos.lat,
      lng: pos.lng,
      name: (r.DisplayName || '').trim() || 'Camera',
      city: 'Ho Chi Minh City',
      country: 'Vietnam',
      feed_url: `/api/cctv/hcmc-stream?id=${camId}`,
      external_url: `${ORIGIN}/`,
      source: 'HCMC DoT — Trung tâm Quản lý Giao thông',
    });
  }
  /* The notis index carries a few published cams the AjaxPro index lacks —
     merge them on the same id namespace so nothing the operator publishes
     is left unpinned. Failure is non-fatal: the AjaxPro set still stands. */
  try {
    let added = 0;
    for (const c of await fetchNotisCameras()) {
      const camId = c.id.replace('hcmc-', '');
      if (seen.has(camId)) continue;
      seen.add(camId); cams.push(c); added++;
    }
    if (added) console.log(`[OSIRIS] HCMC — merged ${added} notis-only cameras`);
  } catch { /* notis offline — AjaxPro set is already complete */ }

  console.log(`[OSIRIS] Ho Chi Minh City — official DoT cameras: ${cams.length} of ${rows.length} indexed`);
  return cams;
}

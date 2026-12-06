import { stealthFetch } from '@/lib/stealthFetch';
import { type CctvCamera } from './types';

/**
 * OSIRIS — Gia Lai province traffic cameras (Sở Giao thông Vận tải Gia Lai,
 * ttgt.gialai.gov.vn — covering the merged Bình Định/Quy Nhơn area).
 *
 * Same FPT-built TTGT platform as HCMC's api.notis.vn: the tenant config at
 * icity.paas.ttgt.vn/tenants points the ttgt-binhdinh app's url-api-camera
 * here. The index endpoint GET /api/cameras?lat=&lng= returns all 65
 * published cameras (proximity sort; bbox route is not implemented) with
 * authoritative GeoJSON loc, and every record carries a liveviewUrl:
 *
 *   GET /api/cameras/{_id}/snapshot → image/jpeg 1280×720, fresh frames,
 *   no auth (verified 2026-12-07).
 *
 * Same 24-hex Mongo _id namespace as the HCMC DoT CamId, so the frames go
 * through the hcmc-stream relay with src=gialai.
 */

const ORIGIN = 'https://ttgt.gialai.gov.vn';
const CAM_ID = /^[0-9a-f]{24}$/;

interface GialaiCamera {
  _id: string;
  id?: string;
  name?: string;
  dist?: string;
  loc?: { coordinates?: [number, number] };
  liveviewUrl?: string;
}

export async function fetchGialaiCameras(): Promise<CctvCamera[]> {
  // Any lat/lng inside the province returns the full published list.
  const res = await stealthFetch(`${ORIGIN}/api/cameras?lat=13.77&lng=109.22`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Gia Lai cameras HTTP ${res.status}`);

  const rows = (await res.json()) as GialaiCamera[];
  const seen = new Set<string>();
  const cams: CctvCamera[] = [];
  for (const c of rows) {
    if (!c._id || !CAM_ID.test(c._id) || seen.has(c._id)) continue;
    const [lng, lat] = c.loc?.coordinates ?? [];
    // Province bounds — never pin a guessed or out-of-region camera.
    if (!lat || !lng || lat < 12.5 || lat > 14.8 || lng < 107.5 || lng > 110.2) continue;
    seen.add(c._id);
    cams.push({
      id: `gialai-${c._id}`,
      lat, lng,
      name: (c.name || '').trim() || 'Camera',
      city: c.dist?.trim() || 'Gia Lai',
      country: 'Vietnam',
      feed_url: `/api/cctv/hcmc-stream?id=${c._id}&src=gialai`,
      external_url: `${ORIGIN}/`,
      source: 'Gia Lai DoT — TTGT',
    });
  }
  console.log(`[OSIRIS] Gia Lai — official DoT cameras: ${cams.length} of ${rows.length} indexed`);
  return cams;
}

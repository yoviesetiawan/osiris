/**
 * OSIRIS — Austria CCTV Cameras (ASFINAG via BayernInfo)
 *
 * The original upstream — odo.asfinag.at — went offline in 2025 and no
 * replacement endpoint was published. ASFINAG still shares its full webcam
 * catalogue with BayernInfo (Bavaria's official traffic portal, operated by
 * BayernInfo GmbH for the Bavarian state), which serves it keyless at
 * map.bayerninfo.de/cam/listOfWebcamsV3.json. Camera stills resolve through
 * the same host under /cam/{url}, e.g. /cam/asfinag/A001_155,750_0_00003978.
 *
 * The document is one nested tree: top-level `groups` carry a `country`
 * code, and each Austrian group holds per-road `groups` whose `webcams`
 * entries carry lat/lon plus the image path fragment.
 */

import type { CctvCamera } from './types';
import { stealthFetch } from '@/lib/stealthFetch';

const BAYERNINFO_WEBCAMS_URL = 'https://map.bayerninfo.de/cam/listOfWebcamsV3.json';
const BAYERNINFO_IMAGE_BASE = 'https://map.bayerninfo.de/cam/';
const ASFINAG_CACHE_TTL_MS = 60 * 60 * 1000;

interface BayernInfoWebcam {
  id?: number;
  lat?: number;
  lon?: number;
  url?: string;
  route?: string;
  location?: string;
  direction?: string;
}

interface BayernInfoRoadGroup {
  title_de?: string | null;
  title_en?: string | null;
  webcams?: BayernInfoWebcam[];
  /** Country groups nest one level deeper: { country: 'AT', groups: [...] }. */
  country?: string;
  groups?: BayernInfoRoadGroup[];
}

interface BayernInfoResponse {
  groups?: BayernInfoRoadGroup[];
}

let cachedCameras: CctvCamera[] | null = null;
let cacheExpiresAt = 0;
let pendingFetch: Promise<CctvCamera[]> | null = null;

function toCamera(cam: BayernInfoWebcam, road: string): CctvCamera | null {
  if (!cam.url || typeof cam.lat !== 'number' || typeof cam.lon !== 'number') {
    return null;
  }

  const place = [cam.route, cam.location].filter(Boolean).join(' ').trim();
  const direction = cam.direction ? ` → ${cam.direction}` : '';

  return {
    id: `asfinag-${cam.id ?? cam.url}`,
    lat: cam.lat,
    lng: cam.lon,
    name: `${road ? `${road} ` : ''}${place || 'ASFINAG Webcam'}${direction}`.trim(),
    city: 'Austria',
    country: 'Austria',
    feed_url: `${BAYERNINFO_IMAGE_BASE}${cam.url}`,
    source: 'ASFINAG',
  };
}

async function fetchFreshAsfinagCameras(): Promise<CctvCamera[]> {
  try {
    const res = await stealthFetch(BAYERNINFO_WEBCAMS_URL, {
      signal: AbortSignal.timeout(15000),
      headers: { 'Accept': 'application/json' },
    });
    if (!res.ok) return [];

    const data: BayernInfoResponse = await res.json();
    const cams: CctvCamera[] = [];

    // Groups nest: continental wrapper → country group (country: 'AT') →
    // per-road group → webcams. Collect webcams under any AT-flagged branch.
    const collect = (node: BayernInfoRoadGroup, inAustria: boolean): void => {
      const austrian = inAustria || node.country === 'AT';
      if (austrian) {
        for (const wc of node.webcams ?? []) {
          const cam = toCamera(wc, node.title_de ?? node.title_en ?? '');
          if (cam) cams.push(cam);
        }
      }
      for (const child of node.groups ?? []) collect(child, austrian);
    };
    for (const top of data.groups ?? []) collect(top, false);

    return cams;
  } catch {
    return [];
  }
}

export async function fetchAsfinagCameras(): Promise<CctvCamera[]> {
  const now = Date.now();
  if (cachedCameras && now < cacheExpiresAt) {
    return cachedCameras;
  }

  if (!pendingFetch) {
    pendingFetch = fetchFreshAsfinagCameras()
      .then((cameras) => {
        if (cameras.length > 0) {
          cachedCameras = cameras;
          cacheExpiresAt = Date.now() + ASFINAG_CACHE_TTL_MS;
        }

        return cachedCameras ?? cameras;
      })
      .finally(() => {
        pendingFetch = null;
      });
  }

  return pendingFetch;
}

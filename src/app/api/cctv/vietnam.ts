import { type CctvCamera } from './types';

/**
 * OSIRIS — Vietnam live traffic TV channels (VOV Giao thông, Đài Tiếng nói
 * Việt Nam — Voice of Vietnam national broadcaster).
 *
 * Independent upstream of the DoT index: VOV GT operates its own camera
 * network ("hàng trăm camera trực tiếp tại Hà Nội và TP HCM" — launch of the
 * VOV traffic-map app, Feb 2014) and broadcasts the camera grids as
 * continuous TV channels over public HLS:
 *
 *   https://play.vovgiaothong.vn/live/{channel}/playlist.m3u8
 *     → variant redirect to a signed 100ycdn.com URL (fresh per request —
 *       the player resolves it itself; the canonical playlist URL is stable)
 *
 * Verified live (2026-12): master playlist 200, media playlist advancing
 * (~2 s segments), .ts payloads serve 200 video/MP2T.
 *
 * These are broadcast channels that cycle through live intersection
 * cameras — real moving video, unlike the DoT portal which publishes
 * still frames only (its video hosts were decommissioned).
 *
 * Probed and rejected this round:
 *   - UdriveX (com.freeapp.camtraffic.traffic_cam) — rich private API at
 *     api.udrivex.com (/api/hls/list, /api/hls/forward-cameras) but every
 *     endpoint 403s without an app-issued X-API-KEY. PRIVATE_AUTH_REQUIRED.
 *   - GiamSat24 (com.giamsat24.app) — backend giamsat24.com:30118/camapi
 *     404s all paths; stream relay 103.120.242.115:3000 unreachable.
 *   - Genius cameragiaothong — WebView wrapper of the DoT site, no feed.
 *   - api.thongtingiaothong.vn — DNS resolves (210.245.115.165), host dead.
 *   - camera.thongtingiaothong.vn (125.234.133.4) — Express API alive but
 *     snapshot-only: /api/snapshot/{id} serves JPEG; no video route exists
 *     (stream.m3u8, /s/{id}/index.m3u8, /api/{stream,video,hls}/ all 404).
 *   - TTGT platform video: 52 notis records still advertise videoUrl/
 *     streamingUrl, all pointing at decommissioned hosts
 *     (125.234.114.126:11984 TCP timeout; 125.234.133.4:1984/11984 dead).
 *     The TTGT APK's data model marks camera playback `isStreamingImages`
 *     — "live view" is snapshot polling by design, ExoPlayer only plays
 *     the legacy videoUrl field when a record carries one.
 *   - api.metrohcm.ttgt.vn (APK-referenced transit API) — unreachable.
 *   - VETC (vetc.com.vn) — toll-operator site, no public camera section.
 */

const PLAY = 'https://play.vovgiaothong.vn/live';

const CAMS: CctvCamera[] = [
  {
    id: 'vn-vov-gthcm',
    lat: 10.7769, lng: 106.7009,
    name: 'VOV Giao thông — TP.HCM live traffic TV',
    city: 'Ho Chi Minh City',
    country: 'Vietnam',
    stream_url: `${PLAY}/gthcm3/playlist.m3u8`,
    stream_type: 'hls',
    external_url: 'https://vovgiaothong.vn/video/',
    source: 'VOV Giao thông (live HLS)',
  },
  {
    id: 'vn-vov-gthn',
    lat: 21.0285, lng: 105.8542,
    name: 'VOV Giao thông — Hà Nội live traffic TV',
    city: 'Hanoi',
    country: 'Vietnam',
    stream_url: `${PLAY}/gthn3/playlist.m3u8`,
    stream_type: 'hls',
    external_url: 'https://vovgiaothong.vn/video/',
    source: 'VOV Giao thông (live HLS)',
  },
  {
    id: 'vn-vov-mekong',
    lat: 10.0452, lng: 105.7469,
    name: 'VOV Giao thông — Mekong live traffic TV',
    city: 'Can Tho',
    country: 'Vietnam',
    stream_url: `${PLAY}/mekong3/playlist.m3u8`,
    stream_type: 'hls',
    external_url: 'https://vovgiaothong.vn/video/',
    source: 'VOV Giao thông (live HLS)',
  },
  {
    id: 'vn-vov-duyenhai',
    lat: 9.6319, lng: 106.4978,
    name: 'VOV Giao thông — Duyên Hải live traffic TV',
    city: 'Tra Vinh',
    country: 'Vietnam',
    stream_url: `${PLAY}/duyenhai2/playlist.m3u8`,
    stream_type: 'hls',
    external_url: 'https://vovgiaothong.vn/video/',
    source: 'VOV Giao thông (live HLS)',
  },
  // camera.0511.vn — Đà Nẵng Creative Development Association camera
  // network: YouTube livestreams embedded publicly on its portal
  // (camera.html). Continuous video — the only per-camera VN streams that
  // move; DoT/TTGT publish stills only. playabilityStatus=OK 2026-12.
  // The Phương Trần cam (G_G8A6JU_LI) already reaches the map through
  // seasia's webcamtaxi index — not duplicated here.
  {
    id: 'vn-dn-nguyenhue',
    lat: 16.0718, lng: 108.1486,
    name: 'Camera cổng trường Nguyễn Huệ Đà Nẵng',
    city: 'Da Nang',
    country: 'Vietnam',
    stream_url: 'https://www.youtube.com/embed/sJvEFrG0wq0?autoplay=1&controls=0&rel=0',
    stream_type: 'iframe',
    external_url: 'https://camera.0511.vn/camera.html',
    source: 'Hội Phát Triển Sáng Tạo Đà Nẵng (YouTube live)',
  },
  {
    id: 'vn-dn-benhvien',
    lat: 16.0544, lng: 108.2022,
    name: 'Camera View Công Trình bệnh viện Đà Nẵng',
    city: 'Da Nang',
    country: 'Vietnam',
    stream_url: 'https://www.youtube.com/embed/x8tUUv-NGXs?autoplay=1&controls=0&rel=0',
    stream_type: 'iframe',
    external_url: 'https://camera.0511.vn/camera.html',
    source: 'Hội Phát Triển Sáng Tạo Đà Nẵng (YouTube live)',
  },
];

export async function fetchVietnamCameras(): Promise<CctvCamera[]> {
  return CAMS;
}

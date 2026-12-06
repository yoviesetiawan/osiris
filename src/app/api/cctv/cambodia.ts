import { type CctvCamera } from './types';

/**
 * OSIRIS — Cambodia curated cameras.
 *
 * Discovery findings (verified 2026-12):
 *
 * Cambodia has almost no public CCTV infrastructure — Phnom Penh has zero
 * traffic cameras in any open index (the ~200-unit National Police network
 * and the JICA-funded Traffic Control Center cameras are internal-only).
 *
 * Probed and rejected:
 *   - EZECOM live traffic (11–16 PP intersection cams, Makara/Tuol Kork/
 *     Riverside/Monivong) — service dead; livetraffic.ezecom.com.kh DNS gone,
 *     www.ezecom.com.kh/live_traffic is a 404 page. Successor feeds moved
 *     into the Fresh News mobile app: APK (com.happysoft.freshnews, v126)
 *     disassembly shows the app's real API at freshnews.com.kh/api/v1/*
 *     (Laravel, X-Api-Key header — 401 "Invalid API Key" without it; the key
 *     is obfuscated in libapp.so, not statically extractable). The traffic
 *     cam listing is behind that key — PRIVATE_AUTH_REQUIRED.
 *
 *   - Fresh News TV (streaming-ios.freshnewsasia.tv:1935, Wowza) — verified
 *     LIVE HLS 720p, master + variant playlists and .ts segments all serve;
 *     the URL is hardcoded in the public app. Integrated below.
 *   - EarthTV Royal Palace (earthtv.com/en/webcam/phnom-penh-king-palace) —
 *     source HZtYeAOAB58; livecloud API works and returns a signed preview
 *     jpg, but the frame is stale (daytime festival scene returned at ~21:00
 *     ICT; newest archived clip is 2016). INACTIVE — excluded.
 *   - SkylineWebcams — no Cambodia listings.
 *   - Windy id 1604954914 (Koh Kong) — 404 on imgproxy.
 *   - WorldCam Phnom Penh weather station — page alive but camera asset
 *     unresolved (JS player with no reachable media).
 *   - Govt portals — phnompenh.gov.kh WAF-rejects, mpwt/ncdm unreachable,
 *     mptc has no CCTV section.
 *
 * What survives verification: YouTube live-channel streams. The project
 * already embeds YouTube live channels (stream_url live_stream embed,
 * stream_type 'iframe' — same pattern as Israel/Lebanon entries and
 * LiveAlerts.tsx). These broadcast intermittently; when the channel is not
 * broadcasting the embed shows YouTube's offline state, and picks the stream
 * back up automatically when it goes live again.
 */

const CAMS: CctvCamera[] = [
  {
    id: 'kh-pp-street136',
    lat: 11.5736, lng: 104.928,
    name: 'Phnom Penh — Street 136',
    city: 'Phnom Penh',
    country: 'Cambodia',
    stream_url: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCHpIZBUF6mZTgIZGcVXF6Vg&autoplay=1&mute=1',
    stream_type: 'iframe',
    external_url: 'https://www.youtube.com/@ThisIsMyCambodia/live',
    source: 'YouTube Live — @ThisIsMyCambodia',
  },
  {
    id: 'kh-pp-riverfront',
    lat: 11.5615, lng: 104.9301,
    name: 'Phnom Penh — Sisowath Quay (LIVE CAMBODIA)',
    city: 'Phnom Penh',
    country: 'Cambodia',
    stream_url: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UC31S_ACtVMlPu2hzHhKPg-w&autoplay=1&mute=1',
    stream_type: 'iframe',
    external_url: 'https://www.youtube.com/channel/UC31S_ACtVMlPu2hzHhKPg-w/live',
    source: 'YouTube Live — LIVE CAMBODIA',
  },
  {
    id: 'kh-freshnews-tv',
    lat: 11.5564, lng: 104.9282,
    name: 'Fresh News TV — Phnom Penh',
    city: 'Phnom Penh',
    country: 'Cambodia',
    // Wowza origin is http-only → same-origin relay (see freshnews-stream/).
    stream_url: '/api/cctv/freshnews-stream?path=playlist.m3u8',
    stream_type: 'hls',
    external_url: 'http://freshnewsasia.tv/',
    source: 'Fresh News TV (Wowza)',
  },
  {
    id: 'kh-bayontv',
    lat: 11.5521, lng: 104.9234,
    name: 'Bayon TV — Phnom Penh',
    city: 'Phnom Penh',
    country: 'Cambodia',
    stream_url: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCW6iHdPX06lXVJdZOdAYIbQ&autoplay=1&mute=1',
    stream_type: 'iframe',
    external_url: 'https://www.youtube.com/@BayonTV/live',
    source: 'YouTube Live — Bayon TV',
  },
  {
    id: 'kh-btv',
    lat: 11.5589, lng: 104.9148,
    name: 'BTV News — Phnom Penh',
    city: 'Phnom Penh',
    country: 'Cambodia',
    stream_url: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCmUscCTj_bWuGT_7q9rZjDA&autoplay=1&mute=1',
    stream_type: 'iframe',
    external_url: 'https://www.youtube.com/@btvnews/live',
    source: 'YouTube Live — BTV News',
  },
];

export async function fetchCambodiaCameras(): Promise<CctvCamera[]> {
  return CAMS;
}

# Vietnam / HCMC CCTV — upstream discovery report

Last updated: 2026-12-07 (TTGT official-app deep dive → notis + Gia Lai APIs)

## Verified live feeds (integrated)

| Feed | Type | Upstream | Status |
|---|---|---|---|
| `hcmc-*` (~710 cams) | JPEG ~18–25 s | DoT Express `camera.thongtingiaothong.vn/api/snapshot/{id}` → `api.notis.vn/v4/cameras/{id}/snapshot` → `ImageHandler.ashx` | live — via `/api/cctv/hcmc-stream` relay, 3-tier fallback |
| `gialai-*` (65 cams) | JPEG | `ttgt.gialai.gov.vn/api/cameras/{id}/snapshot` | live — via `hcmc-stream?src=gialai` |
| `vn-vov-gthcm` | HLS video | `play.vovgiaothong.vn/live/gthcm3` | live, real video |
| `vn-vov-gthn` | HLS video | `…/gthn3` | live |
| `vn-vov-mekong` | HLS video | `…/mekong3` | live |
| `vn-vov-duyenhai` | HLS video | `…/duyenhai2` | live |

VOV Giao thông (Đài TNVN national broadcaster) runs its own traffic-camera
network — hundreds of cams in Hanoi + HCMC since the 2014 VOV traffic-map
launch with Samsung — and broadcasts the camera grids as 24/7 HLS channels.
This is the only verified **live video** upstream for HCMC; the DoT portal
publishes still frames only (press Jan 2025: real frames every ~18 s, video
layer decommissioned). Canonical playlist URLs are stable; variant URLs are
session-signed on 100ycdn.com — resolved per request by the player.

## Source map (migrations 0007–0009 → `cctv_upstream_sources`)

```
HCMC DoT (Sở GTVT / TT Quản lý điều hành GT đô thị)
 ├─ giaothong.hochiminhcity.gov.vn  AjaxPro index (804 cams) + ImageHandler → PUBLIC_VERIFIED, still-frames only
 ├─ video hosts in index VideoUrl (69 cams advertised, 2026-12-06):
 │   ├─ camera.thongtingiaothong.vn /s/{CamId}/index.m3u8        → 34 cams, 404 (dead)
 │   ├─ 125.234.114.126:11984   /api/stream.m3u8?src={name}&mp4  → 33 cams, TCP timeout
 │   ├─ 125.234.133.4:1984      /api/stream.m3u8?src=test3       → 1 row, literal test entry
 │   └─ 181.1.1.154             (bare IP, no path)               → 1 row, malformed data
 ├─ camera.thongtingiaothong.vn:443 = 125.234.133.4 (VIETTEL-VN) → ALIVE:
 │   Express API, VERIFIED public route /api/snapshot/{CamId} → JPEG 512×288,
 │   fresh frame ~18–20 s, no auth. DoT index SnapshotUrl points 169 cameras
 │   here — the operator's intended snapshot channel (legacy :8007
 │   CameraHandler now 403). No stream route exists — snapshot-only by design.
 └─ api.notis.vn/v4 (backend of official TTGT app com.fts.notis, FPT) →
    PUBLIC_VERIFIED: /cameras?lat&lng + /cameras/bybbox → 707 cams with
    authoritative GeoJSON loc/dist/ptz/angle; /cameras/{_id}/snapshot →
    JPEG 512×288, no auth. Same _id namespace as the DoT CamId — now the
    position source for the full fleet + index/upstream fallback.

FPT TTGT platform (paas.ttgt.vn — multi-city)
 ├─ icity.paas.ttgt.vn/tenants → PUBLIC_VERIFIED: 21 city tenants expose
 │   url-api-camera per city (HCMC→notis, BìnhĐịnh→gialai, ĐàNẵng→dead)
 ├─ ttgt.gialai.gov.vn/api → PUBLIC_VERIFIED: 65 cams (Quy Nhơn/Bình Định/
 │   Gia Lai), GeoJSON loc, /cameras/{id}/snapshot → JPEG 1280×720, no auth
 └─ api.danang.ttgt.vn → INACTIVE (connect timeout; camera.0511.vn portal
    embeds YouTube webcams instead)

VOV Giao thông (broadcaster, own cam network)
 └─ play.vovgiaothong.vn/live/* → PUBLIC_VERIFIED HLS video (this project: vietnam.ts)

UdriveX (Sa Moc Digital aggregator app)
 └─ api.udrivex.com /api/hls/* → RESTRICTED (X-API-KEY runtime-issued, 403 No permission)

GiamSat24 = MaxConnect (Hanoi, VAT 0105777107, thegioidinhvi.com)
 └─ fleet GPS SaaS, customer-issued logins; cameras are customer-owned
    vehicle dashcams — NOT public traffic infra. Backend API dead.
    → RESTRICTED (private customer equipment)

VETC (toll operator)
 └─ vetc.com.vn → no public viewer (enforcement-only cams)
```

## Probed and rejected

- **UdriveX API** (`com.freeapp.camtraffic.traffic_cam` APK): own HLS backend
  (`/api/hls/list`, `/api/hls/forward-cameras`) but every endpoint 403s
  without runtime-issued `X-API-KEY`. PRIVATE_AUTH_REQUIRED — not bypassed.
- **GiamSat24** (`com.giamsat24.app` APK): identified as MaxConnect fleet
  GPS platform — cameras are private customer dashcams on vehicles, not
  roadside CCTV. `camapi` 404s all paths; stream relay unreachable.
- **Genius cameragiaothong**: WebView wrapper of the DoT portal — no feed.
- **`api.`/`cameras.`/`map.`/`beta.`/`bot.thongtingiaothong.vn`** — all
  resolve to 210.245.115.165 (DoT NetNam block), no HTTP response. Only
  `camera.*` (Viettel 125.234.133.4) is alive.
- **DoT video on the operator's own site**: `public/global.js` embeds the
  index `VideoUrl` verbatim as `<source type="x-mpegURL">` — those URLs now
  404, so video mode is dead for the public on the official portal too.
- **`181.1.1.154`** (Apolo Gold, Argentina): bare IP with no path in the
  index — malformed test data, not real infrastructure.
- **VETC**: marketing site only, enforcement cameras not public.

## Access paths remaining

1. **DoT authorization** — written request to Sở GTVT for video access.
2. **UdriveX partnership** — their HLS backend exists; needs their key.
3. **Zalo OA** "Thông tin giao thông TP HCM" — official channel serving the
   same `CameraHandler` frames (no new upstream).

## Aggregators checked (Phase — source expansion, 2026-12-06)

| Lead | Verdict |
|---|---|
| TAKIP (takip.dev) | Republishes OpenCCTV / vietnam-traffic — same source we already integrate via `opencctv.ts`. No independent upstream. |
| ARGOS ATLAS | 678 HCMC still-image cams ≈ DoT index; own `/api/cam/{id}/image` proxy. Mirror, not upstream. |
| ePlus TrafficCam HCM | Open-source (github.com/ePlus-DEV/camera), proxies DoT `CameraHandler.ashx:8007`; its `data-camera.json` (797 rows, no coords) revealed the new `/api/snapshot/` upstream. |
| camera.0511.vn (Phát Triển Đà Nẵng) | 8 YouTube embeds, association's own webcams (square PTZ, school gate, hospital site) — only ~3 alive; not traffic cams. |
| MGN Camera Giao Thông VN | Republishes DoT + camera.0511.vn. |
| TTGT app (com.fts.notis, FPT/DoT official) | **CRACKED 2026-12-07.** App resolves `url-api-camera` from `icity.paas.ttgt.vn/tenants` (public tenant config) → `api.notis.vn/v4/` — full 707-cam index + snapshots, no auth. Integrated as position source, index fallback and third relay upstream. Gia Lai's own deployment (`ttgt.gialai.gov.vn/api`) added as new region. |
| VOH 95.6 | Radio partner of DoT — no own camera feeds, YouTube channel only. |
| VOV extra channels | Enumerated gthcm1/2/4, gthn1/2/4, mekong1/2/4, duyenhai1/3, gt*, hcm1, hn1, danang1, cantho1 — all 404; the 4 existing channels are the complete public set. |

## Integration notes

- `vietnam.ts` adapter added (4 VOV channels, `stream_type: 'hls'` direct —
  HTTPS origin, no relay needed unlike Fresh News).
- Feed type `HLS` verified end-to-end: master playlist 200 → variant
  redirect → media playlist advancing → `.ts` 200 `video/MP2T`.
- DoT cameras stay `feed_url` JPEG via `hcmc-stream` relay — the only live
  per-camera channel the operator exposes.
- `hcmc-cameras.ts` position table regenerated from api.notis.vn (355→710
  authoritative positions — doubles the pinnable fleet; windy-derived
  positions kept only for the 3 ids notis lacks).
- `gialai.ts` adapter + `gialai` region added — 65 cameras in Gia Lai
  province (Quy Nhơn/Bình Định), new geography, same relay with `src=gialai`.
- `?refresh` invalidation added to `/api/cctv` — drops the requested regions'
  source entries + assembled payload, throttled 30 s/region, so integrated
  cameras surface without waiting out the 30-min TTL.
- `vietnam` region trigger box added (8.4–23.4°N × 102–110.5°E) — was
  registered but never pushed, so VOV pins only appeared on explicit
  `?region=` requests.
- Continuous-video status: VOV 4/4 LIVE (media playlists advancing),
  Đà Nẵng YouTube embeds playable. `vn-dn-phuongtran` dropped as duplicate
  of seasia's `occ-webcamtaxi` entry; Phương Trần + Nha Trang Beach cams
  already reach the map through opencctv's index.
- Snapshot cadence measured: notis ~12–15 s, gialai `status.nextUpdate` =
  12 s. Tile refresh and relay FRAME_TTL tightened to 12 s/10 s; upstreams
  send no ETag/Last-Modified so conditional fetch is impossible — inflight
  dedup + frame cache are the effective controls.

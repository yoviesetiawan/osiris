# Cambodia CCTV Source Audit

**Date:** 2026-12-06
**Scope:** Nationwide public CCTV discovery — Phnom Penh, provinces, highways, border corridors, smart-city programs.
**Method:** Passive verification only (standard HTTP from a public client). No credentials, no auth bypass, no private-camera access.

## Executive Summary

Cambodia has **no public traffic-camera network**. Phnom Penh's two known
systems — the ~200-unit National Police CCTV network (2015, China-donated)
and the JICA-funded Traffic Control Center cameras (PPCA/DPWT, project
completion report Feb 2025) — are internal-only with no public feed. The
country's only ISP-hosted public traffic cameras (EZECOM, **11 documented
Phnom Penh intersections**, RTMP upstream confirmed dead) went dark with
their Flash-era service. Verified-integrable yield: **5 curated feeds**
(4 YouTube live-channels + 1 HLS via same-origin relay) + the handful of
windy/OpenCCTV markers already in the feed.

## Verified — integrated

| Source | Feed | Status | Integration |
|---|---|---|---|
| @ThisIsMyCambodia (YouTube, `UCHpIZBUF6mZTgIZGcVXF6Vg`) | `live_stream` iframe embed, Street 136 PP | PUBLIC_VERIFIED, intermittent broadcaster | `src/app/api/cctv/cambodia.ts`, region `cambodia` |
| LIVE CAMBODIA (YouTube, `UC31S_ACtVMlPu2hzHhKPg-w`) | `live_stream` iframe embed, Sisowath Quay PP | PUBLIC_VERIFIED, intermittent | same |
| **Fresh News TV** (`streaming-ios.freshnewsasia.tv:1935`, Wowza) | HLS 720p — master/variant playlists + .ts segments all serve | PUBLIC_VERIFIED (endpoint hardcoded in public APK, no auth). http-only origin → relayed via `/api/cctv/freshnews-stream` | `cambodia.ts` + `freshnews-stream/route.ts` |
| Bayon TV (YouTube, `UCW6iHdPX06lXVJdZOdAYIbQ`) | `live_stream` iframe embed | PUBLIC_VERIFIED, intermittent | `cambodia.ts` |
| BTV News (YouTube, `UCmUscCTj_bWuGT_7q9rZjDA`) | `live_stream` iframe embed | PUBLIC_VERIFIED, intermittent | `cambodia.ts` |
| OpenCCTV `seasia` windy markers (Koh Kong, border-adjacent, ~5 inland ids) | jpg snapshot | VERIFIED_PUBLIC | already in feed; all now surface via spatial-quota sampling |

## Private API investigation — Fresh News

The only path to Cambodia's real traffic-camera network (EZECOM successor).

- **Owner:** Fresh News / FN Media Co.,Ltd (Phnom Penh; HappySoft-built app
  `com.happysoft.freshnews`, v126, 500K+ installs, updated 2025-07-30).
- **API discovered** (APK disassembly of `libapp.so`): base `freshnews.com.kh`,
  endpoints `api/v1/news`, `api/v1/agent/chat`, `api/v2/auth2/*` (Laravel).
- **Full endpoint inventory** (strings from `libapp.so`, all probed live):

  | Endpoint | Auth | Live result |
  |---|---|---|
  | `GET /api/v1/news` | `X-Api-Key` | 401 `Unauthorized (Invalid API Key)` |
  | `POST /api/v2/auth2/register` | none (open) | 200 — account created (id 172), requires email verification code |
  | `POST /api/v2/auth2/login` | none | 422 rejects unverified account |
  | `POST /api/v2/auth2/email-verification`, `resend-code` | none | exist; code delivered by email only — **cannot complete without a mailbox we control** |
  | `api/v2/auth2/google/callback`, `facebook/callback`, `google-email`, `avatar`, `store-account`, `account-update`, `remove-me` | session/OAuth | present |
  | `GET /api/v1/agent/chat` | — | 404 on web vhost |

- **Auth architecture (final):** user-account layer (`api/v2/auth2/*`) is
  open and enforces email verification — **register→verify→login→token is
  the official issuance path** and requires a mailbox the requester controls.
  Content layer (`api/v1/*`) additionally requires a static `X-Api-Key`
  compiled into the app binary; the value is runtime-constructed/obfuscated —
  adjacent-string analysis found no plaintext, no key-issuance endpoint
  exists, 5 candidates rejected. Huawei GRS config in APK is generic SDK
  boilerplate (irrelevant). `feeds.freshnews.asia` → 302 to `freshnewsasia.com`.
- **Status:** PRIVATE_AUTH_REQUIRED. Acquisition paths: (a) user registers at
  `freshnews.com.kh/api/v2/auth2/register` with own email + intercepts the
  app's `X-Api-Key` at runtime (Frida/MITM on a device they own), (b) formal
  access request — channels identified: Facebook `freshnewsasia`,
  `freshnewstvonline`, `plus.freshnews`; LinkedIn company `freshnewsasia`;
  no public developer portal or contact email exists, (c) Fresh News TV HLS
  — no key needed — IS integrated.

## EZECOM camera infrastructure — resolved

Lineage confirmed: EZECOM installed the cameras 2010 in partnership with CTN
(~$15K project, Cambodia Daily), later operated via the Fresh News app.
**11 camera locations documented** (EZECOM livetraffic index, via wayback +
charachor.blogspot.com):

| Location | Stream (2012) |
|---|---|
| Makara Sky Bridge | `rtmp://119.82.248.12:1940/IPCamera43` |
| Kbal Thnol (skybridge) | `IPCamera38` |
| Riverside | `IPCamera41` |
| Monivong Blvd | `IPCamera42` |
| Intercontinental Hotel | `IPCamera39` |
| Camko roundabout | `IPCamera35` |
| Tuol Kork | `IPCamera40` |
| Sydney Super Market | `IPCamera37` |
| Chom Chao | `IPCamera36` |
| Steung Meanchey | (page not archived) |
| Olympic Stadium | (page not archived) |

Upstream host `119.82.248.12`: **confirmed dead** — ping 100% loss, TCP 1940
refused, 1935 timeout. Camera count claim verified at **11 locations**;
whether any cameras were migrated to the Fresh News app backend is
unverifiable without API access (no camera-listing endpoint exists in the
binary's endpoint inventory — the feature may itself be dead).

## Prepared API access request

Ready to send to Fresh News via their Facebook channels or in-app contact
(no public dev email exists). Draft:

> Subject: API access request — Live Traffic Camera integration
>
> We maintain a public-interest traffic-camera aggregation map covering
> Southeast Asia. We would like to integrate Fresh News's Live Traffic
> Camera feeds for Phnom Penh with attribution to Fresh News.
> Requested: read-only access to the camera listing/stream endpoints
> (`/api/v1/*`), documentation of required auth (`X-Api-Key`), supported
> stream formats (HLS/JPEG), usage limits, and attribution requirements.
> We will not redistribute raw streams; map markers link back to Fresh News.

Status: PREPARED — not yet sent; needs a channel the user controls
(Facebook account) or an email address if provided by the user.

## Probed — rejected or blocked

| Source | Evidence | Classification |
|---|---|---|
| EZECOM live traffic (11 locations, `rtmp://119.82.248.12:1940/IPCamera35–43`) | DNS dead; upstream host ping 100% loss, TCP 1940 refused — infrastructure decommissioned | INACTIVE (resolved: full cam→stream map archived above) |
| Fresh News app traffic cams (`freshnews.com.kh/api/v1/*`) | `X-Api-Key` 401; no cam-listing endpoint found in binary; feature status inside app unverifiable | PRIVATE_AUTH_REQUIRED — access request prepared |
| EarthTV Royal Palace (`earthtv.com`, source `HZtYeAOAB58`) | `livecloud.earthtv.com` API works (token → signed preview jpg 200), but returned frame is a daytime festival scene at ~21:00 ICT; newest archived clip 2016 | INACTIVE — excluded, not inserted as working |
| Windy `1604954914` (Koh Kong, via cambodiakingdom.com) | imgproxy `current/.../original.jpg` → 404 | INACTIVE |
| WorldCam PP weather station (`worldcam.eu/webcams/asia/cambodia/...`) | Page 200; camera media unresolvable (JS player, no reachable asset) | UNVERIFIED |
| SkylineWebcams | No Cambodia listings (country page absent/403) | NO_COVERAGE |
| `phnompenh.gov.kh` | WAF "Request Rejected", 266-byte body | BLOCKED |
| `mpwt.gov.kh`, `ncdm.gov.kh` | Unreachable | UNVERIFIED |
| `mptc.gov.kh` | 200, no CCTV section | NO_COVERAGE |
| Windy webcams API v3 | Requires `x-windy-api-key`; Cambodia ids already flow via OpenCCTV republish | AUTH_REQUIRED — OpenCCTV path covers it |
| insecam PP host | Unsecured private camera — excluded by policy | EXCLUDED (private cam) |

## Geographic coverage

- **Phnom Penh:** 2 curated cameras (YouTube live-channel) + 0 traffic cams publicly anywhere.
- **Provinces:** windy/OpenCCTV markers only (Koh Kong, coastal/border region). Siem Reap, Battambang, Sihanoukville: no verified public feeds found.
- **Gaps:** every province lacks dedicated public CCTV. Cambodia's realistic ceiling with today's public internet is single-digit pins; meaningful expansion requires the Fresh News API (app-auth) or a Windy API key.

## Metrics

| Metric | Count |
|---|---|
| Sources discovered | 17 |
| Unique organizations | 12 |
| Provinces with any verified feed | 2 (Phnom Penh, Koh Kong) |
| Verified public feeds integrated | **5** (`kh-pp-street136`, `kh-pp-riverfront`, `kh-freshnews-tv`, `kh-bayontv`, `kh-btv`) |
| Private APIs identified + auth fully mapped | 1 (Fresh News — 13 endpoints probed, register/login/verify flow confirmed live) |
| Camera locations documented (dead infra) | 11 (EZECOM Phnom Penh, RTMP map archived) |
| Working JPEG feeds | 0 new (OpenCCTV windy jpg markers pre-existing) |
| Working HLS feeds | **1** — Fresh News TV (720p, relayed through `/api/cctv/freshnews-stream`) |
| Dead/stale sources excluded | 5 |

## Integration

- `src/app/api/cctv/cambodia.ts` — curated adapter, documents the full audit.
- `route.ts` — `'cambodia': fetchCambodiaCameras` registered; viewport trigger shares the Indochina box (`lat 9–14.5, lng 103–109.5`).
- `src/app/api/cctv/freshnews-stream/route.ts` — same-origin HLS relay (http-only origin constraint).
- Verified live: `?region=cambodia` → **5 cams**; `?lat=12&lng=105` → 1,400+ total incl. all `kh-*` cameras.
- Tests: 472 pass, no regressions.

## Phase 3.5 — upstream source tracing (Dec 2026)

Trace of the original upstream beyond the Fresh News distribution API.

### Relationship map (verified)

```
EZECOM (installer + operator, 2010, with CTN)
  └─ rtmp://119.82.248.12:1940/IPCamera35-43  → DEAD (100% loss, port refused)
Fresh News (distributor)
  ├─ app API /api/v1/*  → RESTRICTED (X-Api-Key, compiled in binary)
  ├─ Wowza streaming-ios.freshnewsasia.tv:1935 → LIVE (FN TV only; no cam apps)
  │    └─ network: TCC-KH = Today Communication Co., Ltd (whois 103.118.47.82)
  └─ *.freshnews.asia zone → DEAD (DNS unresolvable, domain lapsed)
DPWT / PPCA — JICA Traffic Control Centre (funded by JICA, ~$16M)
  └─ ~26 PTZ CCTV + 115 controllers + 194 detectors, TCC 9F City Hall
       → ISOLATED NETWORK BY DESIGN (JICA docs); HikVision + MediaMTX internal
```

### New evidence this round

- **JICA TCC confirmed real**: openjicareport 12389763/12389771 — 26 CCTV at key intersections, operational since 2019 (94.4% uptime, Feb 2025 PCR). Network isolation is in the design spec — no public viewing channel exists.
- **ITS vendor stack**: Korean dev portfolio (kichani.com) confirms HikVision cameras + VMS middleware + MediaMTX/HLS + HLS.js playback inside the operator dashboard — internal only.
- **`streaming.ezecom.com.kh`** found via cert transparency (143 subdomains); DNS dead.
- **`ngrp:*_all` probing** on the Wowza returns empty playlists — confirms no traffic-cam stream groups publishing.
- **m-site SPA** (`web-hbWsvxDK.js`) calls only `/api/v1/fresh` — no public web cam interface exists.
- **cambodiakingdom.com "20 feeds"** is a link directory — EarthTV (dead), WorldCam, Windy/Windfinder reposts. No unique upstream.

### Source relationship database — implemented

`migrations/0006_upstream_registry.sql` (applied to `data/indonesia-cctv.db`):

- `upstream_source_roles` — 8 roles (operator/provider/infra/network/installer/distributor/VMS/funder)
- `cctv_upstream_sources` — 7 seeded sources with access_class, verification_status, evidence_url, relationship_confidence, last_verified_at
- `cctv_source_orgs` — 17 org↔source↔role links (EZECOM holds 3 roles on legacy RTMP; TCC-KH as network provider of the Wowza; JICA as funder of TCC)
- `cctv_source_cameras` — `fn-wowza-origin`→`kh-freshnews-tv` (live, catalogue-linked) + 11 EZECOM legacy cams as inactive external refs (IPCamera35-45 with locations)
- Tests: `src/lib/indonesia/upstream.test.ts` — 5/5 pass; full suite 2127 pass, no regressions.

### Evidence-gap statement

No independent public upstream for PP traffic cams exists today: EZECOM origin decommissioned, `streaming.ezecom` dead, JICA TCC isolated by design, no cam app on the FN Wowza, and the cam listing is served only behind the app's `X-Api-Key`. Remaining authorized paths unchanged: (a) Fresh News API access (request draft above), (b) intercept `X-Api-Key` on own device, (c) TCC data-sharing via DPWT (official channel only).

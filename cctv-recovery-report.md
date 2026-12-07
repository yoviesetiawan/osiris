# CCTV Historical Data Recovery — Report

Audit of every CCTV upstream in `src/app/api/cctv/` (677 unique hosts probed:
522 live, 38 unreachable, 30 → 404, 42 → 403, rest redirects/blocked).
Dead sources were run through the recovery procedure: Wayback CDX, Common
Crawl index, CT-log subdomain history, cross-reference search (open data
portals, GitHub, vendor docs), and endpoint-level re-probing.

## Recovered — code updated

### 1. ASFINAG Austria (552 cameras back)

| Field | Value |
|---|---|
| Original URL | `https://odo.asfinag.at/odo/rest/sec/resource/001/json/webcams` |
| Original Status | Offline — host unreachable globally (not geo-block; confirmed via two networks) |
| Archive Source | No usable Wayback snapshot of the JSON API; cross-reference via OpenDataBayern / portal docs |
| Archived URL | n/a — replaced by live third-party mirror |
| Snapshot Date | n/a |
| Retrieved Information | Full Austrian webcam catalogue incl. coordinates, road, km-marker, direction |
| Original Publisher | ASFINAG (Austrian motorway operator) |
| Historical Status | Discontinued endpoint |
| Current Status | **RECOVERED** — same catalogue published via BayernInfo (official Bavarian traffic portal, lists ASFINAG as Kooperationspartner), keyless public JSON |
| Evidence | `https://map.bayerninfo.de/cam/listOfWebcamsV3.json` — 552 AT webcams; image URLs `https://map.bayerninfo.de/cam/asfinag/{id}` verified 200 (live JPEG bytes) |
| Confidence | **High** |

Code: `src/app/api/cctv/asfinag.ts` rewritten — nested `groups` walk,
`country === 'AT'` filter, image base `map.bayerninfo.de/cam/`.
Licence note: endpoint is public and keyless; ASFINAG credited in-app.

### 2. Caltrans California (2,936 cameras back)

| Field | Value |
|---|---|
| Original URL | `https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhighway/CCTV/FeatureServer/0` |
| Original Status | Offline — entire `dot.ca.gov` web estate unreachable (caltrans-gis, cwwp2 image host, quickmap all 000) |
| Archive Source | California Open Data portal (data.ca.gov / gis.data.ca.gov) — official CKAN mirror of the identical dataset |
| Archived URL | `https://gis.data.ca.gov/api/download/v1/items/450df5bed93c4558a7264b7ef64187e6/geojson?layers=0` |
| Snapshot Date | Dataset updated ~June 2026 per CA Open Data listing |
| Retrieved Information | Full 2,936-camera catalogue: position, name, county, inService, currentImageURL, streamingVideoURL |
| Original Publisher | Caltrans |
| Historical Status | Active dataset; host infra down |
| Current Status | **RECOVERED** — catalogue served from official state mirror; the original ArcGIS layer kept as fallback. Image/HLS URLs still point at `cwwp2`/`wzmedia.dot.ca.gov` and will resume automatically when Caltrans restores its estate |
| Evidence | GeoJSON 2.4 MB, 2,936 features, identical attribute schema |
| Confidence | **High** (catalogue) / **Low** (imagery until dot.ca.gov returns) |

Code: `src/app/api/cctv/caltrans.ts` — mirror-first, ArcGIS fallback.
`mapCaltransFeature` unchanged (same attribute names).

## Unrecoverable / partially degraded — documented, no safe replacement

| Source | Original URL | Status | What was tried | Verdict |
|---|---|---|---|---|
| New Jersey Turnpike | `wink.njta.com` | Offline; `njta.gov` 403 WAF | Wayback (2022 snapshot only), endpoint re-probe | UNRECOVERABLE — HLS hosts all dead |
| Wisconsin DOT | `cctv1.dot.wi.gov` | Offline | Wayback (none for stream host), `511wi.gov` catalogue 403 anti-bot | UNRECOVERABLE — ~495 stream URLs dead |
| Basque (Euskadi) | `api.euskadi.eus` | Offline globally | Wayback CDX, portal `www.bizkaimove.eus` (alive, serves `/camaras/cam*.jpg` and ID list page) | PARTIAL — images live but no public coordinate source; positions only existed in the dead API |
| Bali province | `transcode.baliprov.go.id` | API catalogue alive (175 channels) but **every** `index.m3u8` → 404 | Channel sample probes, player-page URL reconstruction, `shinobi.bulelengkab.go.id` dead | UPSTREAM DEGRADED — province-wide stream outage |
| Indiana | `skysfs4.trafficwise.org` | Offline | `511in.org` GraphQL catalogue alive (713 cams listed), CT-log subdomains, third-party mirror found | PARTIAL — catalogue/positions alive, HLS host dead |
| North Dakota | `www.dot.nd.gov` images | Offline | `travelfiles.dot.nd.gov` GeoJSON alive (190 cams), `travel.dot.nd.gov` portal up | PARTIAL — catalogue alive, image host dead |
| Vietnam VOV | `play.vovgiaothong.vn` | Offline | Wayback (none), portal `vovgiaothong.vn` alive (still references dead host) | PARTIAL — stream host dead |
| Denmark extras | `cam10/11.ekks.dk`, `flyveklubben.dk`, `marselisborghavn.dk` | Offline | Wayback CDX per host | PARTIAL — 3 static airfield/harbour entries dead of 25 |
| Lexington KY | `6855e4345af72.streamlock.net` | Offline | ArcGIS catalogue alive (107 cams) | PARTIAL — thumbnails dead |
| KC Scout / Nebraska imgs | `www.kcscout.net`, `dot511.nebraska.gov`, `kscam.carsprogram.org` | Offline / 403 | Kansas base → `kandrive.gov`, Nebraska base → `new.511.nebraska.gov` (already in code) | PARTIAL — catalogues alive via partner feeds, some image hosts dead |
| Semarang | `livepantau.semarangkota.go.id`, `cctv.semarangkota.go.id` | Offline / 500 | Wayback, CT-log subdomain scan | UNRECOVERABLE — one entry in opencctv |
| France Moselle | `if57cam.logipro.com` | Offline | Wayback (none) | PARTIAL — 1 of 5 inforoute sites |

## False alarms cleared during probing

- `api.notis.vn` — **alive**; `/v4/cameras` returns 400 (needs params), only bare `/v4` 404s
- `itsvideo.arlingtonva.us` — dead on :443 but stream port :8011 → 200 (185 Arlington cams healthy)
- `data.qldtraffic.qld.gov.au`, `topiscctv1.eseoul.go.kr`, `travelfiles.dot.nd.gov`, `wzmedia.dot.ca.gov` — root 404s but endpoint paths 200

## Live verification (dev server, post-change)

| Route | Before | After |
|---|---|---|
| `?region=europe&refresh=1` | 26 cams | **578** (+552 ASFINAG) |
| `?region=us-west&refresh=1` | 1,635 cams | **4,571** (+2,936 Caltrans) |

Rules honoured: no archived credentials used, no private/auth'd endpoints
probed, only keyless public sources, historical refs kept separate from the
live replacements (Wayback snapshots exist only for portal pages — useless
for live streams — so recovery came from official open-data mirrors and the
vendor's own public aggregation feed, not fabricated endpoints).

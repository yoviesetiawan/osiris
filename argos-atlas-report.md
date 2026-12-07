# ARGOS ATLAS — Technical Investigation & OSIRIS Parity Report

**Target:** https://argosatlas.com/map/ — public, no-auth intelligence map
**Date:** 2026-12-07
**Method:** Public asset inspection (HTML shell + JS bundles), unauthenticated endpoint probing, schema sampling. No auth bypass, no private infrastructure touched.

---

## 1. Frontend Architecture

| Aspect | Finding |
|---|---|
| Build | Vite SPA (asset-hashed bundles, `main-*.js` ~3 MB) |
| Map renderer | **MapLibre GL JS** for 2D + **deck.gl** overlay layers |
| Basemap | OpenFreeMap vector tiles (PMTiles), Esri World Imagery for satellite mode |
| Geocoder | photon.komoot.io (OSM Nominatim derivative, keyless) |
| Extras | satellite-js (SGP4 propagation), tar1090-style aircraft feed, GDELT events |
| UI | Dark intel dashboard; ~140 functional layers; clustering via deck.gl |

ARGOS is essentially a curated aggregation of public/no-key data sources rendered on MapLibre — exactly what OSIRIS already is. The parity work was therefore **gap-filling, not rebuilding**.

## 2. Public Endpoint Inventory (verified 200, no auth)

| Endpoint | Payload | Notes |
|---|---|---|
| `/api/cameras_index.json` | ~35 MB, ~200k cams | `{id,name,lat,lon,category,media_type}` |
| `/api/flights` | live ADS-B | tar1090-fed |
| `/api/vessels` | AIS | `mmsi,sog,cog,tier,sanctioned,dark` flags |
| `/api/quakes` | GeoJSON | USGS-equivalent |
| `/api/conflictos` | CFR conflict data | Spanish naming |
| `/api/tv/canales` | TV channel index | iptv-org-shaped |
| `/api/infra/list?kind=` | `airport|port|power|datacenter|dam` | OSM-derived |
| `/api/overlays` | clustered overlays | viewport-scoped |
| `/api/estado/capas` | layer health monitor | per-layer status |
| misc | GPS jam, sanctions, satellites, markets, weather | all keyless |

## 3. Data Provider Inventory (ARGOS side)

OpenFreeMap/PMTiles · Esri World Imagery · photon.komoot.io · tar1090/readsb community ADS-B · satellite-js + CelesTrak TLEs · GDELT · iptv-org (implied by canales shape) · CFR conflictos · Panoramax/KartaView street imagery.

## 4. Gap Analysis → What OSIRIS Was Missing

| ARGOS layer | OSIRIS status | Resolution |
|---|---|---|
| Sanctioned vessels/aircraft as live layer | ❌ (only country counts) | **Built** `/api/sanctioned-assets` |
| TV channels | ❌ | **Built** `/api/tv-channels` (iptv-org, 10,398 channels w/ streams) |
| Street-level photos API | ⚠️ MVT tiles only | **Built** `/api/street-photos` REST parity |
| Radiation | ⚠️ reverted (was synthetic) | **Rebuilt** `/api/radiation` on real Safecast |
| Sanctioned/dark vessel flags | partial | `sanctioned` assets join live `shipsCache` by MMSI |
| Aircraft + vessels, quakes, infra, GDELT, GPS jam, weather | ✅ already present | — |
| Remaining gaps | NAVAREA, lightning, crowd reports, convergencias | Not built (no reliable keyless source verified yet) |

## 5. Implementation

New routes (all keyless upstreams, provenance + license on every payload):

- **`GET /api/sanctioned-assets`** — OFAC SDN via OpenSanctions `targets.simple.csv` (CC-BY 4.0). 1,567 vessels (MMSI/IMO/callsign parsed from `identifiers`), 342 aircraft (tail extracted from name when identifiers only hold serials). Live join: MMSI→`shipsCache` (AIS, globalThis), tail/ICAO24→`__osirisFlights` snapshot (set by `/api/flights`). Non-live assets park on flag-country centroid with `approx: true` — honest derived positioning, never fabricated live data.
- **`GET /api/tv-channels`** — iptv-org `channels.json` + `streams.json` join, country centroid placement (same convention as `/api/radio`). 10,398 channels with playable HLS; 12 h cache, single-flight.
- **`GET /api/radiation?bbox=&limit=`** — real Safecast measurements (CC-BY-SA) in the `stations` shape the map layer was already wired for. Replaces the reverted synthetic route; raw CPM + approximate µSv/h both emitted.
- **`GET /api/street-photos?bbox=&limit=`** — Panoramax GeoJSON proxy with thumbnail/HD URLs.

Frontend wiring (matching existing layer conventions):

- `OsirisMap.tsx`: `sanc-asset-dots/-label` (red = live fix, amber = approx centroid), `tvchan-dots/-label`, popup cards (SDN asset card w/ identifiers/programs; TV card w/ inline HLS `<video>`), sources + hover cursors.
- `page.tsx`: `sanctioned_assets`/`tv` layer defaults off, fetch-on-toggle, polling 60 s / 12 h matched to route TTLs.
- `LayerPanel.tsx`: THREAT→"Sanctioned Assets", SURVEIL→"Live TV Channels", HAZARD→"Radiation".
- `entity-search.ts`: `sanc_assets` + `tv_channels` groups.
- `apiCatalog.ts`: all 4 endpoints documented.

**Supporting edit:** `src/lib/sanctions.ts` — `SanctionEntry.identifiers` parsed (was being dropped); `flights/route.ts` — publishes snapshot to `globalThis.__osirisFlights` for the sanctions join.

## 6. Verification

- `sanctioned-assets`: 1,567 vessels + 342 aircraft; `live` joins activate when AIS (`AIS_API_KEY`) / flights caches carry them — `stats` reports join counts honestly (0 in dev w/o AIS key).
- `tv-channels`: 10,398 channels, HLS stream URLs present.
- `radiation`: 1,000 real Safecast points, map-shape conformant.
- `street-photos`: GeoJSON w/ `geovisio:thumbnail` URLs, verified in Paris bbox.
- `tsc --noEmit` clean; `vitest run` **810 pass / 22 skip, 140 files**.

## 7. Rules Compliance

- No simulated data: radiation rebuilt from real measurements precisely because the prior synthetic route was reverted; sanctioned assets mark approximations with `approx`; dark vessels report `not_broadcasting`, never inferred positions.
- Attribution/license carried per endpoint (OFAC/OpenSanctions CC-BY 4.0, Safecast CC-BY-SA, Panoramax CC-BY-SA, iptv-org public, GDACS public).
- All probing was unauthenticated public surface only.

## 8. Second batch (parity pass 2)

| Route | ARGOS equivalent | Data |
|---|---|---|
| `/api/gdacs` | `/api/gdacs` | 76 live disaster events (EQ/TC/FL/VO/DR/WF) with alert levels + report links |
| `/api/sanctions-changes?days=&limit=` | `/api/sanctions/changes` | SDN additions (`first_seen`) + amendments (`last_change`) — new column parsed |
| `/api/dark-vessels` | `/api/dark-vessels` | SDN vessels with MMSI absent from live AIS → `not_broadcasting` (honest caveat) |
| `/api/vip` | `/api/vip*` | Gov/VIP transport callsigns over live flights (RSD/CTM/GAF/SAM/PAT/AF1…) — verified live: PAT326, SAM887, SAM077. Civil airline codes (HVN/SVA/KAC) deliberately excluded after false positive |

## 9. Full parity matrix (157 ARGOS endpoints → OSIRIS)

**Covered:** cameras, flights (+military/private/jets/emergencies), vessels+ports+chokepoints, quakes, fires+perimeters, cyclones, weather+severe-weather, advisories, outbreaks, conflicts+frontlines+ucdp+unrest+instability, gdelt+events+hechos-equivalent, news+media, radio+tv, infra (nuclear/dams/datacenters/military/airports/ports/power via OSM), subdivisions (provinces borders), satellites+launches, gpsjam, markets+commodities+networth-equivalents, cyber+outages, streets/photos (mapillary+panoramax), clouds+wind+rain+radar, air quality, osint+ai+intel+region dossiers, sanctions (search+pressure+assets+changes+dark-vessels), service status, street-level, crowdsourced disaster (petabencana≈crowd-lite), geocoding/directions/transit.

**Not buildable on free/keyless sources (documented, not faked):**
- `/api/vantor` — Maxar commercial tasking imagery, no open equivalent
- `/api/rayos` — Blitzortung lightning requires receiver contribution/auth
- `/api/navarea` — NAVAREA MSI warnings have no clean free API (NGA portal gated)
- `/api/crowd/*`, `/api/community/*`, `/api/muro`, `/api/tl/lista` — account/community features (out of scope: user-generated, needs auth)
- `/api/balance_militar`, `/api/perdidas` — IISS/Oryx curated data, no free feed
- `/api/convergencias`, `/api/correlaciones` — proprietary correlation analytics (would be speculative)
- `/api/tv/ahora` — EPG now-playing (iptv-org/epg is a multi-GB dataset)
- `/api/account/*`, `/api/pro/*`, `/api/auth/*`, `/api/affiliate/*`, `/api/embed/*`, `/api/exp/*` — commercial SaaS features, intentionally absent

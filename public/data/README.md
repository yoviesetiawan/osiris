# public/data

Static datasets served to the OSIRIS map. Files marked **GEV** were copied
from the God's Eye View project (`~/gods-eye-view/src/data/local_data`), which
bundles public-domain / ODbL sources.

## Served by `/api/osm-sites?kind=…`

| File | Kind | Source | Records |
|------|------|--------|---------|
| `dams.geojsonl` | `dams` | OpenStreetMap (ODbL) | ~700 dam/power-plant polygons → centroids |
| `datacenters.geojsonl` | `datacenters` | OpenStreetMap (ODbL) | ~4.3k data-centre buildings → centroids |
| `military-bases.json` | `military` | OSM military features, name index | ~36k named military sites |
| `airports-ourairports.json` | `airports` | OurAirports (public domain) | ~6k airports |
| `wikidata-cities.json` | `cities` | Wikidata (CC0) | ~32k cities ≥15k population |

## Wired via other paths

| File | How it reaches the map |
|------|------------------------|
| `disputed-areas.json` | Fetched directly (`?layers=disputed`) — 11 curated NE disputed territories, full polygon rings |
| `countries.json` | Fetched directly (`?layers=countries`) — admin-0 boundaries, delta-decoded client-side by `src/lib/ne-borders.ts` |
| `states-provinces.json` | Fetched directly (`?layers=provinces`) — admin-1 boundaries, same decoder |
| `populated-places.json` | Fetched directly (`?layers=places`) — ~7.3k Natural Earth ranked places |
| `ucs-satellites.json` | Read by `/api/satellites` — joins operator/owner/purpose onto live satellite records by NORAD id |
| `imaging-sensors.json` | Read by `/api/satellites` — joins EO sensor specs by NORAD id / name regex |

## Copied, not usable

| File | Source | Contents |
|------|--------|----------|
| `cctv-ground-heights.json` | GEV | terrain heights keyed to God's Eye camera ids (`'5','6','13'`…), a different namespace from OSIRIS camera ids — cannot be joined |

## Pre-existing

| File | Contents |
|------|----------|
| `submarine-cables.json`, `submarine-cables-filtered.json` | TeleGeography submarine cable GeoJSON |

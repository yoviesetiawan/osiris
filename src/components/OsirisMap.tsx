'use client';

import { buildGeometry, closeRing, drawReducer, initialDrawState, measure, type DrawAction, type DrawMode, type DrawProgress, type DrawResult, type DrawState } from '@/lib/draw';
import { useEffect, useRef, useState, useCallback, memo } from 'react';
import * as maplibregl from 'maplibre-gl';
import { installTerrainTileProtocol } from '@/lib/terrain-tiles';
import { CLOUDS_ATTRIBUTION, CLOUDS_CREDIT, CLOUDS_LAYER, frameTime } from '@/lib/live-clouds';
import { createCloudLayer } from '@/lib/live-clouds-layer';
import { WIND_ATTRIBUTION } from '@/lib/wind-layer';
import { attachOi, type OiGlobe, type OiHover } from '@/lib/oi/globe';
import { attachHighlights, type Highlighter } from '@/lib/oi/highlights';
import { attachNetIntelArcs, type NetIntelArcs } from '@/lib/net-intel-arcs';
import type { Highlight } from '@/lib/oi/assist/tools';
import { createSatelliteLayer, parseColor, SAT_MAX_ZOOM, type SatPoint } from '@/lib/satellite-layer';
import { MAP_DEFAULTS, MAP_PALETTE_KEYS, readMapPalette, satColorFor, type MapPalette } from '@/lib/map-palette';
import { STYLE_EVENT } from '@/lib/style-tokens';
import { arrivalBeacons } from '@/lib/malware-intel';
import { ALERT_KINDS, timeAgo, type AlertKind } from '@/lib/alert-digest';
import {
  ago, CAMEO_ROOTS, compactNumber, compassPoint, countryName, esc, fireConfidence, firmsSatellite, firmsTime,
  formatDuration, formatUtc, hostOf, magnitudeClass, placeName, popupCard, quakePlace, relativeTime, safeUrl, splitFigure, swapCard,
  titleCase, toTime, toneWord, wireCards, type Fact, type Stat, type Tone,
} from '@/lib/map-popup';
import { MMI_COLORS, SCENE_COLOR, SCENE_LABEL, beachballDataUrl, faultType, mmiRoman, mmiWord, quakeVisual, sequenceChart, weatherScene, weatherVisual, type WeatherScene } from '@/lib/popup-visuals';
import { startAlertFx, startPulseFx, startQuakeFx, type AlertDetails, type QuakeDetails } from '@/lib/map-click-fx';
import SatelliteCard, { type SatelliteDetail } from '@/components/SatelliteCard';
import AircraftCard, { type AircraftMapState, type AircraftSelection } from '@/components/AircraftCard';
import { travel } from '@/lib/aircraft-live';
import type { SatState } from '@/lib/orbit';
import { orbitUrl, readEphemeris } from '@/lib/satellite-live';
import CctvPreviews, { type PreviewCamera } from '@/components/CctvPreviews';
import MapControls from '@/components/MapControls';
import WindBar from '@/components/WindBar';
import RainBar from '@/components/RainBar';
import { DOCK } from '@/components/TimeBox';
import LiveNewsPreviews, { type PreviewFeed } from '@/components/LiveNewsPreviews';
import { attachTerrain, type TerrainStatus } from '@/lib/map-terrain';

import { applyMapProjection } from '@/lib/map-projection';
import { attachTransit, type TransitStatus } from '@/lib/transit-layer';
import { attachTraffic, type TrafficStatus } from '@/lib/traffic-layer';
import { installReliefProtocol } from '@/lib/lidar/relief-tiles';
import { BASEMAP_PROTOCOL, basemapRequestUrl, basemapTileLoader } from '@/lib/basemap/tile-backup';
import { syncLidarLayers } from '@/lib/lidar/map-layers';
import type { LidarMapOverlay } from '@/lib/lidar/store';

/** The catalogue fields the satellite layer and its popup actually read. */
interface SatelliteRow {
  name: string;
  lat: number;
  lng: number;
  alt: number;
  color?: string;
  mission?: string;
  category?: string;
  noradId?: string;
  operator?: string;
  owner?: string;
  purpose?: string;
  sensor?: string;
}
import 'maplibre-gl/dist/maplibre-gl.css';

/**
 * Layers with their own click handlers. The satellite pick and the transit
 * vehicles defer to these, and to nothing else: the basemap, the night shade
 * and other fills are not click targets.
 */
const CLICKABLE_LAYERS: ReadonlySet<string> = new Set(['conflict-icons','cctv-dots','eq-circles','fires-heat',
  'gdelt-dots','weather-dots','infra-dots','maritime-dots','choke-dots','news-dots',
  'balloon-dots','rad-dots','ship-dots','sweep-device-dots','scan-targets-dots',
  'sdk-sea','sdk-air','sdk-intel','malware-dots','cyber-heads','gdelt-events-dots',
  'cf-outage-dots','cf-attack-dots','flight-dots','military-dots','jet-dots','private-dots','alert-pin-dots',
  'transit-coverage-dots','fl-commercial','fl-private','fl-jets','fl-military','sel-ac-icon',
  'osm-dams-dots','osm-dc-dots','osm-mil-dots','osm-air-dots','osm-city-dots','disputed-areas-fill',
  'borders-countries-fill','borders-provinces-fill','osm-places-dots',
  'gnss-cells-fill','cyclones-dots','cyclones-cone','launches-dots','alpr-us-dots','alpr-ca-dots','perimeters-fill','radio-dots','airspace-fill','ghostmaps-points','ghostmaps-fill','ghostmaps-line','petabencana-dots','petabencana-label','aq-dots','aq-stations-dots','aq-stations-label','panoramax-lines','panoramax-pics','mapillary-seq','mapillary-imgs','portwatch-dots','portwatch-label','emergencies-dots','emergencies-label','disease-dots','disease-label','ucdp-dots','ucdp-label','displacement-dots','displacement-label','webcams-dots','webcams-label','ukmto-dots','ukmto-label','advisory-dots','advisory-label','sanctions-dots','sanctions-label','wxalert-dots','wxalert-label','refugee-dots','refugee-label','unrest-dots','unrest-label','instability-fill','instability-label','svc-dots','svc-label','sanc-asset-dots','sanc-asset-label','tvchan-dots','tvchan-label']);

/** The aircraft layers, their icons and the palette colour each is drawn in. */
const FLIGHT_LAYERS: Record<string, [icon: string, colour: 'flightCivil' | 'flightPrivate' | 'flightGov' | 'flightMilitary']> = {
  'fl-commercial': ['plane-cyan', 'flightCivil'],
  'fl-private': ['plane-green', 'flightPrivate'],
  'fl-jets': ['plane-pink', 'flightGov'],
  'fl-military': ['plane-red', 'flightMilitary'],
};

/** Where a click on an aircraft takes the camera: close enough to see the ground it is crossing. */
const AIRCRAFT_FLIGHT_MIN_ZOOM = 7;
const AIRCRAFT_FLIGHT_MAX_ZOOM = 10;

/**
 * The selected aircraft's own layers: a ring and its live marker. Added the
 * first time an aircraft is selected, on top of everything else.
 */
function ensureAircraftLayers(map: maplibregl.Map) {
  if (!map.getSource('sel-ac-point')) map.addSource('sel-ac-point', { type: 'geojson', data: EMPTY_FC });
  // The flown leg behind the aircraft (from its readsb trace) and the filed or
  // projected path ahead of it — the "where it's going" line.
  if (!map.getSource('sel-ac-track')) map.addSource('sel-ac-track', { type: 'geojson', data: EMPTY_FC });
  if (!map.getSource('sel-ac-route')) map.addSource('sel-ac-route', { type: 'geojson', data: EMPTY_FC });
  if (!map.getLayer('sel-ac-track-line')) {
    map.addLayer({ id: 'sel-ac-track-line', type: 'line', source: 'sel-ac-track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#00e5ff', 'line-width': 1.5, 'line-opacity': 0.75 } });
  }
  if (!map.getLayer('sel-ac-route-line')) {
    map.addLayer({ id: 'sel-ac-route-line', type: 'line', source: 'sel-ac-route',
      filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!=', ['get', 'leg'], 'flown']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#00e5ff', 'line-width': 1.75, 'line-opacity': 0.85, 'line-dasharray': [2, 2] } });
  }
  if (!map.getLayer('sel-ac-route-flown')) {
    map.addLayer({ id: 'sel-ac-route-flown', type: 'line', source: 'sel-ac-route',
      filter: ['all', ['==', ['geometry-type'], 'LineString'], ['==', ['get', 'leg'], 'flown']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#00e5ff', 'line-width': 1, 'line-opacity': 0.22 } });
  }
  if (!map.getLayer('sel-ac-route-end')) {
    map.addLayer({ id: 'sel-ac-route-end', type: 'symbol', source: 'sel-ac-route', filter: ['==', ['geometry-type'], 'Point'], layout: {
      'text-field': ['get', 'label'], 'text-size': 10, 'text-font': ['Noto Sans Bold'],
      'text-offset': [0, -0.9], 'text-allow-overlap': true, 'text-ignore-placement': true,
    }, paint: { 'text-color': '#00e5ff', 'text-halo-color': '#000', 'text-halo-width': 1.5 } });
  }
  if (!map.getLayer('sel-ac-ring')) {
    map.addLayer({ id: 'sel-ac-ring', type: 'circle', source: 'sel-ac-point',
      paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 1.5, 'circle-stroke-color': '#00e5ff' } });
  }
  if (!map.getLayer('sel-ac-icon')) {
    map.addLayer({ id: 'sel-ac-icon', type: 'symbol', source: 'sel-ac-point', layout: {
      'icon-image': 'plane-cyan', 'icon-size': 1.25, 'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
    } });
  }
  if (!map.getLayer('sel-ac-label')) {
    map.addLayer({ id: 'sel-ac-label', type: 'symbol', source: 'sel-ac-point', layout: {
      'text-field': ['concat', ['get', 'callsign'], '\n', ['get', 'model']],
      'text-size': 9.5, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.8], 'text-line-height': 1.1,
      'text-allow-overlap': true, 'text-ignore-placement': true,
    }, paint: { 'text-color': '#00e5ff', 'text-halo-color': '#000', 'text-halo-width': 1.5 } });
  }
}

/*
 * Where a satellite click takes the camera. From world view it comes in to
 * about a continent, so the track is seen crossing the region; it never goes
 * so close that a geostationary marker (drawn 2,500 km up) ends up behind the
 * camera.
 */
const SAT_FLIGHT_MIN_ZOOM = 3;
const SAT_FLIGHT_MAX_ZOOM = 4.5;
/** A first live fix later than this leaves the camera alone: the operator may have moved on. */
const SAT_FLIGHT_REDIRECT_MS = 3000;

interface OsirisMapProps {
  data: any;
  activeLayers: Record<string, boolean>;
  onEntityClick?: (entity: any) => void;
  onMouseCoords?: (coords: { lat: number; lng: number }) => void;
  onRightClick?: (coords: { lat: number; lng: number }) => void;
  onViewStateChange?: (vs: { zoom: number; latitude: number }) => void;
  /** `alertId` also opens that Live Alert's pin once the camera arrives.
   *  `duration` overrides the default 2 s flight. */
  flyToLocation?: { lat: number; lng: number; zoom?: number; alertId?: string; duration?: number; ts: number } | null;
  /** Fires once, when the map has drawn its first complete frame. */
  onReady?: () => void;
  /** Which Live Alerts to pin — the reports the feed is showing. Null pins them all. */
  alertPinIds?: string[] | null;
  /** Temporal cutoff (ms): point layers carrying a `ts` prop hide newer features. */
  timeCutoff?: number | null;
  projection?: 'mercator' | 'globe';
  terrainEnabled?: boolean;
  terrainRetry?: number;
  terrainFocus?: number;
  onTerrainStatusChange?: (status: TerrainStatus) => void;
  /** Turns a layer off, from the power button on its box (Wind, Rain). */
  onLayerOff?: (key: string) => void;

  mapStyle?: string;
  sweepData?: any;
  scanTargets?: any[];
  demoMode?: boolean;
  theme?: 'core' | 'ghost';
  drawnPolygons?: Array<{ id: string; name: string; geojson: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.LineString>; color: string }>;
  arcgisLayers?: Array<{ id: string; title: string; geojson: any; color?: string; opacity?: number }>;
  /** ArcGIS panel terrain tools: lidar relief, the field workbench and the profile line. */
  lidar?: LidarMapOverlay | null;
  /** Active draw mode, or null when not drawing. */
  drawMode?: DrawMode | null;
  onDrawProgress?: (p: DrawProgress | null) => void;
  onDrawCancel?: () => void;
  /**
   * Undo / finish / cancel driven from a button rather than the keyboard.
   * Carries a seq so pressing the same button twice still registers.
   */
  drawCommand?: { action: DrawAction["type"]; seq: number } | null;
  onDrawComplete?: (result: DrawResult) => void;
  onMapCenter?: (coords: { lat: number; lng: number; bounds?: { west: number; south: number; east: number; north: number } }) => void;
  /** What the Live Transit layer can see, for the layer panel; null while it is off. */
  onTransitStatus?: (status: TransitStatus | null) => void;
  onTrafficStatus?: (status: TrafficStatus | null) => void;
  /** Active turn-by-turn route drawn as a line with origin/destination pins. */
  route?: {
    geometry: { type: 'LineString'; coordinates: [number, number][] };
    from: { lat: number; lng: number };
    to: { lat: number; lng: number };
    /** Unselected alternatives, drawn dimmed behind the active line. */
    alternates?: Array<{ type: 'LineString'; coordinates: [number, number][] }>;
    /** Highlighted portion for the step the operator has selected. */
    activeSegment?: [number, number][] | null;
  } | null;
  /** Live position from the browser — drawn as a pulsing dot with accuracy ring. */
  userLocation?: { lat: number; lng: number; accuracy?: number; heading?: number | null } | null;
  /** Keep the camera centred on userLocation as it moves. */
  followUser?: boolean;
  /** Fired when the operator pans/zooms/rotates while follow mode is on. */
  onFollowInterrupt?: () => void;
  /** Live navigation: tighter zoom and the map turned to face travel direction. */
  navigating?: boolean;
  /** Corroborated endpoint airports for watched aircraft, keyed by icao24. */
  aircraftAirports?: Record<string, Array<{ icao: string; iata?: string; city?: string; lat: number; lng: number }>>;
  /** Hands the page OI's globe layer, so a run draws without re-rendering the map. Null when it goes. */
  onOiGlobe?: (globe: OiGlobe | null) => void;
  /** A piece of OI's analysis was clicked: an arc ("link:<id>") or a point ("a:<actor>", "e:<event>"…); null for empty map. */
  onOiSelect?: (key: string | null) => void;
  /** The pointer is over a piece of OI's analysis, or has left it. */
  onOiHover?: (hover: OiHover | null) => void;
  /** OI's camera started or stopped following the run. */
  onOiFollow?: (following: boolean) => void;
  /** What OI Assist has marked on the map: found things, named places, a searched area. */
  oiHighlight?: Highlight | null;
  /** The cameras open on the camera wall, in their order there: each is ringed and numbered as its tile is. */
  pickedCameras?: { id: string; lat: number; lng: number }[];
}

function computeSolarTerminator(): [number, number][] {
  const now = new Date();
  const dayOfYear = Math.floor((now.getTime() - new Date(now.getFullYear(), 0, 0).getTime()) / 86400000);
  const declination = -23.44 * Math.cos((2 * Math.PI / 365) * (dayOfYear + 10));
  const decRad = declination * Math.PI / 180;
  const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60;
  const subsolarLng = (12 - utcHours) * 15;
  const points: [number, number][] = [];
  for (let lng = -180; lng <= 180; lng += 2) {
    const lngRad = (lng - subsolarLng) * Math.PI / 180;
    const lat = Math.atan(-Math.cos(lngRad) / Math.tan(decRad)) * 180 / Math.PI;
    points.push([lng, lat]);
  }
  const darkSide = declination >= 0 ? -90 : 90;
  points.push([180, darkSide]);
  points.push([-180, darkSide]);
  points.push(points[0]);
  return points;
}

const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] };
const NO_CAMERAS: { id: string; lat: number; lng: number }[] = [];

/** A colour, or an expression for one, as addLayer takes it. */
type LayerColor = NonNullable<Extract<Parameters<maplibregl.Map['addLayer']>[0], { type: 'circle' }>['paint']>['circle-color'];

/** A Live Alerts report as /api/news sends it — only the fields a pin reads. */
interface PinnedReport {
  id: string;
  alert_kind?: string;
  title: string;
  source_name: string;
  lean?: string | null;
  published: string;
  link?: string | null;
  coords?: [number, number] | null;
  place?: { name: string; label: string; precision: string } | null;
  media?: { kind?: string; video?: string | null; thumb?: string | null; duration?: string | null } | null;
}

/** A report posted this recently gets the pulsing ring. */
const ALERT_FRESH_MS = 15 * 60_000;

/** Two right-clicks count as one double right-click this close in time… */
const DOUBLE_RIGHT_MS = 500;
/** …and this close on screen, so a second click elsewhere starts afresh. */
const DOUBLE_RIGHT_SLOP_PX = 12;

/** What a pin carries: flat, as map feature properties must be. */
interface AlertPinProps {
  id: string;
  kind: AlertKind;
  /** Reports pinned to this same place, this one included. */
  stack: number;
  /** Posted in the last quarter of an hour. */
  fresh: boolean;
  title: string;
  source_name: string;
  lean: string;
  published: string;
  link: string;
  place_name: string;
  place_label: string;
  precision: string;
  media_kind: string;
  video: string;
  thumb: string;
  duration: string;
}

interface AlertPinFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: AlertPinProps;
}

function OsirisMap({ data, activeLayers, onEntityClick, onMouseCoords, onRightClick, onViewStateChange, onReady, flyToLocation, alertPinIds = null, timeCutoff = null, projection = 'globe', terrainEnabled = false, terrainRetry = 0, terrainFocus = 0, onTerrainStatusChange, onLayerOff, mapStyle = 'dark', sweepData, scanTargets = [], demoMode = false, theme = 'core', drawnPolygons = [], arcgisLayers = [], lidar = null, drawMode = null, onDrawComplete, onDrawProgress, onDrawCancel, drawCommand = null, onMapCenter, onTransitStatus, onTrafficStatus, route = null, userLocation = null, followUser = false, onFollowInterrupt, navigating = false, aircraftAirports = {}, onOiGlobe, onOiSelect, onOiHover, onOiFollow, oiHighlight = null, pickedCameras = NO_CAMERAS }: OsirisMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  /* The Live Alert pins currently drawn, and the opener for one of them, so
     the feed's locate button can land on a pin and open it. */
  const alertPinsRef = useRef<AlertPinFeature[]>([]);
  const openAlertPinRef = useRef<((id: string) => void) | null>(null);
  const [mapReady, setMapReady] = useState(false);

  // Do not replay an earlier explicit zoom request after theme/retry remounts.
  const lastTerrainFocus = useRef(terrainFocus);
  const wasNavigating = useRef(false);
  /**
   * What the map's own layers draw with, mirrored out of the `--map-*` custom
   * properties. Held in state rather than read at each use so a change re-runs
   * the recolour effects; held in a ref as well for the click handlers, which
   * are registered once on load and would otherwise close over the first value.
   */
  const [palette, setPalette] = useState<MapPalette>(MAP_DEFAULTS);
  const paletteRef = useRef(palette);
  useEffect(() => { paletteRef.current = palette; }, [palette]);
  const onReadyRef = useRef(onReady);
  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);
  const prevDrawnPolygonsRef = useRef<string[]>([]);
  const prevArcgisLayersRef = useRef<string[]>([]);
  const prevLidarRef = useRef<LidarMapOverlay | null>(null);
  const satLayerRef = useRef<ReturnType<typeof createSatelliteLayer> | null>(null);
  const cloudLayerRef = useRef<ReturnType<typeof createCloudLayer> | null>(null);
  const onOiGlobeRef = useRef(onOiGlobe);
  const onOiSelectRef = useRef(onOiSelect);
  const onOiHoverRef = useRef(onOiHover);
  const onOiFollowRef = useRef(onOiFollow);
  const oiGlobeRef = useRef<OiGlobe | null>(null);
  const netArcsRef = useRef<NetIntelArcs | null>(null);
  useEffect(() => {
    onOiGlobeRef.current = onOiGlobe;
    onOiSelectRef.current = onOiSelect;
    onOiHoverRef.current = onOiHover;
    onOiFollowRef.current = onOiFollow;
  }, [onOiGlobe, onOiSelect, onOiHover, onOiFollow]);
  // pick() returns an index into the array last handed to setPoints, so the
  // matching catalogue rows are kept in the same order to resolve it.
  const satRowsRef = useRef<SatelliteRow[]>([]);
  /** Index of the selected satellite in the array last handed to setPoints. */
  const satPickedRef = useRef<number | null>(null);
  /** The selection's NORAD id. The index moves whenever the catalogue is
   *  re-polled and re-filtered; the id does not, so it is what identifies the
   *  selection across a refresh and what discards a late orbit reply. */
  const satSelectedIdRef = useRef<string | null>(null);
  /** The flight to a clicked satellite: when it started and the zoom it is
   *  heading for, so the first live fix can finish it on the satellite. */
  const satFlightRef = useRef<{ at: number; zoom: number } | null>(null);
  const [selectedSat, setSelectedSat] = useState<SatelliteDetail | null>(null);

  /** Each second's live fix: the marker goes where the satellite is now, not
   *  where the catalogue last put it. The first fix also finishes the flight
   *  there, since the catalogue position can be minutes old. */
  const onSatLive = useCallback((s: SatState) => {
    const idx = satPickedRef.current;
    if (idx !== null) satLayerRef.current?.movePoint(idx, s);
    const flight = satFlightRef.current;
    satFlightRef.current = null;
    const map = mapRef.current;
    if (flight && map && performance.now() - flight.at < SAT_FLIGHT_REDIRECT_MS) {
      map.easeTo({ center: [s.lng, s.lat], zoom: flight.zoom, duration: 900 });
    }
  }, []);

  const [selectedAircraft, setSelectedAircraft] = useState<AircraftSelection | null>(null);
  /** The internet-radio station currently playing in the mini tuner bar. */
  const [radioNow, setRadioNow] = useState<{ name: string; url: string; country?: string } | null>(null);
  const radioAudioRef = useRef<HTMLAudioElement | null>(null);
  const stopRadio = useCallback(() => {
    radioAudioRef.current?.pause();
    radioAudioRef.current = null;
    setRadioNow(null);
  }, []);
  // No orphaned stream survives an unmount.
  useEffect(() => () => { radioAudioRef.current?.pause(); radioAudioRef.current = null; }, []);
  /** The flight to a clicked aircraft, so its first live fix can finish it where the aircraft really is. */
  const acFlightRef = useRef<{ at: number; zoom: number } | null>(null);
  /** The icao24 the route/track fetches belong to, so a late answer can't draw on a new selection. */
  const acHexRef = useRef<string | null>(null);
  /** The selected aircraft's callsign/type, for the label the moving marker carries. */
  const acPropsRef = useRef<{ callsign: string; model: string }>({ callsign: '', model: '' });
  /** Selects an aircraft: its own live marker takes over from the feed's, which would sit where the feed last put it. */
  const selectAircraft = useCallback((sel: AircraftSelection, icon: string, featureId: unknown) => {
    const map = mapRef.current;
    if (!map) return;
    ensureAircraftLayers(map);
    acHexRef.current = sel.icao24;
    acPropsRef.current = {
      callsign: sel.callsign || sel.icao24.toUpperCase(),
      model: [sel.feed.model, sel.feed.registration].filter(s => s && s !== 'Unknown' && s !== 'N/A').join(' · ') || (sel.feed.aircraft_category === 'heli' ? 'HELI' : ''),
    };
    map.setLayoutProperty('sel-ac-icon', 'icon-image', icon);
    map.setPaintProperty('sel-ac-ring', 'circle-stroke-color', sel.color);
    for (const id of Object.keys(FLIGHT_LAYERS)) {
      if (map.getLayer(id)) map.setFilter(id, ['!=', ['get', 'icao24'], featureId as string]);
      if (map.getLayer(`${id}-label`)) map.setFilter(`${id}-label`, ['!=', ['get', 'icao24'], featureId as string]);
    }
    if (map.getLayer('fl-trails')) map.setFilter('fl-trails', ['!=', ['get', 'icao24'], featureId as string]);
    if (map.getLayer('sel-ac-route-line')) map.setPaintProperty('sel-ac-route-line', 'line-color', sel.color);
    if (map.getLayer('sel-ac-track-line')) map.setPaintProperty('sel-ac-track-line', 'line-color', sel.color);
    if (map.getLayer('sel-ac-label')) map.setPaintProperty('sel-ac-label', 'text-color', sel.color);
    if (map.getLayer('sel-ac-route-end')) map.setPaintProperty('sel-ac-route-end', 'text-color', sel.color);
    setSelectedAircraft(sel);

    // Draw the path: the flown track behind and the route arc ahead. The feed
    // knows neither, so both come from the identity/route lookups the card
    // already uses; a missed route falls back to a heading projection.
    const hex = sel.icao24;
    const routeSrc = () => map.getSource('sel-ac-route') as maplibregl.GeoJSONSource | undefined;
    fetch(`/api/aircraft?icao24=${encodeURIComponent(hex)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        const src = map.getSource('sel-ac-track') as maplibregl.GeoJSONSource | undefined;
        if (!src || hex !== acHexRef.current) return;
        const track = Array.isArray(d?.track) ? d.track.filter((p: unknown) => Array.isArray(p) && p.length >= 2) : [];
        src.setData(track.length > 1
          ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track } }] }
          : EMPTY_FC);
      })
      .catch(() => {});
    const q = new URLSearchParams({
      callsign: sel.callsign.replace(/\s+/g, ''), icao24: hex,
      lat: String(sel.feed.lat), lng: String(sel.feed.lng), speed: String(sel.feed.speed_knots ?? 0),
    });
    fetch(`/api/flight-route?${q}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        const src = routeSrc();
        if (!src || hex !== acHexRef.current) return;
        if (d?.found && Array.isArray(d.arc) && d.arc.length > 1) {
          // Split the great-circle arc where it passes the aircraft: the leg
          // behind (origin→now) is drawn faint, the leg ahead (now→dest) bold —
          // otherwise the full line reads as if the jet could go either way.
          const pos: [number, number] = [sel.feed.lng, sel.feed.lat];
          let cut = 0, best = Infinity;
          d.arc.forEach((p: number[], i: number) => {
            const dd = (p[0] - pos[0]) ** 2 + (p[1] - pos[1]) ** 2;
            if (dd < best) { best = dd; cut = i; }
          });
          const feats: GeoJSON.Feature[] = [];
          if (cut > 0) feats.push({
            type: 'Feature', properties: { leg: 'flown' },
            geometry: { type: 'LineString', coordinates: [...d.arc.slice(0, cut + 1), pos] },
          });
          const ahead = [pos, ...d.arc.slice(cut + 1)];
          if (ahead.length > 1) feats.push({
            type: 'Feature', properties: { leg: 'remaining' },
            geometry: { type: 'LineString', coordinates: ahead },
          });
          for (const [end, p] of [['origin', d.origin], ['destination', d.destination]] as const) {
            if (p?.lat != null && p?.lng != null) feats.push({
              type: 'Feature', properties: { label: p.iata || p.icao || end },
              geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
            });
          }
          src.setData({ type: 'FeatureCollection', features: feats });
        } else {
          // No filed route — project 20 minutes ahead on the current heading.
          const gs = sel.feed.speed_knots;
          const deg = sel.feed.heading;
          if (!gs || deg == null) { src.setData(EMPTY_FC); return; }
          const ahead = travel(sel.feed.lat, sel.feed.lng, deg, gs * 1852 * (20 / 60));
          src.setData({ type: 'FeatureCollection', features: [{
            type: 'Feature', properties: { leg: 'remaining' },
            geometry: { type: 'LineString', coordinates: [[sel.feed.lng, sel.feed.lat], [ahead.lng, ahead.lat]] },
          }] });
        }
      })
      .catch(() => {});
  }, []);
  const clearAircraft = useCallback(() => {
    setSelectedAircraft(null);
    acHexRef.current = null;
    const map = mapRef.current;
    if (!map) return;
    for (const id of Object.keys(FLIGHT_LAYERS)) {
      if (map.getLayer(id)) map.setFilter(id, null);
      if (map.getLayer(`${id}-label`)) map.setFilter(`${id}-label`, null);
    }
    if (map.getLayer('fl-trails')) map.setFilter('fl-trails', null);
    for (const s of ['sel-ac-point', 'sel-ac-track', 'sel-ac-route']) {
      (map.getSource(s) as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY_FC);
    }
  }, []);
  /** Each second from the card: the aircraft where it is now. */
  const onAircraftMap = useCallback((st: AircraftMapState) => {
    const map = mapRef.current;
    const point = map?.getSource('sel-ac-point') as maplibregl.GeoJSONSource | undefined;
    if (!point) return;
    // The feed's position can be minutes old: the first live fix finishes the flight on the aircraft.
    const flight = acFlightRef.current;
    if (flight && st.live) {
      acFlightRef.current = null;
      if (performance.now() - flight.at < SAT_FLIGHT_REDIRECT_MS + 1000) map!.easeTo({ center: [st.lng, st.lat], zoom: flight.zoom, duration: 900 });
    }
    point.setData({ type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { heading: st.trackDeg ?? 0, ...acPropsRef.current }, geometry: { type: 'Point', coordinates: [st.lng, st.lat] },
    }] });
  }, []);

  /** Drops the selection: the ring and the readout together. Leaving one of
   *  them behind is what made a closed popup look like a still-selected
   *  satellite. */
  const clearSat = useCallback(() => {
    if (satPickedRef.current === null && satSelectedIdRef.current === null) return;
    satPickedRef.current = null;
    satSelectedIdRef.current = null;
    satLayerRef.current?.setSelected(null);
    setSelectedSat(null);
  }, []);
  const drawingCoordsRef = useRef<number[][]>([]);

  // Create aircraft icon on canvas (for WebGL symbol layer)
  const createIcon = useCallback((map: maplibregl.Map, id: string, color: string, size: number) => {
    if (map.hasImage(id)) return;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2, cy = size / 2;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size * 0.4);
    ctx.lineTo(cx - size * 0.12, cy + size * 0.1);
    ctx.lineTo(cx - size * 0.4, cy + size * 0.2);
    ctx.lineTo(cx - size * 0.4, cy + size * 0.3);
    ctx.lineTo(cx - size * 0.12, cy + size * 0.15);
    ctx.lineTo(cx, cy + size * 0.35);
    ctx.lineTo(cx + size * 0.12, cy + size * 0.15);
    ctx.lineTo(cx + size * 0.4, cy + size * 0.3);
    ctx.lineTo(cx + size * 0.4, cy + size * 0.2);
    ctx.lineTo(cx + size * 0.12, cy + size * 0.1);
    ctx.closePath();
    ctx.fill();
    map.addImage(id, { width: size, height: size, data: new Uint8Array(ctx.getImageData(0, 0, size, size).data) });
  }, []);

  const createDot = useCallback((map: maplibregl.Map, id: string, color: string, size: number) => {
    if (map.hasImage(id)) return;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(size/2, size/2, size/2 - 1, 0, Math.PI * 2);
    ctx.fill();
    map.addImage(id, { width: size, height: size, data: new Uint8Array(ctx.getImageData(0, 0, size, size).data) });
  }, []);

  useEffect(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;

    // ── DEMO MODE SPINNING ──
    let spinReq: number | undefined = undefined;
    let isSpinning = false;
    
    const startSpinning = () => {
      if (!map) return;
      isSpinning = true;
      let lastTime = performance.now();
      
      const frame = (time: number) => {
        if (!isSpinning) return;
        
        // Only spin if the user is not actively dragging or zooming the map
        if (!map.isMoving() && !map.isZooming()) {
          const dt = time - lastTime;
          const center = map.getCenter();
          // Adjust spin speed: 0.5 degrees per second
          center.lng += (0.5 * dt) / 1000;
          map.setCenter(center);
        }
        
        lastTime = time;
        spinReq = requestAnimationFrame(frame);
      };
      
      spinReq = requestAnimationFrame(frame);
    };

    if (demoMode) {
      startSpinning();
    } else {
      isSpinning = false;
      if (spinReq) cancelAnimationFrame(spinReq);
    }

    return () => {
      isSpinning = false;
      if (spinReq) cancelAnimationFrame(spinReq);
      if (typeof window !== 'undefined' && (window as any)._globeSpinTimer) {
        clearInterval((window as any)._globeSpinTimer);
      }
    };
  }, [mapReady, demoMode]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    
    /* CARTO's Dark Matter over the OpenStreetMap world map, from our own tile
       server through /api/basemap. CARTO, the previous source, refuses
       osirisai.live; its cached tiles stand in when our server can't deliver. */
    const origin = window.location.origin;
    const styleUrl = `${origin}/api/basemap/style`;

    const container = containerRef.current;
    maplibregl.setWorkerUrl(`/vendor/maplibre/${maplibregl.getVersion()}/maplibre-gl-worker.mjs`);
    maplibregl.addProtocol(BASEMAP_PROTOCOL, basemapTileLoader());
    /* Open on the whole globe, turned to the viewer's side of it. The UTC
       offset is a free, instant stand-in for longitude (15° an hour), so the
       fly-in to their city after the splash is a dive, not a spin round the
       planet. This used to open on Bulgaria at zoom 6.5 for everyone. */
    const facingLng = Math.max(-180, Math.min(180, -new Date().getTimezoneOffset() / 4));
    const baseOptions = {
      container,
      style: styleUrl,
      center: [facingLng, 20] as [number, number], zoom: 1.8, minZoom: 1.5, maxZoom: 18,
      /* The basemap is drawn from OpenStreetMap, and the places on it
         are searched and named through OpenStreetMap too. Both have to be
         credited on the map itself (issue #16). It is collapsed by default so
         it costs a corner icon, not the view. */
      attributionControl: {
        compact: true,
        // The style credits the map's makers and OSM; this credits where search
        // results and place names come from: Wikipedia, Wikidata, and GeoNames' list (CC BY 4.0).
        customAttribution: 'Places: <a href="https://www.wikipedia.org/" target="_blank" rel="noopener noreferrer">Wikipedia</a>, <a href="https://www.wikidata.org/" target="_blank" rel="noopener noreferrer">Wikidata</a>, <a href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer">GeoNames</a> (CC BY 4.0)',
      } as const,
      maxPitch: 85,
      // Basemap tiles load from our tile server, or from CARTO's cached copy when it can't deliver.
      transformRequest: (url: string) => ({ url: basemapRequestUrl(url, origin) }),
    };

    // MapLibre asks for a high-performance WebGL2 context and throws outright if it
    // cannot get one. Some machines refuse that exact request while still granting a
    // plainer one, so walk down to weaker requests before giving up. The WebGL1 rung
    // this used to have cannot come back: MapLibre 6's ContextType is 'webgl2' alone,
    // so machines that only ever managed WebGL1 are now out of reach either way.
    // Dropping antialias is the last rung left for a struggling GPU.
    const attributeFallbacks: maplibregl.MapOptions['canvasContextAttributes'][] = [
      undefined,
      { powerPreference: 'low-power', failIfMajorPerformanceCaveat: false },
      { powerPreference: 'low-power', failIfMajorPerformanceCaveat: false, antialias: false },
    ];

    let map: maplibregl.Map | undefined;
    for (const canvasContextAttributes of attributeFallbacks) {
      try {
        map = new maplibregl.Map(
          canvasContextAttributes ? { ...baseOptions, canvasContextAttributes } : baseOptions
        );
        break;
      } catch (e) {
        // A failed constructor leaves its canvas behind; the next attempt needs a clean container.
        container.innerHTML = '';
        if (canvasContextAttributes === attributeFallbacks[attributeFallbacks.length - 1]) throw e;
        console.warn('[OSIRIS] WebGL context rejected, retrying with weaker attributes:', e instanceof Error ? e.message : e);
      }
    }
    if (!map) return;

    map.on('load', () => {
      mapRef.current = map;

      /* Measure the container once the layout has settled. The constructor
         may have read it before it had a size, and a map that starts at the
         400x300 fallback never recovers on its own. */
      map.resize();

      // Theme colors
      const isGhost = theme === 'ghost';
      const phantomPurple = '#B388FF';
      const phantomDark = '#1A0040';
      /* The first paint reads the same `--map-*` properties the recolour
         effects below push in later. Deriving them from `theme` here as well
         is what let the two drift: the effect's ghost palette was four
         distinct violets, this block's was one, and whichever ran last won. */
      const bootStyle = getComputedStyle(document.body);
      const boot = readMapPalette(name => bootStyle.getPropertyValue(name));
      const cameraColor = boot.cctv;
      const flightCom = boot.flightCivil;
      const flightPriv = boot.flightPrivate;
      const flightGov = boot.flightGov;
      const flightMil = boot.flightMilitary;

      // Create icons — OSIRIS Unified Palette
      createIcon(map, 'plane-cyan', flightCom, 24);   
      createIcon(map, 'plane-green', flightPriv, 24);   
      createIcon(map, 'plane-pink', flightGov, 24);    
      createIcon(map, 'plane-red', flightMil, 24);     
      createIcon(map, 'plane-grey', boot.flightUnknown, 24);
      createDot(map, 'dot-gold', isGhost ? phantomPurple : '#D4AF37', 8);
      createDot(map, 'dot-red', isGhost ? phantomPurple : '#D32F2F', 10);
      createDot(map, 'dot-orange', isGhost ? phantomPurple : '#E65100', 10);
      createDot(map, 'dot-green', isGhost ? phantomPurple : '#26A69A', 10);
      createDot(map, 'dot-fire', isGhost ? phantomPurple : '#E65100', 10);
      createDot(map, 'dot-cctv', cameraColor, 10);

      const sources = ['flights','military','jets','private-fl','satellites','earthquakes','gdelt','day-night','cctv','fires','weather','infrastructure','maritime','maritime-choke','maritime-ships','live-news','conflict-zones', 'war-alerts-targets', 'war-alerts-lines', 'balloons', 'radiation', 'ip-sweep-devices', 'ip-sweep-pulse', 'ip-sweep-connections', 'scan-targets', 'sdk-entities', 'sdk-links', 'malware-nodes', 'malware-new', 'cyber-heads', 'gdelt-events', 'cf-outages', 'cf-attacks', 'alert-pins', 'cctv-picked','air-quality','aq-stations',
      'osm-dams', 'osm-datacenters', 'osm-military', 'osm-airports', 'osm-cities', 'disputed-areas',
      'borders-countries', 'borders-provinces', 'osm-places',
      'gnss', 'cyclones', 'launches', 'fire-perimeters', 'radio', 'drone-airspace', 'ghost-maps', 'petabencana', 'portwatch', 'emergencies', 'disease', 'ucdp', 'displacement', 'windy-webcams', 'ukmto', 'advisories', 'sanctions', 'weather-alerts', 'refugees', 'unrest', 'instability', 'svc-status', 'sanctioned-assets', 'tv-channels', 'flight-trails'];
      sources.forEach(s => map.addSource(s, { type: 'geojson', data: EMPTY_FC }));

      // DeFlock ALPR cameras — hourly MVT extracts, served with open CORS so
      // the browser reads the tiles straight from dontgetflocked.com.
      for (const cc of ['us', 'ca']) map.addSource(`alpr-${cc}`, { type: 'vector', url: `https://tiles.dontgetflocked.com/cameras-${cc}-hourly.json` });

      // Panoramax street-level imagery — open coverage tiles, CORS-free like
      // ALPR. Sequences draw as lines z7+, individual photos as dots z14+.
      map.addSource('panoramax', { type: 'vector', maxzoom: 15, tiles: ['https://api.panoramax.xyz/api/map/{z}/{x}/{y}.mvt'] });

      // Mapillary street-level coverage — same idea, second provider. The
      // token stays behind our proxy; dense cities serve ~10 MB z14 tiles.
      map.addSource('mapillary', { type: 'vector', maxzoom: 14, tiles: ['/api/mapillary/{z}/{x}/{y}.pbf'] });

      // NASA GIBS near-real-time true-color imagery — VIIRS NOAA-20 250 m,
      // refreshed daily; 'default' time serves the newest completed day.
      map.addSource('gibs-imagery', { type: 'raster', tileSize: 256, attribution: 'Imagery: NASA GIBS · VIIRS NOAA-20', tiles: [
        'https://gibs-a.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
        'https://gibs-b.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
        'https://gibs-c.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
      ]});
      map.addLayer({ id: 'gibs-imagery-tiles', type: 'raster', source: 'gibs-imagery', paint: {
        'raster-opacity': 0.9, 'raster-fade-duration': 300,
      }});

      // ── FLIGHT ROUTE VISUALIZATION SOURCES & LAYERS ──

      // Warning icon generator (parameterized — eliminates 3x copy-paste)
      const createWarningIcon = (id: string, color: string) => {
        const s = 20;
        const c = document.createElement('canvas');
        c.width = s; c.height = s;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(s/2, 1);
        ctx.lineTo(s - 1, s - 1);
        ctx.lineTo(1, s - 1);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('!', s/2, s - 4);
        map.addImage(id, { width: s, height: s, data: new Uint8Array(ctx.getImageData(0, 0, s, s).data) });
      };
      createWarningIcon('warn-icon', '#D32F2F');
      createWarningIcon('warn-orange', '#E65100');
      createWarningIcon('warn-yellow', '#F9A825');

      map.addLayer({ id: 'conflict-icons', type: 'symbol', source: 'conflict-zones', layout: {
        'icon-image': ['match', ['get','severity'], 'war','warn-icon', 'high','warn-orange', 'warn-yellow'],
        'icon-size': ['interpolate',['linear'],['zoom'], 1,0.6, 4,0.8, 8,1],
        'icon-allow-overlap': true,
        'text-field': ['get','label'],
        'text-size': ['interpolate',['linear'],['zoom'], 1,7, 4,9, 8,11],
        'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.4],
        'text-allow-overlap': false,
      }, paint: {
        'text-color': ['match', ['get','severity'], 'war','#D32F2F', 'high','#E65100', '#F9A825'],
        'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.9,
      }});


      // Day/Night
      map.addLayer({ id: 'day-night-fill', type: 'fill', source: 'day-night', paint: { 'fill-color': isGhost ? '#0D0030' : '#000022', 'fill-opacity': 0.35 }});

      // Earthquakes — amber threat spectrum
      map.addLayer({ id: 'eq-circles', type: 'circle', source: 'earthquakes', paint: {
        'circle-radius': ['interpolate',['linear'],['get','magnitude'], 2.5,4, 5,12, 7,24],
        'circle-color': ['interpolate',['linear'],['get','magnitude'], 2.5,'#F9A825', 4,'#E65100', 6,'#D32F2F'],
        'circle-opacity': 0.55, 'circle-blur': 0.3, 'circle-stroke-width': 1, 'circle-stroke-color': '#F9A825', 'circle-stroke-opacity': 0.25,
      }});
      map.addLayer({ id: 'eq-label', type: 'symbol', source: 'earthquakes', filter: ['>=',['get','magnitude'],4.5], layout: {
        'text-field': ['concat','M',['to-string',['get','magnitude']]], 'text-size': 9, 'text-font': ['Noto Sans Regular'], 'text-offset': [0,1.5],
      }, paint: { 'text-color': '#F9A825', 'text-halo-color': '#000', 'text-halo-width': 1 }});

      // Fires — burnt sienna
      map.addLayer({ id: 'fires-heat', type: 'circle', source: 'fires', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2, 5,4, 10,8],
        'circle-color': '#E65100', 'circle-opacity': 0.45, 'circle-blur': 0.5,
      }});

      // CCTV — outer glow ring (black/white depending on theme)
      map.addLayer({ id: 'cctv-glow', type: 'circle', source: 'cctv', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,5, 5,8, 10,14, 14,20],
        'circle-color': '#000000', 'circle-opacity': 0.35, 'circle-blur': 1,
      }});
      // CCTV — main dot
      map.addLayer({ id: 'cctv-dots', type: 'circle', source: 'cctv', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3, 5,5, 10,8, 14,12],
        'circle-color': cameraColor, 'circle-opacity': 0.9,
        'circle-stroke-width': 2.5, 'circle-stroke-color': '#000000', 'circle-stroke-opacity': 0.9,
      }});
      // CCTV — labels at zoom 10+
      map.addLayer({ id: 'cctv-label', type: 'symbol', source: 'cctv', minzoom: 10, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.8], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': cameraColor, 'text-halo-color': '#000000', 'text-halo-width': 1.5, 'text-opacity': 0.8 }});
      // CCTV — the cameras open on the camera wall: a ring, and the number of their tile
      const picked = bootStyle.getPropertyValue('--gold-primary').trim() || '#D4AF37';
      map.addLayer({ id: 'cctv-picked-ring', type: 'circle', source: 'cctv-picked', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,7, 5,9, 10,13, 14,17],
        'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 2, 'circle-stroke-color': picked,
      }});
      map.addLayer({ id: 'cctv-picked-slot', type: 'symbol', source: 'cctv-picked', layout: {
        'text-field': ['to-string', ['get','slot']], 'text-size': 11, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, -1.6], 'text-allow-overlap': true, 'text-ignore-placement': true,
      }, paint: { 'text-color': picked, 'text-halo-color': '#000000', 'text-halo-width': 2 }});

      // GDELT



      // ══ NETWORK INTEL — Live Malware (abuse.ch) — crimson threat ══
      map.addLayer({ id: 'malware-glow', type: 'circle', source: 'malware-nodes', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,6, 5,12, 10,20],
        'circle-color': '#D32F2F', 'circle-opacity': 0.06, 'circle-blur': 0.5,
      }});
      /* Sized by how many listings (panels, ports) point at the host. A box
         running nine panels and one running a single one are not the same
         thing. */
      map.addLayer({ id: 'malware-dots', type: 'circle', source: 'malware-nodes', paint: {
        /* A zoom expression has to be the top-level input to the interpolate,
           so the activity scaling lives in the output stops rather than
           multiplying two curves together. sqrt keeps a host with 80 listings
           from dwarfing the map — it reads about three times the single-listing
           dot, not eighty. */
        'circle-radius': ['interpolate',['linear'],['zoom'],
          1,  ['interpolate',['linear'],['sqrt',['max',['get','listings'],1]], 1,1.6, 3,2.4, 9,4],
          5,  ['interpolate',['linear'],['sqrt',['max',['get','listings'],1]], 1,3.2, 3,4.8, 9,8],
          10, ['interpolate',['linear'],['sqrt',['max',['get','listings'],1]], 1,4.8, 3,7.2, 9,12],
        ],
        'circle-color': '#D32F2F',
        'circle-opacity': 0.9,
        'circle-stroke-width': 1, 'circle-stroke-color': '#000000', 'circle-stroke-opacity': 0.8,
      }});
      /* Arrival beacon — expands and fades over the minute after a detection
         is pushed, then the feature drops out of the source entirely. */
      map.addLayer({ id: 'malware-new-ring', type: 'circle', source: 'malware-new', paint: {
        'circle-radius': 8,
        'circle-color': 'transparent',
        'circle-stroke-color': '#FF1744',
        'circle-stroke-width': 2,
        'circle-stroke-opacity': ['interpolate',['linear'],['get','age'], 0,0.9, 1,0],
      }});
      map.addLayer({ id: 'malware-label', type: 'symbol', source: 'malware-nodes', minzoom: 5, layout: {
        'text-field': ['get','malware'], 'text-size': 8, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.5], 'text-max-width': 10, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#D32F2F', 'text-halo-color': '#111', 'text-halo-width': 1.5, 'text-opacity': 0.85 }});

      // Network Intel's links between these hosts are OI arcs: see lib/net-intel-arcs.

      /* ══ BOTNET C2 INFRASTRUCTURE — one dot per listed server ══
         Feodo Tracker lists where a C2 is hosted and whether it still
         answers; researchers' posts say an address was serving as a C2 when
         they posted. Neither records an attacker, a victim or an attack, so a
         dot coloured by what the source says — online, offline or reported —
         is the whole of what is observed. Hosts of one family are joined by
         Network Intel's arcs, as on the malware layer. */
      map.addLayer({ id: 'cyber-heads', type: 'circle', source: 'cyber-heads', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2.5, 5,4, 10,6],
        'circle-color': ['match', ['get','status'], 'online', '#FF6D00', 'reported', '#FFAB40', '#555555'],
        'circle-opacity': 0.95,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#333', 'circle-stroke-opacity': 0.9,
      }});
      map.addLayer({ id: 'cyber-labels', type: 'symbol', source: 'cyber-heads', minzoom: 3, layout: {
        'text-field': ['get','malware'], 'text-size': 9, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.5], 'text-max-width': 10, 'text-allow-overlap': false,
      }, paint: { 'text-color': ['match', ['get','status'], 'online', '#FF6D00', 'reported', '#FFAB40', '#8A8880'], 'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.85 }});

      map.addLayer({ id: 'gdelt-dots', type: 'circle', source: 'gdelt', paint: {
        'circle-radius': 4, 'circle-color': '#D32F2F', 'circle-opacity': 0.5, 'circle-stroke-width': 1, 'circle-stroke-color': '#D32F2F', 'circle-stroke-opacity': 0.25,
      }});

      /* ── GDELT 2.0 Events — coloured by CAMEO QuadClass so cooperation and
         conflict are separable at a glance, sized by article volume. ── */
      map.addLayer({ id: 'gdelt-events-dots', type: 'circle', source: 'gdelt-events', paint: {
        'circle-radius': ['interpolate',['linear'],['get','articles'], 1,3, 10,5, 50,8, 200,12],
        'circle-color': ['match',['get','quad'],
          1,'#00E676',   // verbal cooperation
          2,'#00E5FF',   // material cooperation
          3,'#FF9500',   // verbal conflict
          4,'#FF3D3D',   // material conflict
          '#9B978E'],
        'circle-opacity': 0.75,
        'circle-stroke-width': 1,
        'circle-stroke-color': '#000000',
        'circle-stroke-opacity': 0.6,
      }});

      /* ── Cloudflare Radar — internet outages (country-scoped) ── */
      map.addLayer({ id: 'cf-outage-halo', type: 'circle', source: 'cf-outages', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,14, 5,26, 10,40],
        'circle-color': '#FFB300', 'circle-opacity': 0.12, 'circle-blur': 0.9,
      }});
      map.addLayer({ id: 'cf-outage-dots', type: 'circle', source: 'cf-outages', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,4, 5,6, 10,9],
        // Resolved outages read cooler than ongoing ones.
        'circle-color': ['case',['get','ongoing'],'#FFB300','#8B7325'],
        'circle-opacity': 0.9,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#000000', 'circle-stroke-opacity': 0.7,
      }});
      map.addLayer({ id: 'cf-outage-label', type: 'symbol', source: 'cf-outages', minzoom: 3, layout: {
        'text-field': ['get','country_name'], 'text-size': 9, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.4], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#FFB300', 'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.85 }});

      /* ── Cloudflare Radar — layer-3 attack origin share ── */
      map.addLayer({ id: 'cf-attack-dots', type: 'circle', source: 'cf-attacks', paint: {
        'circle-radius': ['interpolate',['linear'],['get','share'], 0,4, 5,9, 20,16, 50,24],
        'circle-color': '#FF3D3D', 'circle-opacity': 0.35, 'circle-blur': 0.3,
        'circle-stroke-width': 1, 'circle-stroke-color': '#FF3D3D', 'circle-stroke-opacity': 0.7,
      }});
      map.addLayer({ id: 'cf-attack-label', type: 'symbol', source: 'cf-attacks', minzoom: 2, layout: {
        'text-field': ['concat',['get','country'],' ',['to-string',['get','share']],'%'],
        'text-size': 9, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.6], 'text-allow-overlap': false,
      }, paint: { 'text-color': '#FF6B6B', 'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.9 }});

      // Weather Events (NASA EONET) — deep violet
      map.addLayer({ id: 'weather-glow', type: 'circle', source: 'weather', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,12, 5,20, 10,30],
        'circle-color': '#7E57C2', 'circle-opacity': 0.08, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'weather-dots', type: 'circle', source: 'weather', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,5, 5,8, 10,14],
        'circle-color': ['match', ['get','icon'], 'cyclone','#7E57C2', 'volcano','#D32F2F', '#7E57C2'],
        'circle-opacity': 0.75,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#7E57C2', 'circle-stroke-opacity': 0.35,
      }});
      // An NWS title is the whole headline ("… issued … until … by NWS …"): the dot is labelled with the alert type; the card has the rest.
      map.addLayer({ id: 'weather-label', type: 'symbol', source: 'weather', layout: {
        'text-field': ['case', ['==', ['get','provider'], 'NOAA/NWS'], ['coalesce', ['get','type'], ['get','title']], ['get','title']], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 2], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#7E57C2', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.8 }});

      // Nuclear Infrastructure — teal / amber risk
      map.addLayer({ id: 'infra-glow', type: 'circle', source: 'infrastructure', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,8, 5,14, 10,22],
        'circle-color': ['case', ['in', 'SEISMIC RISK', ['get', 'status']], '#E65100', '#26A69A'],
        'circle-opacity': 0.08, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'infra-dots', type: 'circle', source: 'infrastructure', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,4, 5,6, 10,10],
        'circle-color': ['case', 
          ['in', 'SEISMIC RISK', ['get', 'status']], '#E65100',
          ['==', ['get','status'], 'Active Conflict Zone'], '#D32F2F', 
          ['in', 'Decommission', ['get', 'status']], '#546E7A', 
          ['==', ['get','status'], 'Under Construction'], '#FFA726', 
          '#26A69A'
        ],
        'circle-opacity': 0.75,
        'circle-stroke-width': 1.5, 'circle-stroke-color': ['case', ['in', 'SEISMIC RISK', ['get', 'status']], '#E65100', '#26A69A'], 'circle-stroke-opacity': 0.35,
      }});
      map.addLayer({ id: 'infra-label', type: 'symbol', source: 'infrastructure', minzoom: 5, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 2], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': ['case', ['in', 'SEISMIC RISK', ['get', 'status']], '#E65100', '#26A69A'], 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});

      // OSM site datasets — dams, data centres, named military sites (api/osm-sites).
      map.addLayer({ id: 'osm-dams-dots', type: 'circle', source: 'osm-dams', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2.5, 8,5, 14,8],
        'circle-color': '#4FC3F7', 'circle-opacity': 0.8,
        'circle-stroke-width': 1, 'circle-stroke-color': '#4FC3F7', 'circle-stroke-opacity': 0.3,
      }});
      map.addLayer({ id: 'osm-dams-label', type: 'symbol', source: 'osm-dams', minzoom: 8, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.8], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#4FC3F7', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});
      map.addLayer({ id: 'osm-dc-dots', type: 'circle', source: 'osm-datacenters', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2, 8,4, 14,7],
        'circle-color': '#AB47BC', 'circle-opacity': 0.8,
        'circle-stroke-width': 1, 'circle-stroke-color': '#AB47BC', 'circle-stroke-opacity': 0.3,
      }});
      map.addLayer({ id: 'osm-dc-label', type: 'symbol', source: 'osm-datacenters', minzoom: 9, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.8], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#AB47BC', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});
      map.addLayer({ id: 'osm-mil-dots', type: 'circle', source: 'osm-military', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,1.8, 8,3.5, 14,6],
        'circle-color': '#EF5350', 'circle-opacity': 0.75,
        'circle-stroke-width': 1, 'circle-stroke-color': '#EF5350', 'circle-stroke-opacity': 0.3,
      }});
      map.addLayer({ id: 'osm-mil-label', type: 'symbol', source: 'osm-military', minzoom: 9, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.8], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#EF5350', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});

      // Airports (OurAirports) and cities ≥15k pop (Wikidata), plus Natural
      // Earth disputed areas drawn as hatched-style fills with outlines.
      map.addLayer({ id: 'osm-air-dots', type: 'circle', source: 'osm-airports', minzoom: 4, paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 4,1.5, 8,3.5, 14,6],
        'circle-color': '#FFB300', 'circle-opacity': 0.8,
        'circle-stroke-width': 1, 'circle-stroke-color': '#FFB300', 'circle-stroke-opacity': 0.3,
      }});
      map.addLayer({ id: 'osm-air-label', type: 'symbol', source: 'osm-airports', minzoom: 7, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.6], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#FFB300', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});
      map.addLayer({ id: 'osm-city-dots', type: 'circle', source: 'osm-cities', minzoom: 3, paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 3,1.2, 8,2.5, 14,4],
        'circle-color': '#B0BEC5', 'circle-opacity': 0.7,
      }});
      map.addLayer({ id: 'osm-city-label', type: 'symbol', source: 'osm-cities', minzoom: 5, layout: {
        'text-field': ['get','name'], 'text-size': 10, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.2], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#CFD8DC', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.75 }});
      map.addLayer({ id: 'disputed-areas-fill', type: 'fill', source: 'disputed-areas', paint: {
        'fill-color': '#FF6D00', 'fill-opacity': 0.12,
      }});
      map.addLayer({ id: 'disputed-areas-line', type: 'line', source: 'disputed-areas', paint: {
        'line-color': '#FF6D00', 'line-width': 1.5, 'line-dasharray': [2, 1.5], 'line-opacity': 0.8,
      }});
      map.addLayer({ id: 'disputed-areas-label', type: 'symbol', source: 'disputed-areas', minzoom: 3, layout: {
        'text-field': ['get','name'], 'text-size': 10, 'text-font': ['Noto Sans Regular'],
        'text-transform': 'uppercase', 'text-max-width': 12, 'text-allow-overlap': false,
        'symbol-placement': 'point',
      }, paint: { 'text-color': '#FF8A50', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.75 }});

      // Natural Earth boundaries — countries always visible, provinces from z3.
      // The faint fill exists to catch clicks; the basemap already labels, so
      // these layers stay outlines rather than re-drawing names.
      map.addLayer({ id: 'borders-countries-fill', type: 'fill', source: 'borders-countries', paint: {
        'fill-color': '#7C8DB0', 'fill-opacity': 0.05,
      }});
      map.addLayer({ id: 'borders-countries-line', type: 'line', source: 'borders-countries', paint: {
        'line-color': '#8FA3CF', 'line-width': ['interpolate',['linear'],['zoom'], 1,0.6, 6,1.2], 'line-opacity': 0.6,
      }});
      map.addLayer({ id: 'borders-provinces-fill', type: 'fill', source: 'borders-provinces', minzoom: 3, paint: {
        'fill-color': '#6B7A9E', 'fill-opacity': 0.04,
      }});
      map.addLayer({ id: 'borders-provinces-line', type: 'line', source: 'borders-provinces', minzoom: 3, paint: {
        'line-color': '#6B7A9E', 'line-width': ['interpolate',['linear'],['zoom'], 3,0.4, 8,1], 'line-opacity': 0.55,
        'line-dasharray': [3, 2],
      }});
      map.addLayer({ id: 'osm-places-dots', type: 'circle', source: 'osm-places', minzoom: 3, paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 3,1.4, 8,3, 14,5],
        'circle-color': '#4DB6AC', 'circle-opacity': 0.75,
      }});
      map.addLayer({ id: 'osm-places-label', type: 'symbol', source: 'osm-places', minzoom: 4, layout: {
        'text-field': ['get','name'], 'text-size': 10, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.3], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#80CBC4', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.75 }});

      // GNSS interference — H3 hexes coloured by share of aircraft reporting
      // degraded navigation accuracy (gpsjam.org banding).
      map.addLayer({ id: 'gnss-cells-fill', type: 'fill', source: 'gnss', paint: {
        'fill-color': ['match', ['get','band'], 'high','#E8453A', 'medium','#FFC453', '#2FBF71'],
        'fill-opacity': ['match', ['get','band'], 'high',0.28, 'medium',0.16, 0.05],
      }});
      map.addLayer({ id: 'gnss-cells-line', type: 'line', source: 'gnss', paint: {
        'line-color': ['match', ['get','band'], 'high','#E8453A', 'medium','#FFC453', '#2FBF71'],
        'line-width': 0.6, 'line-opacity': ['match', ['get','band'], 'high',0.9, 'medium',0.6, 0.2],
      }});

      // ALPR surveillance cameras (DeFlock hourly extract) — one circle layer
      // per country extract, coloured by vendor brand.
      for (const cc of ['us', 'ca']) map.addLayer({ id: `alpr-${cc}-dots`, type: 'circle', source: `alpr-${cc}`, 'source-layer': 'cameras', minzoom: 3, paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 1.4, 8, 2.6, 12, 4.5, 15, 7],
        'circle-color': ['match', ['downcase', ['coalesce', ['get', 'brand'], '']],
          'flock', '#FF3355', 'flock safety', '#FF3355',
          'motorola', '#AB47BC', 'motorola solutions', '#AB47BC',
          'vigilant', '#FF9800', 'vigilant solutions', '#FF9800',
          'genetec', '#26A69A', '#FF7096'],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.5, 8, 0.85],
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 0.7,
      }});

      // Wildfire perimeters — actual burn boundaries (NIFC WFIGS). Less
      // contained = hotter fill; fully contained fades toward ember grey.
      map.addLayer({ id: 'perimeters-fill', type: 'fill', source: 'fire-perimeters', paint: {
        'fill-color': '#FF5722',
        'fill-opacity': ['interpolate', ['linear'], ['coalesce', ['get', 'pctContained'], 0], 0, 0.35, 100, 0.10],
      }});
      map.addLayer({ id: 'perimeters-line', type: 'line', source: 'fire-perimeters', paint: {
        'line-color': '#FF7043', 'line-width': 1.4, 'line-opacity': 0.9,
      }});
      map.addLayer({ id: 'perimeters-label', type: 'symbol', source: 'fire-perimeters', minzoom: 6, layout: {
        'text-field': ['get', 'name'], 'text-size': 11, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-offset': [0, 0], 'text-anchor': 'center', 'text-optional': true,
      }, paint: { 'text-color': '#FFCCBC', 'text-halo-color': '#0B0F14', 'text-halo-width': 1.2 } });

      // Broadcast radio stations — coloured by category; click tunes in.
      map.addLayer({ id: 'radio-dots', type: 'circle', source: 'radio', minzoom: 2.5, paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 2.5, 2, 8, 4, 14, 7],
        'circle-color': ['match', ['get', 'cat'],
          'scanner', '#FF3355', 'aviation', '#4DD0E1', 'marine', '#42A5F5',
          'emergency', '#FFB300', 'news', '#FFD54F', '#9575CD'],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 2.5, 0.55, 8, 0.85],
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 0.8,
      }});
      map.addLayer({ id: 'radio-label', type: 'symbol', source: 'radio', minzoom: 10, layout: {
        'text-field': ['get', 'name'], 'text-size': 10, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 10,
      }, paint: { 'text-color': '#D1C4E9', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // FAA special-use airspace — prohibited zones solid red, restricted amber.
      map.addLayer({ id: 'airspace-fill', type: 'fill', source: 'drone-airspace', paint: {
        'fill-color': ['match', ['get', 'type'], 'prohibited', '#E8453A', '#FFA726'],
        'fill-opacity': ['match', ['get', 'type'], 'prohibited', 0.16, 0.10],
      }});
      map.addLayer({ id: 'airspace-line', type: 'line', source: 'drone-airspace', paint: {
        'line-color': ['match', ['get', 'type'], 'prohibited', '#E8453A', '#FFA726'],
        'line-width': 1.2, 'line-opacity': 0.8, 'line-dasharray': [3, 2],
      }});
      map.addLayer({ id: 'airspace-label', type: 'symbol', source: 'drone-airspace', minzoom: 7, layout: {
        'text-field': ['get', 'name'], 'text-size': 10, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
        'text-optional': true,
      }, paint: { 'text-color': '#FFAB91', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // TomTom live traffic flow — vector tiles proxied same-origin at
      // /api/traffic-flow (key stays server-side). Level = current/free-flow
      // speed (legacy `traffic_level`, Orbis `relative_speed`); same buckets
      // and colors as the simulated congestion lines.
      map.addSource('traffic-live', { type: 'vector', minzoom: 8, maxzoom: 16, tiles: [
        `${window.location.origin}/api/traffic-flow/{z}/{x}/{y}.pbf`,
      ]});
      map.addLayer({ id: 'traffic-live-lines', type: 'line', source: 'traffic-live', 'source-layer': 'Traffic flow', minzoom: 8,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': ['case',
            ['any', ['==', ['get', 'road_closure'], true], ['==', ['get', 'road_closure'], 'true']], '#7F1D1D',
            ['>=', ['coalesce', ['get', 'traffic_level'], ['get', 'relative_speed'], 1], 0.85], '#2FBF71',
            ['>=', ['coalesce', ['get', 'traffic_level'], ['get', 'relative_speed'], 1], 0.55], '#FFC453',
            '#E8453A'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 12, 3, 16, 7],
          'line-opacity': 0.85,
        }});

      // GhostMaps (S2 Underground) — KML style props first, product color as
      // fallback so unstyled placemarks still separate by product.
      const gmColor: any = ['coalesce',
        ['get', 'icon-color'], ['get', 'stroke'], ['get', 'fill'],
        ['match', ['get', 'product'],
          'cip', '#4FC3F7', 'kinetic-30d', '#FF7043', 'border-crisis', '#AB47BC',
          'iran-cip', '#66BB6A', 'iran-kinetic', '#EF5350', 'yemen-flot', '#FFA726',
          '#26A69A']];
      map.addLayer({ id: 'ghostmaps-fill', type: 'fill', source: 'ghost-maps',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': gmColor, 'fill-opacity': ['*', ['coalesce', ['get', 'fill-opacity'], 1], 0.15] } });
      map.addLayer({ id: 'ghostmaps-line', type: 'line', source: 'ghost-maps',
        filter: ['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'Polygon']],
        paint: { 'line-color': gmColor, 'line-width': ['coalesce', ['get', 'stroke-width'], 1.5], 'line-opacity': ['coalesce', ['get', 'stroke-opacity'], 0.8] } });
      map.addLayer({ id: 'ghostmaps-points', type: 'circle', source: 'ghost-maps',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-color': gmColor, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 2, 6, 4, 12, 6],
          'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1, 'circle-opacity': 0.9 } });
      map.addLayer({ id: 'ghostmaps-label', type: 'symbol', source: 'ghost-maps', minzoom: 8,
        filter: ['==', ['geometry-type'], 'Point'],
        layout: { 'text-field': ['get', 'name'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 0.9], 'text-optional': true },
        paint: { 'text-color': '#B0BEC5', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Panoramax street-level coverage — cyan tracks where open street
      // photos exist; photo dots appear deep-zoomed (pictures live at z15).
      map.addLayer({ id: 'panoramax-lines', type: 'line', source: 'panoramax', 'source-layer': 'sequences', minzoom: 7, paint: {
        'line-color': '#26C6DA', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 1, 12, 2, 15, 3],
        'line-opacity': 0.75,
      } });
      map.addLayer({ id: 'panoramax-pics', type: 'circle', source: 'panoramax', 'source-layer': 'pictures', minzoom: 14, paint: {
        'circle-radius': 3, 'circle-color': '#26C6DA',
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1, 'circle-opacity': 0.95,
      } });

      // Mapillary — brand-green tracks + photo dots alongside Panoramax cyan.
      map.addLayer({ id: 'mapillary-seq', type: 'line', source: 'mapillary', 'source-layer': 'sequence', minzoom: 5, paint: {
        'line-color': '#05CB63', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 12, 2, 15, 3],
        'line-opacity': 0.7,
      } });
      map.addLayer({ id: 'mapillary-imgs', type: 'circle', source: 'mapillary', 'source-layer': 'image', minzoom: 13, paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2, 15, 3.5], 'circle-color': '#05CB63',
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1, 'circle-opacity': 0.95,
      } });

      // PetaBencana — crowdsourced Indonesian disaster reports (CogniCity/BNPB).
      // Colored by disaster_type; confirmed reports get a stronger ring.
      const pbColor: any = ['match', ['get', 'disaster_type'],
        'flood', '#42A5F5', 'fire', '#FF7043', 'haze', '#BDB76B', 'wind', '#4DD0E1',
        'volcano', '#EF5350', 'earthquake', '#F9A825', 'road', '#90A4AE', '#AB47BC'];
      map.addLayer({ id: 'petabencana-dots', type: 'circle', source: 'petabencana', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 3, 6, 5, 12, 7],
        'circle-color': pbColor, 'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1,
      } });
      map.addLayer({ id: 'petabencana-label', type: 'symbol', source: 'petabencana', minzoom: 8,
        layout: { 'text-field': ['get', 'disaster_type'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.0], 'text-optional': true },
        paint: { 'text-color': '#B0BEC5', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Air quality — CAMS model grid (US AQI band colors, faint global field).
      const aqiColor: any = ['step', ['get','aqi'],
        '#00E400', 50, '#E1BE00', 100, '#FF7E00', 150, '#FF0000', 200, '#8F3F97', 300, '#7E0023'];
      map.addLayer({ id: 'aq-dots', type: 'circle', source: 'air-quality', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 2, 4, 4, 8, 7],
        'circle-color': aqiColor, 'circle-opacity': 0.45,
      } });
      // Real OpenAQ monitors — brighter, stroked, value label when zoomed.
      map.addLayer({ id: 'aq-stations-dots', type: 'circle', source: 'aq-stations', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 4, 8, 8, 13, 11],
        'circle-color': aqiColor, 'circle-opacity': 0.92,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      } });
      map.addLayer({ id: 'aq-stations-label', type: 'symbol', source: 'aq-stations', minzoom: 6,
        layout: { 'text-field': ['get','aqi'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.2], 'text-optional': true },
        paint: { 'text-color': '#ECEFF1', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // PortWatch chokepoints — daily vessel transits (IMF). Indonesia-adjacent
      // straits glow amber; the rest stay steel.
      map.addLayer({ id: 'portwatch-dots', type: 'circle', source: 'portwatch', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 5, 5, 8, 10, 12],
        'circle-color': ['case', ['get','indonesia_adjacent'], '#FFB300', '#4FC3F7'],
        'circle-opacity': 0.85,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'portwatch-label', type: 'symbol', source: 'portwatch', minzoom: 3,
        layout: { 'text-field': ['get','name'], 'text-size': 10, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#ECEFF1', 'text-halo-color': '#0B0F14', 'text-halo-width': 1.2 } });

      // Aircraft emergencies — squawk 7700/7600/7500 (adsb.lol). Red pulse.
      map.addLayer({ id: 'emergencies-dots', type: 'circle', source: 'emergencies', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 6, 8, 10],
        'circle-color': ['match', ['get','emergency'], 'general', '#FF1744', 'nordo', '#FF9100', 'unlawful', '#D500F9', '#FF1744'],
        'circle-opacity': 0.95, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'emergencies-label', type: 'symbol', source: 'emergencies', minzoom: 5,
        layout: { 'text-field': ['coalesce', ['get','flight'], ['get','registration'], '—'], 'text-size': 10, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.4], 'text-optional': true },
        paint: { 'text-color': '#FFCDD2', 'text-halo-color': '#0B0F14', 'text-halo-width': 1.2 } });

      // WHO Disease Outbreak News — red-orange dots at country centroid.
      map.addLayer({ id: 'disease-dots', type: 'circle', source: 'disease', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 6, 6, 10],
        'circle-color': '#E91E63', 'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'disease-label', type: 'symbol', source: 'disease', minzoom: 3,
        layout: { 'text-field': ['get','disease_short'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#F8BBD0', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // UCDP armed-conflict events — death-scaled red dots.
      map.addLayer({ id: 'ucdp-dots', type: 'circle', source: 'ucdp', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','deaths_total'], 0, 4, 10, 8, 100, 14],
        'circle-color': '#B71C1C', 'circle-opacity': 0.85,
        'circle-stroke-color': '#FFCDD2', 'circle-stroke-width': 1,
      }});
      map.addLayer({ id: 'ucdp-label', type: 'symbol', source: 'ucdp', minzoom: 5,
        layout: { 'text-field': ['concat', ['get','deaths_total'], ' dead'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#EF9A9A', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // IOM DTM displacement flows — amber dots.
      map.addLayer({ id: 'displacement-dots', type: 'circle', source: 'displacement', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','figures'], 0, 4, 10000, 9, 100000, 15],
        'circle-color': '#FB8C00', 'circle-opacity': 0.85,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'displacement-label', type: 'symbol', source: 'displacement', minzoom: 4,
        layout: { 'text-field': ['get','admin1'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#FFE0B2', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Windy webcams — global public cams, viewport-scoped clusters.
      // Dot grows with clusterSize so dense areas read as bigger markers.
      map.addLayer({ id: 'webcams-dots', type: 'circle', source: 'windy-webcams', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','cluster_size'], 1, 3.5, 5, 5.5, 25, 10],
        'circle-color': '#4DD0E1', 'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'webcams-label', type: 'symbol', source: 'windy-webcams', minzoom: 9,
        layout: { 'text-field': ['get','city'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#B2EBF2', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // UKMTO maritime incidents — reported attacks/advisories at sea.
      // Severe flags (casualty/fire/sunk) burn red; routine reports stay ember.
      map.addLayer({ id: 'ukmto-dots', type: 'circle', source: 'ukmto', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 4, 5, 7, 10, 11],
        'circle-color': ['case',
          ['any', ['get','casualty'], ['get','fire'], ['get','sunk']], '#FF1744',
          '#FF8A65'],
        'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'ukmto-label', type: 'symbol', source: 'ukmto', minzoom: 4,
        layout: { 'text-field': ['get','place_short'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#FFCCBC', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Travel advisories — one dot per country at its centroid, coloured by
      // the US State Dept level (grey = alert/warning only, no level).
      map.addLayer({ id: 'advisory-dots', type: 'circle', source: 'advisories', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','level'], 0, 7, 1, 7, 2, 9, 3, 11, 4, 14],
        'circle-color': ['match', ['get','level'], 4, '#FF3D3D', 3, '#FF9100', 2, '#FFD700', 1, '#4CAF50', '#78909C'],
        'circle-opacity': 0.85,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'advisory-label', type: 'symbol', source: 'advisories', minzoom: 2,
        layout: { 'text-field': ['get','country'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.4], 'text-optional': true },
        paint: { 'text-color': '#CFD8DC', 'text-halo-color': '#0B0F14', 'text-halo-width': 1.1 } });

      // OFAC SDN sanctions pressure — purple dots scaled by listed entities.
      map.addLayer({ id: 'sanctions-dots', type: 'circle', source: 'sanctions', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','count'], 0, 5, 50, 8, 500, 13, 6000, 19],
        'circle-color': '#9575CD', 'circle-opacity': 0.8,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'sanctions-label', type: 'symbol', source: 'sanctions', minzoom: 1,
        layout: { 'text-field': ['concat', ['get','country'], ' · ', ['get','count']], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.4], 'text-optional': true },
        paint: { 'text-color': '#D1C4E9', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Sanctioned vessels & aircraft — OFAC SDN assets joined onto live
      // AIS/ADS-B positions; red = live fix, hollow amber = flag-country
      // centroid approximation.
      map.addLayer({ id: 'sanc-asset-dots', type: 'circle', source: 'sanctioned-assets', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 3.5, 5, 6, 10, 9],
        'circle-color': ['case', ['get','live'], '#FF3D3D', '#FF9100'],
        'circle-opacity': ['case', ['get','live'], 0.95, 0.55],
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.4,
      }});
      map.addLayer({ id: 'sanc-asset-label', type: 'symbol', source: 'sanctioned-assets', minzoom: 4,
        layout: { 'text-field': ['get','name'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#FFAB91', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Live TV channels — iptv-org catalogue pinned at country centroids.
      map.addLayer({ id: 'tvchan-dots', type: 'circle', source: 'tv-channels', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 3, 5, 5, 10, 8],
        'circle-color': '#64B5F6', 'circle-opacity': 0.8,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.2,
      }});
      map.addLayer({ id: 'tvchan-label', type: 'symbol', source: 'tv-channels', minzoom: 3,
        layout: { 'text-field': ['get','name'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#BBDEFB', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Weather alerts — NWS (US) + WMO SWIC (global) official warnings.
      // Colour follows the CAP severity ladder.
      map.addLayer({ id: 'wxalert-dots', type: 'circle', source: 'weather-alerts', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 4, 5, 6, 10, 9],
        'circle-color': ['match', ['get','severity'],
          'Extreme', '#D50000', 'Severe', '#FF6D00', 'Moderate', '#FFC400', 'Minor', '#FFEE58', '#90A4AE'],
        'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.2,
      }});
      map.addLayer({ id: 'wxalert-label', type: 'symbol', source: 'weather-alerts', minzoom: 5,
        layout: { 'text-field': ['get','event'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#FFE082', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // UNHCR refugees — teal dots scaled by people of concern per origin.
      map.addLayer({ id: 'refugee-dots', type: 'circle', source: 'refugees', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','total'], 0, 4, 100000, 8, 1000000, 13, 7000000, 19],
        'circle-color': '#4DB6AC', 'circle-opacity': 0.85,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'refugee-label', type: 'symbol', source: 'refugees', minzoom: 3,
        layout: { 'text-field': ['concat', ['get','country'], ' · ', ['get','total_k']], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.4], 'text-optional': true },
        paint: { 'text-color': '#B2DFDB', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // ACLED unrest — protests and riots; red edge when fatalities.
      map.addLayer({ id: 'unrest-dots', type: 'circle', source: 'unrest', paint: {
        'circle-radius': ['interpolate', ['linear'], ['get','fatalities'], 0, 4, 1, 6, 10, 9, 50, 13],
        'circle-color': ['case', ['>', ['get','fatalities'], 0], '#FF1744', '#EC407A'],
        'circle-opacity': 0.85,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.2,
      }});
      map.addLayer({ id: 'unrest-label', type: 'symbol', source: 'unrest', minzoom: 6,
        layout: { 'text-field': ['get','location'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#F8BBD0', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Country Instability Index — choropleth over admin-0, scored 0-100.
      map.addLayer({ id: 'instability-fill', type: 'fill', source: 'instability', paint: {
        'fill-color': ['interpolate', ['linear'], ['get','score'],
          0, '#1B5E20', 25, '#9E9D24', 45, '#F9A825', 65, '#E65100', 85, '#B71C1C'],
        'fill-opacity': 0.32,
      }});
      map.addLayer({ id: 'instability-label', type: 'symbol', source: 'instability', minzoom: 2,
        layout: { 'symbol-placement': 'point',
          'text-field': ['concat', ['get','country'], ' · ', ['get','score']], 'text-size': 10, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-optional': true },
        paint: { 'text-color': '#FFCCBC', 'text-halo-color': '#0B0F14', 'text-halo-width': 1.2 } });

      // Cloud provider status — dots at HQ, lit by indicator.
      map.addLayer({ id: 'svc-dots', type: 'circle', source: 'svc-status', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 5, 5, 7, 10, 9],
        'circle-color': ['match', ['get','indicator'],
          'critical', '#D50000', 'major', '#FF3D00', 'minor', '#FFC400',
          'maintenance', '#40C4FF', 'none', '#69F0AE', '#78909C'],
        'circle-opacity': 0.9,
        'circle-stroke-color': '#0B0F14', 'circle-stroke-width': 1.5,
      }});
      map.addLayer({ id: 'svc-label', type: 'symbol', source: 'svc-status', minzoom: 3,
        layout: { 'text-field': ['get','name'], 'text-size': 9, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'],
          'text-offset': [0, 1.3], 'text-optional': true },
        paint: { 'text-color': '#B0BEC5', 'text-halo-color': '#0B0F14', 'text-halo-width': 1 } });

      // Tropical cyclones — forecast cone, forecast + past track, eye marker.
      map.addLayer({ id: 'cyclones-cone', type: 'fill', source: 'cyclones', paint: {
        'fill-color': '#F4511E', 'fill-opacity': 0.10,
      }, filter: ['==', ['get','role'], 'cone']});
      map.addLayer({ id: 'cyclones-cone-line', type: 'line', source: 'cyclones', paint: {
        'line-color': '#F4511E', 'line-width': 1.2, 'line-dasharray': [2, 2], 'line-opacity': 0.7,
      }, filter: ['==', ['get','role'], 'cone']});
      map.addLayer({ id: 'cyclones-past', type: 'line', source: 'cyclones', paint: {
        'line-color': '#FFAB91', 'line-width': 1.2, 'line-dasharray': [1.5, 2], 'line-opacity': 0.5,
      }, filter: ['==', ['get','role'], 'past']});
      map.addLayer({ id: 'cyclones-track', type: 'line', source: 'cyclones', paint: {
        'line-color': '#FF7043', 'line-width': 1.6, 'line-opacity': 0.85,
      }, filter: ['==', ['get','role'], 'track']});
      map.addLayer({ id: 'cyclones-dots', type: 'circle', source: 'cyclones', filter: ['==', ['get','role'], 'eye'], paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3, 6,7, 12,12],
        'circle-color': ['interpolate',['linear'],['get','kt'], 30,'#FFB74D', 60,'#FF7043', 100,'#E53935', 140,'#B71C1C'],
        'circle-opacity': 0.9, 'circle-stroke-width': 1.5, 'circle-stroke-color': '#FFF', 'circle-stroke-opacity': 0.4,
      }});
      map.addLayer({ id: 'cyclones-label', type: 'symbol', source: 'cyclones', filter: ['==', ['get','role'], 'eye'], layout: {
        'text-field': ['concat', ['get','name'], '  ', ['get','cls']],
        'text-size': 10, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.6],
        'text-max-width': 14, 'text-allow-overlap': true,
      }, paint: { 'text-color': '#FF8A65', 'text-halo-color': '#000', 'text-halo-width': 1.5 }});

      // Launch pads — upcoming orbital launches (Launch Library 2).
      map.addLayer({ id: 'launches-dots', type: 'circle', source: 'launches', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2.5, 6,5, 12,9],
        'circle-color': '#FF7043', 'circle-opacity': 0.9,
        'circle-stroke-width': 1.2, 'circle-stroke-color': '#FF7043', 'circle-stroke-opacity': 0.4,
      }});
      map.addLayer({ id: 'launches-label', type: 'symbol', source: 'launches', minzoom: 4, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.5], 'text-max-width': 16, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#FFAB91', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.8 }});

      // Satellites.
      // Every satellite is drawn once, by the custom 3D layer below, at its
      // altitude. These two circle layers are kept defined — the source feeds
      // the 3D layer and other code refers to them — but hidden: drawing the
      // same satellite both flat on the ground and again up at altitude is
      // what made the map read as half 2D and half 3D.
      // Hit-testing is handled by the 3D layer's own GPU pick pass, since
      // queryRenderedFeatures cannot see into a custom WebGL layer.
      map.addLayer({ id: 'sat-glow', type: 'circle', source: 'satellites', layout: { visibility: 'none' }, paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3, 5,6], 'circle-color': ['get','color'], 'circle-opacity': 0.3, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'sat-dots', type: 'circle', source: 'satellites', layout: { visibility: 'none' }, paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,1.5, 5,3], 'circle-color': ['get','color'], 'circle-opacity': 1.0,
      }});
      // The spacecraft themselves, lifted to their orbit.
      if (!map.getLayer('sat-3d')) {
        satLayerRef.current = createSatelliteLayer('sat-3d');
        map.addLayer(satLayerRef.current as any);
      }

      // Maritime — ports & naval bases — ocean teal
      map.addLayer({ id: 'maritime-glow', type: 'circle', source: 'maritime', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,6, 5,12, 10,20],
        'circle-color': ['match', ['get','type'], 'naval','#D32F2F', 'energy','#E65100', '#26C6DA'],
        'circle-opacity': 0.08, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'maritime-dots', type: 'circle', source: 'maritime', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3, 5,5, 10,9],
        'circle-color': ['match', ['get','type'], 'naval','#D32F2F', 'energy','#E65100', '#26C6DA'],
        'circle-opacity': 0.8,
        'circle-stroke-width': 1.5, 'circle-stroke-color': ['match', ['get','type'], 'naval','#D32F2F', 'energy','#E65100', '#26C6DA'], 'circle-stroke-opacity': 0.35,
      }});
      map.addLayer({ id: 'maritime-label', type: 'symbol', source: 'maritime', minzoom: 4, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.8], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#26C6DA', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.7 }});

      // Maritime chokepoints — amber threat spectrum
      map.addLayer({ id: 'choke-glow', type: 'circle', source: 'maritime-choke', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,10, 5,18, 10,28],
        'circle-color': '#E65100', 'circle-opacity': 0.1, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'choke-dots', type: 'circle', source: 'maritime-choke', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,4, 5,7, 10,12],
        'circle-color': ['match', ['get','risk'], 'CRITICAL','#D32F2F', 'HIGH','#E65100', 'ELEVATED','#F9A825', '#26A69A'],
        'circle-opacity': 0.85,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#E65100', 'circle-stroke-opacity': 0.4,
      }});
      map.addLayer({ id: 'choke-label', type: 'symbol', source: 'maritime-choke', minzoom: 3, layout: {
        'text-field': ['get','name'], 'text-size': 10, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 2], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#E65100', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.9 }});

      // Live News — muted rose
      map.addLayer({ id: 'news-glow', type: 'circle', source: 'live-news', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,8, 5,14, 10,22],
        'circle-color': '#EC407A', 'circle-opacity': 0.08, 'circle-blur': 1,
      }});
      // A television: two aerials, a rose cabinet with a dark screen, two feet.
      // Drawn at twice the size and added at pixelRatio 2 so it stays sharp.
      if (!map.hasImage('news-tv')) {
        const s = 48, c = document.createElement('canvas');
        c.width = s; c.height = s;
        const ctx = c.getContext('2d')!;
        const rounded = (x: number, y: number, w: number, h: number, r: number) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
        const shape = (color: string, grow: number) => {
          ctx.strokeStyle = color; ctx.lineWidth = 3 + grow * 2; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(24, 13); ctx.lineTo(15, 4); ctx.moveTo(24, 13); ctx.lineTo(33, 4);
          ctx.moveTo(14, 40); ctx.lineTo(12, 44); ctx.moveTo(34, 40); ctx.lineTo(36, 44); ctx.stroke();
          ctx.fillStyle = color; rounded(5 - grow, 13 - grow, 38 + grow * 2, 27 + grow * 2, 5 + grow); ctx.fill();
        };
        shape('#000', 1.5);
        shape('#EC407A', 0);
        ctx.fillStyle = '#1a0a10'; rounded(10, 18, 28, 17, 3); ctx.fill();
        map.addImage('news-tv', { width: s, height: s, data: new Uint8Array(ctx.getImageData(0, 0, s, s).data) }, { pixelRatio: 2 });
      }
      map.addLayer({ id: 'news-dots', type: 'symbol', source: 'live-news', layout: {
        'icon-image': 'news-tv', 'icon-size': ['interpolate',['linear'],['zoom'], 1,0.6, 5,0.8, 10,1],
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      }, paint: { 'icon-opacity': 0.9 }});
      map.addLayer({ id: 'news-label', type: 'symbol', source: 'live-news', minzoom: 4, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 2], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#EC407A', 'text-halo-color': '#000', 'text-halo-width': 1, 'text-opacity': 0.8 }});

      // Live Alert pins — a report at the place it names, coloured by what it describes
      const alertColor: LayerColor = ['match', ['get','kind'], 'rocket', ALERT_KINDS.rocket.color, 'event', ALERT_KINDS.event.color, ALERT_KINDS.news.color];
      map.addLayer({ id: 'alert-pin-glow', type: 'circle', source: 'alert-pins', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,7, 6,14, 10,22],
        'circle-color': alertColor, 'circle-opacity': 0.16, 'circle-blur': 0.8,
      }});
      map.addLayer({ id: 'alert-pin-dots', type: 'circle', source: 'alert-pins', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3.5, 6,6, 10,8],
        'circle-color': alertColor,
        // A region is placed less exactly than a town, so it is drawn as a ring.
        'circle-opacity': ['case', ['==', ['get','precision'], 'region'], 0.15, 0.95],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': ['match', ['get','precision'], 'region', alertColor, '#0A0A0A'] as LayerColor,
      }});
      // A report just in, and the pin a popup is open on, each get a ring.
      map.addLayer({ id: 'alert-pin-pulse', type: 'circle', source: 'alert-pins', filter: ['==', ['get','fresh'], true], paint: {
        'circle-radius': 9, 'circle-color': 'transparent',
        'circle-stroke-color': alertColor as never, 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.7,
      }});
      map.addLayer({ id: 'alert-pin-selected', type: 'circle', source: 'alert-pins', filter: ['==', ['get','id'], ''], paint: {
        'circle-radius': 13, 'circle-color': 'transparent',
        'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.85,
      }});
      map.addLayer({ id: 'alert-pin-label', type: 'symbol', source: 'alert-pins', minzoom: 5, layout: {
        // "Riyadh ·3" when three reports name the same town.
        'text-field': ['case', ['>', ['get','stack'], 1],
          ['concat', ['get','place_name'], ' ·', ['to-string', ['get','stack']]],
          ['get','place_name']],
        'text-size': 10, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': alertColor, 'text-halo-color': '#000', 'text-halo-width': 1.2, 'text-opacity': 0.9 }});

      // ══ IP SWEEP — Neighborhood device visualization ══
      map.addLayer({ id: 'sweep-connections', type: 'line', source: 'ip-sweep-connections', paint: {
        'line-color': ['get', 'color'], 'line-width': 1, 'line-opacity': 0.3, 'line-dasharray': [2, 4],
      }});
      map.addLayer({ id: 'sweep-pulse-ring', type: 'circle', source: 'ip-sweep-pulse', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 8,40, 12,80, 16,160],
        'circle-color': 'transparent', 'circle-opacity': 0.6,
        'circle-stroke-width': 2, 'circle-stroke-color': '#FF3D3D', 'circle-stroke-opacity': 0.4,
      }});
      map.addLayer({ id: 'sweep-device-glow', type: 'circle', source: 'ip-sweep-devices', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 8,8, 12,16, 16,30],
        'circle-color': ['get', 'color'], 'circle-opacity': 0.15, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'sweep-device-dots', type: 'circle', source: 'ip-sweep-devices', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 8,3, 12,6, 16,10],
        'circle-color': ['get', 'color'], 'circle-opacity': 0.95,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#FFFFFF', 'circle-stroke-opacity': 0.6,
      }});
      map.addLayer({ id: 'sweep-device-labels', type: 'symbol', source: 'ip-sweep-devices', minzoom: 13, layout: {
        'text-field': ['concat', ['get', 'device_type'], '\n', ['get', 'ip']],
        'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 2.2], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: {
        'text-color': ['get', 'color'], 'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.9,
      }});

      // ══ SCAN TARGETS — Geolocated individual scans ══
      map.addLayer({ id: 'scan-targets-glow', type: 'circle', source: 'scan-targets', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,12, 5,25, 10,40],
        'circle-color': '#D32F2F', 'circle-opacity': 0.15, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'scan-targets-dots', type: 'circle', source: 'scan-targets', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,5, 5,8, 10,12],
        'circle-color': '#D32F2F', 'circle-opacity': 0.9,
        'circle-stroke-width': 1.5, 'circle-stroke-color': '#ECEFF1', 'circle-stroke-opacity': 0.7,
      }});
      map.addLayer({ id: 'scan-targets-label', type: 'symbol', source: 'scan-targets', layout: {
        'text-field': ['get', 'id'], 'text-size': 11, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 2], 'text-max-width': 14, 'text-allow-overlap': false,
      }, paint: { 'text-color': '#D32F2F', 'text-halo-color': '#000', 'text-halo-width': 1.5, 'text-opacity': 0.9 }});

      // Flight layers (WebGL symbol — GPU rendered, handles 50K+ smooth)
      const flightLayers = [
        { id: 'fl-commercial', src: 'flights', icon: 'plane-cyan' },
        { id: 'fl-private', src: 'private-fl', icon: 'plane-green' },
        { id: 'fl-jets', src: 'jets', icon: 'plane-pink' },
        { id: 'fl-military', src: 'military', icon: 'plane-red' },
      ];
      flightLayers.forEach(l => {
        map.addLayer({ id: l.id, type: 'symbol', source: l.src, layout: {
          'icon-image': l.icon, 'icon-size': ['interpolate',['linear'],['zoom'], 1,0.4, 5,0.7, 10,1],
          'icon-rotate': ['get','heading'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
        }, paint: { 'icon-opacity': 0.85 }});
      });

      // Heading projection: a short dash ahead of each airborne aircraft along
      // its track. Length comes from ground speed so slow movers stay stubby.
      map.addLayer({ id: 'fl-trails', type: 'line', source: 'flight-trails', minzoom: 4,
        layout: { 'line-cap': 'round' }, paint: {
        'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 8, 1.4],
        'line-opacity': 0.5, 'line-dasharray': [2.5, 2],
      }});

      // Callsign + type at the zooms where individual aircraft are readable.
      ['fl-commercial','fl-private','fl-jets','fl-military'].forEach(id => {
        map.addLayer({ id: `${id}-label`, type: 'symbol', source: id === 'fl-commercial' ? 'flights' : id === 'fl-private' ? 'private-fl' : id === 'fl-jets' ? 'jets' : 'military',
          minzoom: 7, layout: {
          'text-field': ['concat', ['get', 'callsign'], '\n', ['get', 'model']],
          'text-size': 8.5, 'text-font': ['Noto Sans Regular'], 'text-offset': [0, 1.4], 'text-line-height': 1.1,
          'text-allow-overlap': false, 'text-optional': true,
        }, paint: { 'text-color': '#ECEFF1', 'text-halo-color': '#000', 'text-halo-width': 1.2, 'text-opacity': 0.85 }});
      });

      // Route layers are added later (after setMapReady) so they render on top of everything.

      // Balloons (moving entities)
      map.addLayer({ id: 'balloon-dots', type: 'circle', source: 'balloons', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,3, 5,5, 10,7],
        'circle-color': ['get', 'color'],
        'circle-opacity': 0.8,
        'circle-stroke-width': 1, 'circle-stroke-color': '#fff', 'circle-stroke-opacity': 0.5,
      }});
      map.addLayer({ id: 'balloon-label', type: 'symbol', source: 'balloons', minzoom: 4, layout: {
        'text-field': ['get','callsign'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.2], 'text-max-width': 12, 'text-allow-overlap': false,
      }, paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#000', 'text-halo-width': 1 }});

      // Radiation — violet base, threat spectrum for danger/warning
      map.addLayer({ id: 'rad-glow', type: 'circle', source: 'radiation', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,10, 5,20, 10,40],
        'circle-color': ['match', ['get','status'], 'DANGER','#D32F2F', 'WARNING','#E65100', '#7E57C2'],
        'circle-opacity': 0.12, 'circle-blur': 1,
      }});
      map.addLayer({ id: 'rad-dots', type: 'circle', source: 'radiation', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,4, 5,6, 10,8],
        'circle-color': ['match', ['get','status'], 'DANGER','#D32F2F', 'WARNING','#E65100', '#7E57C2'],
        'circle-opacity': 0.85,
        'circle-stroke-width': 1.5, 'circle-stroke-color': ['match', ['get','status'], 'DANGER','#D32F2F', 'WARNING','#E65100', '#7E57C2'], 'circle-stroke-opacity': 0.35,
      }});
      map.addLayer({ id: 'rad-label', type: 'symbol', source: 'radiation', minzoom: 5, layout: {
        'text-field': ['concat', ['to-string', ['get','reading']], ' nSv/h'], 'text-size': 9, 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 1.5], 'text-allow-overlap': false,
      }, paint: { 'text-color': ['match', ['get','status'], 'DANGER','#D32F2F', 'WARNING','#E65100', '#7E57C2'], 'text-halo-color': '#000', 'text-halo-width': 1 }});

      // ══ OSIRIS SDK — Lattice Intelligence Mesh ══
      // Polybolos Style: Delicate, translucent, steel-blue splined mesh

      // ── SEA domain (Distinct Solid Lines) ──
      // Removed glow to match the clean, diagrammatic look of submarinecablemap.com
      map.addLayer({ id: 'sdk-sea', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'SEA'], paint: {
        'line-color': ['coalesce', ['get', 'color'], '#1976D2'], // Single solid color from properties
        'line-width': ['interpolate',['linear'],['zoom'], 1, 0.8, 5, 1.5, 10, 2.5],
        'line-opacity': ['interpolate',['linear'],['zoom'], 1, 0.3, 5, 0.5, 10, 0.7],
      }});

      // ── AIR domain (Steel Gray / Cyan) ──
      map.addLayer({ id: 'sdk-air-atmo', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'AIR'], paint: {
        'line-color': '#4DD0E1',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 1.5, 5, 5, 10, 8],
        'line-opacity': 0.04,
        'line-blur': 3,
      }});
      map.addLayer({ id: 'sdk-air-glow', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'AIR'], paint: {
        'line-color': '#80DEEA',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 0.8, 5, 2, 10, 4],
        'line-opacity': ['interpolate',['linear'],['zoom'], 1, 0.08, 5, 0.12, 10, 0.18],
        'line-blur': 1,
      }});
      map.addLayer({ id: 'sdk-air', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'AIR'], paint: {
        'line-color': '#B2EBF2',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 0.15, 5, 0.6, 10, 1.2],
        'line-opacity': ['interpolate',['linear'],['zoom'], 1, 0.2, 5, 0.35, 10, 0.5],
      }});

      // ── INTEL domain (Deep Steel / Violet) ──
      map.addLayer({ id: 'sdk-intel-atmo', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'INTEL'], paint: {
        'line-color': '#7986CB',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 2.5, 5, 7, 10, 12],
        'line-opacity': 0.06,
        'line-blur': 5,
      }});
      map.addLayer({ id: 'sdk-intel-glow', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'INTEL'], paint: {
        'line-color': '#9FA8DA',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 1.2, 5, 3, 10, 6],
        'line-opacity': ['interpolate',['linear'],['zoom'], 1, 0.12, 5, 0.18, 10, 0.25],
        'line-blur': 2,
      }});
      map.addLayer({ id: 'sdk-intel', type: 'line', source: 'sdk-links', filter: ['==',['get','domain'],'INTEL'], paint: {
        'line-color': '#C5CAE9',
        'line-width': ['interpolate',['linear'],['zoom'], 1, 0.3, 5, 1, 10, 2],
        'line-opacity': ['interpolate',['linear'],['zoom'], 1, 0.3, 5, 0.45, 10, 0.7],
      }});

      // Maritime Ships (moving entities) — ocean teal family
      map.addLayer({ id: 'ship-dots', type: 'circle', source: 'maritime-ships', paint: {
        'circle-radius': ['interpolate',['linear'],['zoom'], 1,2, 5,4, 10,6],
        'circle-color': ['match', ['get','type'], 'military','#D32F2F', 'tanker','#E65100', 'cargo','#26C6DA', '#B0BEC5'],
        'circle-opacity': 0.75,
      }});
      map.addLayer({ id: 'ship-label', type: 'symbol', source: 'maritime-ships', minzoom: 5, layout: {
        'text-field': ['get','name'], 'text-size': 9, 'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.2], 'text-allow-overlap': false,
      }, paint: { 'text-color': ['match', ['get','type'], 'military','#D32F2F', 'tanker','#E65100', 'cargo','#26C6DA', '#B0BEC5'], 'text-halo-color': '#000', 'text-halo-width': 1 }});


      setMapReady(true);
      // 'load' means the style parsed; 'idle' means the tiles are drawn.
      // The splash waits for the second, so it lifts onto a finished globe.
      map.once('idle', () => onReadyRef.current?.());
      // Dev-only handle. The map is otherwise unreachable from the console,
      // which makes interaction bugs guesswork rather than diagnosis.
      if (process.env.NODE_ENV === 'development') (window as any).__osirisMap = map;
    });

    // Events
    let lastMove = 0;
    map.on('mousemove', e => {
      const now = Date.now();
      if (now - lastMove > 100) {
        lastMove = now;
        onMouseCoords?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });
    /* The region dossier opens on a double right-click: two within
       DOUBLE_RIGHT_MS and a few pixels of each other. A single right-click
       was too easy to make by accident — it opened a panel and set off a
       place lookup and a country's worth of Wikidata requests. A touch
       long-press is already deliberate, so on a phone one still opens it;
       asking for two there would make it all but unreachable. */
    let lastRightClick: { at: number; x: number; y: number } | null = null;
    map.on('contextmenu', e => {
      e.preventDefault();
      const open = () => onRightClick?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      if ((e.originalEvent as PointerEvent).pointerType === 'touch') { open(); return; }

      const now = performance.now();
      const { x, y } = e.point;
      const isSecond = lastRightClick !== null
        && now - lastRightClick.at < DOUBLE_RIGHT_MS
        && Math.hypot(x - lastRightClick.x, y - lastRightClick.y) < DOUBLE_RIGHT_SLOP_PX;
      if (isSecond) {
        lastRightClick = null;
        open();
      } else {
        lastRightClick = { at: now, x, y };
      }
    });
    const reportViewState = () => { const c = map.getCenter(); onViewStateChange?.({ zoom: map.getZoom(), latitude: c.lat }); };
    map.on('load', reportViewState);
    map.on('moveend', reportViewState);
    // Lightweight settled-view diagnostics for camera/terrain regressions.
    const reportCamera = () => {
      const center = map.getCenter();
      container.dataset.mapCamera = JSON.stringify({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), lat: center.lat, lng: center.lng });
    };
    map.on('load', reportCamera);
    map.on('moveend', reportCamera);
    map.on('idle', reportCamera);
    reportCamera();

    // ── POPUP HELPER ──
    // The cards' own controls (copy the position, open long text), once for all of them.
    const unwireCards = wireCards(container);
    /**
     * Pans the map just enough that an open card sits clear of the header,
     * the side rails and the ticker. MapLibre places a card above or below its
     * dot when it opens and never moves it, so a tall card on a short window,
     * or one that grows as its details arrive, would run off the screen.
     */
    const keepCardInView = (pop: maplibregl.Popup) => {
      const card = pop.getElement()?.querySelector('.osp');
      if (!card || popupRef.current !== pop || !pop.isOpen()) return;
      // A click that also flies the camera: measure once it has landed.
      if (map.isMoving()) { map.once('moveend', () => keepCardInView(pop)); return; }
      const box = container.getBoundingClientRect();
      const r = card.getBoundingClientRect();
      const phone = box.width < 768;
      // The app's chrome over the map: header, bottom bar (ticker or tab bar) and the two icon rails.
      const top = box.top + (phone ? 88 : 84), bottom = box.bottom - (phone ? 60 : 40);
      const left = box.left + (phone ? 8 : 56), right = box.right - (phone ? 8 : 64);
      let dx = 0, dy = 0;
      if (r.height > bottom - top || r.top < top) dy = r.top - top;
      else if (r.bottom > bottom) dy = r.bottom - bottom;
      if (r.width <= right - left) dx = r.left < left ? r.left - left : r.right > right ? r.right - right : 0;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      map.panBy([dx, dy], { duration: still ? 0 : 300 });
    };
    // After the card's entry animation (0.18 s), so it is measured where it rests.
    const settleCard = (pop: maplibregl.Popup) => window.setTimeout(() => keepCardInView(pop), 220);
    const popup = (coords: any, html: string) => {
      popupRef.current?.remove();
      // No focus jump: MapLibre would focus the card's first link, which scrolls
      // a long card to its bottom and hides the picture and title.
      const pop = new maplibregl.Popup({ closeButton: true, maxWidth: '420px', offset: 14, focusAfterOpen: false }).setLngLat(coords).setHTML(html).addTo(map);
      popupRef.current = pop;
      settleCard(pop);
    };
    /** Puts a rebuilt card into a still-open popup, keeping its running picture. */
    const refresh = (pop: maplibregl.Popup | null, html: string) => {
      if (!pop || popupRef.current !== pop || !pop.isOpen()) return;
      if (!swapCard(pop.getElement()?.querySelector('.osp'), html)) pop.setHTML(html);
      settleCard(pop);
    };
    // Every card is built by popupCard (lib/map-popup), which escapes what a
    // feed sends. MapLibre hands feature properties back flat: numbers and
    // booleans can arrive as strings, and nested values as JSON text.
    const num = (v: unknown): number => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const yes = (v: unknown): boolean => v === true || v === 'true' || v === 1 || v === '1';
    const list = <T,>(v: unknown): T[] => {
      if (Array.isArray(v)) return v as T[];
      try { const parsed = JSON.parse(String(v ?? '[]')); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    };
    const satelliteView = (lng: number, lat: number, zoom = 15) => ({ label: 'Satellite view', href: `https://www.google.com/maps/@${lat},${lng},${zoom}z/data=!3m1!1e3` });

    // ── Flights: a click opens the aircraft card and takes the camera to it ──
    Object.entries(FLIGHT_LAYERS).forEach(([layer, [icon, colour]]) => {
      for (const id of [layer, `${layer}-label`])
      map.on('click', id, e => {
        const f = e.features?.[0];
        const p = f?.properties as any;
        if (!f || !p?.icao24) return;
        const coords = (f.geometry as any).coordinates as [number, number];
        popupRef.current?.remove();
        clearSat();
        selectAircraft({
          icao24: String(p.icao24).toLowerCase(),
          callsign: String(p.callsign || '').trim(),
          color: paletteRef.current[colour],
          feed: { ...p, lat: coords[1], lng: coords[0] },
          feedAt: null,
        }, icon, p.icao24);
        const zoom = Math.min(Math.max(map.getZoom(), AIRCRAFT_FLIGHT_MIN_ZOOM), AIRCRAFT_FLIGHT_MAX_ZOOM);
        acFlightRef.current = { at: performance.now(), zoom };
        map.easeTo({ center: coords, zoom, duration: 1200 });
      });
      map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
    });
    // A click anywhere that is not an aircraft lets the selected one go.
    map.on('click', e => {
      const layers = [...Object.keys(FLIGHT_LAYERS), ...Object.keys(FLIGHT_LAYERS).map(id => `${id}-label`), 'sel-ac-icon', 'sel-ac-label', 'sel-ac-route-line'].filter(id => map.getLayer(id));
      if (!map.queryRenderedFeatures(e.point, { layers }).length) clearAircraft();
    });

    // ── CCTV (opens CameraViewer panel) ──
    map.on('click', 'cctv-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      // Emit the camera data so the CameraViewer opens
      onEntityClick?.({
        type: 'cctv',
        id: p.id,
        name: p.name,
        city: p.city,
        country: p.country,
        source: p.source,
        feed_url: p.feed_url,
        stream_url: p.stream_url,
        stream_type: p.stream_type,
        external_url: p.external_url,
        lat: coords[1],
        lng: coords[0],
      });
      // Also fly to the camera
      map.flyTo({ center: coords, zoom: Math.max(map.getZoom(), 13), duration: 1000 });
    });

    // ── Earthquakes (with USGS link) ──
    map.on('click', 'eq-circles', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const mag = num(p.magnitude);
      const depth = num(p.depth);
      const felt = num(p.felt);
      const cls = magnitudeClass(mag);
      const bas = p.source === 'NIGGG-BAS';
      const tsunami = num(p.tsunami) === 1;
      // USGS PAGER: estimated fatalities and losses, issued for significant quakes.
      const pager: Record<string, [Tone, string]> = {
        green: ['green', 'little or no damage'],
        yellow: ['yellow', 'some damage possible'],
        orange: ['orange', 'significant damage likely'],
        red: ['red', 'extensive damage likely'],
      };
      const alert = pager[String(p.alert ?? '').toLowerCase()];
      const page = bas ? 'https://ndc.niggg.bas.bg/' : (safeUrl(p.url) ?? `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(p.id || '')}`);
      const kind = p.type && p.type !== 'earthquake' && p.type !== 'null' ? String(p.type).toUpperCase() : 'EARTHQUAKE';
      // Strongest shaking (ShakeMap) and strongest felt (Did You Feel It?) come
      // with the feed; the fault solution and the contours come with the click.
      const shaking = (mmi: number) => (Number.isFinite(mmi) && mmi >= 0.5 ? `${mmiRoman(mmi)}` : '');
      let ball: string | undefined;
      const time = toTime(p.time);
      const card = (d?: QuakeDetails) => {
        if (d?.fault && ball === undefined) ball = beachballDataUrl(d.fault.strike, d.fault.dip, d.fault.rake);
        const mmi = d?.maxMmi ?? num(p.mmi);
        const cdi = num(p.cdi);
        // The shaking scale drawn on the map, up to its strongest contour, so the card and the map agree.
        const top = d?.shakemapTop ?? Math.round(mmi);
        const legend = d?.shakemap && Number.isFinite(top) && top > 0
          ? `<div class="osp-legend"><em>ShakeMap</em><div class="osp-ramp">${MMI_COLORS.filter(([v]) => v <= Math.max(4, top)).map(([v, c]) => `<span style="--c:${c}"${v === top ? ' class="osp-max"' : ''}>${mmiRoman(v)}</span>`).join('')}</div></div>`
          : '';
        // The aftershocks so far, plotted by magnitude over time.
        const seq = d?.sequence;
        const largest = seq?.events.reduce<{ t: number; mag: number } | null>((b, e) => (!b || e.mag > b.mag ? e : b), null) ?? null;
        const plot = seq && seq.events.length && time != null
          ? `<section class="osp-seq"><h4><span>Aftershocks</span><em>${esc(`M${seq.minMag}+ within ${seq.radiusKm} km`)}</em></h4>${
            sequenceChart({ mainMag: mag, mainTime: time, events: seq.events, minMag: seq.minMag })}<div class="osp-seq-axis"><span>mainshock</span><span>${esc(`now · ${formatDuration(time)} later`)}</span></div></section>`
          : '';
        const pending = !d || d.recordPending ? 'Reading the USGS event record…'
          : d.shakemapPending ? 'Drawing the ShakeMap…'
          : d.sequencePending ? 'Counting aftershocks…' : undefined;
        return popupCard({
          accent: '#CF7F40',
          kind,
          when: ago(p.time),
          chip: tsunami ? { text: 'Tsunami flag', tone: 'red' } : undefined,
          title: quakePlace(p.place) || 'Unnamed location',
          subtitle: formatUtc(p.time) || undefined,
          visual: quakeVisual({
            mag, depthKm: depth, className: cls,
            magType: typeof p.magType === 'string' ? p.magType : undefined,
            beachball: d?.fault ? ball : undefined,
          }),
          // Depth and its class are on the cross-section above.
          stats: [
            { label: 'Max shaking', value: shaking(mmi), hint: mmiWord(mmi) },
            {
              label: 'Aftershocks',
              // A placeholder until they are counted, so the figures do not shift when they arrive.
              value: (d ? d.sequencePending : !bas && time != null && mag >= 3.5) ? '…' : seq ? (seq.events.length ? `${seq.events.length.toLocaleString('en')}${seq.capped ? '+' : ''}` : mag >= 5 ? '0' : '') : '',
              hint: largest ? `max M${largest.mag.toFixed(1)}` : seq ? 'so far' : undefined,
            },
            { label: 'Felt', value: felt > 0 ? felt.toLocaleString('en') : '', unit: 'reports', hint: Number.isFinite(cdi) && cdi >= 1 ? `up to ${mmiRoman(cdi)}` : undefined },
          ],
          facts: [
            { label: 'Fault', value: d?.fault ? faultType(d.fault.rake) : '', hint: d?.fault ? `strike ${Math.round(d.fault.strike)}° dip ${Math.round(d.fault.dip)}°` : undefined },
            { label: 'PAGER', value: alert ? titleCase(String(p.alert)) : '', tone: alert?.[0], hint: alert?.[1] },
          ],
          media: plot + legend || undefined,
          note: bas ? undefined : pending,
          source: bas ? 'NIGGG-BAS · Bulgaria' : 'USGS',
          // The event ID, and whether a seismologist has reviewed the solution yet.
          ref: bas ? undefined : [p.id, p.status === 'reviewed' || d?.reviewed ? 'reviewed' : p.status === 'automatic' ? 'automatic' : ''].filter(Boolean).join(' · ') || undefined,
          coords,
          actions: bas
            ? [{ label: 'NIGGG-BAS', href: page }]
            : [
                { label: 'USGS event page', href: page },
                { label: 'Report shaking', href: `${page.replace(/\/$/, '')}/tellus` },
                ...(tsunami ? [{ label: 'Tsunami.gov', href: 'https://www.tsunami.gov/' }] : []),
              ],
        });
      };
      popup(coords, card());
      // The shake, the rings, and for USGS events the ShakeMap, the fault and the aftershocks.
      const pop = popupRef.current;
      const fx = startQuakeFx(map, { id: String(p.id ?? ''), lng: coords[0], lat: coords[1], mag, time, detail: bas ? undefined : p.detail, fetchDetail: !bas }, d => refresh(pop, card(d)));
      pop?.once('close', () => fx.stop());
    });

    // ── Satellites (SatNOGS powered) ──

    // Satellites are picked on the GPU: the pick pass runs the same vertex
    // shader as the visible one, so the target is always exactly where the
    // marker was drawn — including its altitude. A ground-projected hit test
    // would put the target under the satellite instead of on it.
    map.on('click', e => {
      const layer = satLayerRef.current;
      if (!layer) return;
      // Defer to any layer that has its own click handler, so a camera or an
      // aircraft under the cursor is not stolen by a satellite behind it.
      // Only those layers count: querying every feature matches the basemap
      // land and water fills at essentially any point on the globe, which
      // made this bail out every single time.
      const hits = map.queryRenderedFeatures(e.point);
      if (hits.some(f => f.layer?.id && CLICKABLE_LAYERS.has(f.layer.id))) return;
      // An OI arc or point is picked on the GPU too, and it is in front: the click is OI's.
      if (oiGlobeRef.current?.hit(e.point)) return;
      const idx = layer.pick(e.point.x, e.point.y);
      const p = idx == null ? null : satRowsRef.current[idx];
      // Clicking past every satellite is how a selection is dismissed, so an
      // empty click has to clear the ring and the track rather than leave them
      // lit over nothing.
      if (idx == null || !p) { clearSat(); return; }
      clearAircraft();

      // The readout is a panel, not a MapLibre popup: a popup can only anchor
      // to a ground coordinate, and these markers are drawn at altitude. Any
      // other layer's popup is still welcome to the screen, but not on top of
      // this selection.
      popupRef.current?.remove();
      satPickedRef.current = idx;
      satSelectedIdRef.current = p.noradId ?? null;
      layer.setSelected(idx);
      setSelectedSat({ ...p, periodMinutes: null });

      // Take the operator to it at once: centred under the satellite, close
      // enough to see the region it is crossing. The first live fix redirects
      // this flight to where it is right now.
      const zoom = Math.min(Math.max(map.getZoom(), SAT_FLIGHT_MIN_ZOOM), SAT_FLIGHT_MAX_ZOOM);
      satFlightRef.current = { at: performance.now(), zoom };
      map.easeTo({ center: [p.lng, p.lat], zoom, duration: 1200 });

      // Its period and where it will be over the next minutes, for the live
      // readout. Fetched per click rather than bundled with the catalogue:
      // that payload is already megabytes.
      if (p.noradId) {
        const wanted = p.noradId;
        // A slower reply for a satellite the operator has already moved on
        // from must not land on the one they are looking at now.
        fetch(orbitUrl(wanted))
          .then(r => (r.ok ? r.json() : null))
          .then(d => {
            if (!d || satSelectedIdRef.current !== wanted) return;
            const periodMinutes = typeof d.periodMinutes === 'number' ? d.periodMinutes : null;
            setSelectedSat(prev => (prev && prev.noradId === wanted ? { ...prev, periodMinutes, live: readEphemeris(d.live) } : prev));
          })
          .catch(() => {});
      }
    });

    // The cursor should say a satellite is clickable, like every other layer.
    // Picking re-renders the entire catalogue and reads back from the GPU.
    // Keep that work out of camera gestures and limit hover checks to 10/sec.
    // Click selection above remains immediate and full precision.
    let hoverFrame = 0;
    let lastHoverPick = -Infinity;
    map.on('mousemove', e => {
      const layer = satLayerRef.current;
      if (!layer || hoverFrame || map.isMoving() || performance.now() - lastHoverPick < 100) return;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        if (map.isMoving()) return;
        const canvas = map.getCanvas();
        // Never fight another layer that has already claimed the cursor.
        if (canvas.style.cursor && canvas.style.cursor !== 'pointer') return;
        lastHoverPick = performance.now();
        const over = layer.pick(e.point.x, e.point.y) != null;
        if (over) canvas.style.cursor = 'pointer';
        else if (canvas.style.cursor === 'pointer') canvas.style.cursor = '';
      });
    });

    // ── Fires (with NASA FIRMS link) ──
    map.on('click', 'fires-heat', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const firms = { label: 'NASA FIRMS map', href: `https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;l:noaa20-viirs,viirs,modis_a,modis_t;@${coords[0]},${coords[1]},10z` };

      // The fires feed also carries NASA EONET's open volcano events. Their
      // brightness and power are placeholders the route fills in, so a
      // volcano's card shows only what EONET reports.
      if (p.type === 'volcano') {
        popup(coords, popupCard({
          accent: SCENE_COLOR.volcano,
          kind: 'VOLCANO',
          visual: weatherVisual('volcano', undefined, { text: 'Open event', tone: 'orange' }),
          title: String(p.title || 'Volcanic activity').replace(/^\[VOLCANO\]\s*/i, ''),
          subtitle: p.date ? `Last reported ${formatUtc(p.date).replace(/, 00:00 UTC$/, '')}` : undefined,
          source: 'NASA EONET',
          coords,
          actions: [satelliteView(coords[0], coords[1], 12), firms],
        }));
        const pop = popupRef.current;
        const fx = startPulseFx(map, { lng: coords[0], lat: coords[1], scene: 'volcano' });
        pop?.once('close', () => fx.stop());
        return;
      }

      const frp = num(p.frp);
      const kelvin = num(p.brightness);
      const at = firmsTime(p.date, p.time);
      // The MODIS file has no instrument column; its satellite says which.
      const viirs = String(p.instrument || '').toUpperCase() === 'VIIRS' || /^(N|N20|N21|1|2)$/.test(String(p.satellite || ''));
      const modis = String(p.instrument || '').toUpperCase() === 'MODIS' || /^(T|A|Terra|Aqua)$/.test(String(p.satellite || ''));
      const instrument = p.instrument || (viirs ? 'VIIRS' : modis ? 'MODIS' : '');
      const satellite = firmsSatellite(p.satellite);
      const size = !Number.isFinite(frp) ? 'Fire detection'
        : frp >= 500 ? 'Very large fire'
        : frp >= 50 ? 'Large fire'
        : frp >= 5 ? 'Moderate fire'
        : 'Small fire or hot spot';
      const power = Number.isFinite(frp) ? (frp < 10 ? frp.toFixed(1) : Math.round(frp).toLocaleString('en')) : '';
      popup(coords, popupCard({
        accent: SCENE_COLOR.fire,
        kind: 'ACTIVE FIRE',
        when: ago(at),
        chip: p.daynight === 'N' ? { text: 'Night pass' } : p.daynight === 'D' ? { text: 'Day pass' } : undefined,
        title: size,
        visual: weatherVisual('fire', power ? { value: power, label: 'MW fire power' } : undefined, { text: '' }),
        subtitle: instrument && satellite ? `Seen by ${instrument} on the ${satellite} satellite` : instrument ? `Seen by ${instrument}` : undefined,
        stats: [
          { label: 'Brightness', value: Number.isFinite(kelvin) && kelvin > 0 ? Math.round(kelvin).toString() : '—', unit: 'K', hint: Number.isFinite(kelvin) && kelvin > 0 ? `${Math.round(kelvin - 273.15)} °C` : undefined },
          { label: 'Confidence', value: fireConfidence(p.confidence) || '—' },
        ],
        facts: [
          { label: 'Detected', value: formatUtc(at) },
          { label: 'Pixel size', value: viirs ? 'About 375 m' : modis ? 'About 1 km' : '' },
        ],
        source: 'NASA FIRMS',
        coords,
        actions: [firms, satelliteView(coords[0], coords[1])],
      }));
      const pop = popupRef.current;
      const fx = startPulseFx(map, { lng: coords[0], lat: coords[1], scene: 'fire' });
      pop?.once('close', () => fx.stop());
    });

    // ── Malware C2 (ViriBack C2 Tracker, C2IntelFeeds) ──
    map.on('click', 'malware-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const tType = (p.threat_type || 'malware').replace(/_/g, ' ').toUpperCase();
      const place = [p.city, p.country].filter(Boolean).join(', ');
      const listings = Number(p.listings) || 1;
      const kin = Number(p.family_hosts) || 1;
      // Every field below is read off the feed's listing; the link goes to the
      // record behind the node.
      popup(coords, popupCard({
        accent: '#FF1744',
        kind: tType,
        when: p.last_seen ? `listed ${ago(p.last_seen) || p.last_seen}` : undefined,
        title: p.malware || 'Unclassified payload',
        subtitle: [p.as_name, place].filter(Boolean).join(' · ') || undefined,
        stats: [
          { label: 'Listings', value: String(listings) },
          { label: 'Hosts in family', value: String(kin) },
        ],
        facts: [
          { label: 'Address', value: `${p.ip ?? ''}${p.port ? `:${p.port}` : ''}`, code: true, wide: true },
          { label: 'Network', value: p.asn ? `AS${p.asn}` : '' },
          { label: 'Hosted in', value: place },
          { label: 'First listed', value: formatUtc(p.first_seen) || p.first_seen || '' },
          { label: 'Last listed', value: formatUtc(p.last_seen) || p.last_seen || '' },
        ],
        note: 'Listed on a threat feed, not an observed attack.',
        source: p.source || 'Threat feed',
        coords,
        actions: [{ label: 'Source record', href: p.reference }],
      }));
    });


    // ── GDELT 2.0 Events ──
    const QUAD_COLOR: Record<string, string> = { '1': '#00E676', '2': '#00E5FF', '3': '#FF9500', '4': '#FF3D3D' };
    map.on('click', 'gdelt-events-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const accent = QUAD_COLOR[String(p.quad)] ?? '#9B978E';
      const tone = num(p.tone);
      const goldstein = num(p.goldstein);
      const articles = num(p.articles);
      const sources = num(p.sources);
      const root = String(p.root_code ?? '').padStart(2, '0');
      const action = CAMEO_ROOTS[root];
      const signed = (n: number) => (n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1));
      popup(coords, popupCard({
        accent,
        kind: String(p.quad_label || 'GDELT event').toUpperCase(),
        when: ago(p.date),
        title: placeName(p.name) || 'Unnamed place',
        // A no-break space keeps "CAMEO 036" on one line.
        subtitle: action ? `${action}${p.event_code ? ` · CAMEO ${p.event_code}` : ''}` : undefined,
        stats: [
          { label: 'Goldstein', value: Number.isFinite(goldstein) ? signed(goldstein) : '—', tone: goldstein < 0 ? 'red' : goldstein > 0 ? 'green' : undefined, hint: goldstein < 0 ? 'destabilising' : goldstein > 0 ? 'stabilising' : 'neutral' },
          { label: 'Tone', value: Number.isFinite(tone) ? signed(tone) : '—', hint: toneWord(tone).replace(' coverage', '').toLowerCase() || undefined },
          { label: 'Articles', value: Number.isFinite(articles) ? articles.toLocaleString('en') : '—', hint: Number.isFinite(sources) && sources > 0 ? `${sources} source${sources === 1 ? '' : 's'}` : undefined },
        ],
        facts: [
          { label: 'Reported by', value: hostOf(p.url) },
          { label: 'Recorded', value: formatUtc(p.date) },
        ],
        source: 'GDELT 2.0',
        coords,
        actions: [{ label: 'Source article', href: p.url }],
      }));
    });

    // ── Cloudflare Radar: internet outage ──
    map.on('click', 'cf-outage-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      // MapLibre serialises feature properties, so booleans can arrive as strings.
      const ongoing = yes(p.ongoing);
      const end = p.end && p.end !== 'null' ? p.end : null;
      popup(coords, popupCard({
        accent: ongoing ? '#FFB300' : '#8B7325',
        kind: 'INTERNET OUTAGE',
        when: ago(p.start) ? `began ${ago(p.start)}` : undefined,
        chip: ongoing ? { text: 'Ongoing', tone: 'orange' } : { text: 'Resolved', tone: 'muted' },
        title: p.country_name || p.country || 'Unknown country',
        subtitle: p.description || undefined,
        stats: [
          { label: ongoing ? 'Disrupted for' : 'Lasted', value: formatDuration(p.start, end ?? Date.now()) || '—' },
        ],
        facts: [
          { label: 'Scope', value: p.scope || 'Nationwide', wide: true },
          { label: 'Cause', value: p.cause || '' },
          { label: 'Type', value: p.event_type ? titleCase(String(p.event_type).replace(/_/g, ' ')) : '' },
          { label: 'Started', value: formatUtc(p.start) },
          { label: 'Ended', value: end ? formatUtc(end) : ongoing ? 'Still ongoing' : '' },
        ],
        source: 'Cloudflare Radar',
        coords,
        actions: [{ label: 'Radar detail', href: p.url }],
      }));
    });

    // ── Cloudflare Radar: attack origin share ──
    map.on('click', 'cf-attack-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const share = num(p.share);
      const code = String(p.country || '').toLowerCase();
      popup(coords, popupCard({
        accent: '#FF3D3D',
        kind: 'DDOS ATTACK ORIGIN',
        title: p.country_name || p.country || 'Unknown country',
        subtitle: 'Network-layer (L3) attack traffic',
        stats: [
          { label: 'Share', value: Number.isFinite(share) ? share.toFixed(share < 10 ? 1 : 0) : '—', unit: '%', hint: 'of all L3 attacks', tone: 'red' },
          { label: 'Country', value: String(p.country || '—').toUpperCase() },
        ],
        note: 'Placed by where the packets came from, often hijacked machines.',
        source: 'Cloudflare Radar',
        coords,
        actions: /^[a-z]{2}$/.test(code) ? [{ label: 'Radar country page', href: `https://radar.cloudflare.com/${code}` }] : [],
      }));
    });

    // ── GDELT Conflicts (with source article) ──
    map.on('click', 'gdelt-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      // GDACS lists the larger earthquakes USGS already has. When both dots are
      // under the click, the USGS card (ShakeMap, fault) stands; both handlers
      // run, and the later one would otherwise replace it.
      if (p.kind === 'earthquake' && map.getLayer('eq-circles') && map.queryRenderedFeatures(e.point, { layers: ['eq-circles'] }).length) return;
      
      // These are GDACS alerts and each one carries its own report URL. This
      // used to guess a Liveuamap regional war map from the coordinates
      // instead, which sent every event outside the six hardcoded boxes — all
      // of the Americas, Asia and Oceania among them — to the Ukraine map.
      // GDACS is a natural-disaster feed. Every event here was headed
      // "CONFLICT EVENT" — on a live sample that mislabelled 342 of 369
      // events, nearly all of them wildfires.
      const KIND: Record<string, [string, string]> = {
        earthquake: ['EARTHQUAKE',   '#FF9500'],
        wildfire:   ['WILDFIRE',     '#FF6B1A'],
        flood:      ['FLOOD',        '#00B0FF'],
        weather:    ['TROPICAL CYCLONE', '#00E5FF'],
        volcano:    ['VOLCANO',      '#FF3D3D'],
        drought:    ['DROUGHT',      '#FFD500'],
      };
      const [kindLabel, kindColor] = KIND[String(p.kind)] ?? ['DISASTER ALERT', '#FF3D3D'];
      // GDACS alert levels estimate humanitarian impact.
      const LEVEL: Record<string, [Tone, string]> = {
        green: ['green', 'low impact'],
        orange: ['orange', 'moderate impact'],
        red: ['red', 'severe impact'],
      };
      const level = LEVEL[String(p.alert ?? '').toLowerCase()];
      const people = num(p.populationValue);
      const weeks = num(p.weeks);
      const span = formatDuration(p.from, p.to);
      const countries = String(p.country || '');
      // A drought names a region and lists its countries; everything else names one place.
      const title = p.eventName || (countries.split(',').length > 2 ? `${countries.split(',')[0].trim()} and ${countries.split(',').length - 1} more` : countries) || p.name || 'Unnamed event';
      // A GDACS earthquake states its magnitude and depth in words; the other
      // kinds get the scene for their hazard.
      const quake = p.kind === 'earthquake' ? String(p.severity || '').match(/Magnitude\s*([\d.]+)\s*M,\s*Depth:\s*([\d.]+)\s*km/i) : null;
      const scene: WeatherScene = weatherScene(p.kind === 'weather' ? 'tropical cyclone' : p.kind === 'wildfire' ? 'fire' : String(p.kind));
      const visual = quake
        ? quakeVisual({ mag: Number(quake[1]), depthKm: Number(quake[2]), className: magnitudeClass(Number(quake[1])) })
        : p.kind in KIND ? weatherVisual(scene, undefined, level ? { text: `${p.alert} alert · ${level[1]}`, tone: level[0] } : { text: '' }) : undefined;
      const toll = p.kind === 'flood' ? String(p.description || '').match(/caused (\d+) deaths? and (\d+) displaced/i) : null;
      // A window still ahead or under way (a forecast flood) is drawn as a bar.
      const ahead = !quake && (toTime(p.to) ?? 0) > Date.now() && (toTime(p.from) ?? Infinity) < (toTime(p.to) ?? 0);
      popup(coords, popupCard({
        accent: quake ? '#CF7F40' : SCENE_COLOR[scene],
        kind: kindLabel,
        // GDACS dates some floods ahead, from the forecast that raised them.
        when: p.kind === 'drought' ? undefined : ago(p.from) || ((toTime(p.from) ?? 0) > Date.now() ? `starts ${relativeTime(p.from)}` : undefined),
        title,
        visual,
        // GDACS's own sentence mostly repeats the rows below. A drought's countries
        // and a cyclone's sentence say more; a flood's toll gets rows of its own.
        subtitle: (p.kind === 'drought' ? countries : p.kind === 'weather' ? p.description : quake ? formatUtc(p.from) : '') || undefined,
        stats: [
          // Shown on the scene when there is one (every kind but the earthquake card).
          { label: 'Alert', value: p.alert && (quake || !(p.kind in KIND)) ? String(p.alert) : '', tone: level?.[0], hint: level?.[1] },
          { label: 'Duration', value: quake || ahead ? '' : weeks > 0 ? String(weeks) : span ? span.split(' ').slice(0, 2).join(' ') : '—', unit: weeks > 0 ? (weeks === 1 ? 'week' : 'weeks') : undefined },
          { label: 'Population', value: people > 0 ? compactNumber(people) : '', hint: people > 0 ? (String(p.population || '').replace(/^[\d.,]+\s*(million|thousand)?\s*/i, '') || 'exposed') : undefined },
        ],
        facts: [
          // GDACS writes areas as bare digits and km2: 1477565 km2 → 1,477,565 km².
          // A flood's measure is often a bare "Magnitude 0", which says nothing.
          // An earthquake's magnitude and depth are on its cross-section already.
          { label: 'GDACS impact', value: quake || /^Magnitude 0\b/.test(String(p.severity || '')) ? '' : String(p.severity || '').replace(/\d{4,}/g, d => Number(d).toLocaleString('en')).replace(/\bkm2\b/g, 'km²'), wide: true },
          { label: 'Deaths', value: toll && Number(toll[1]) > 0 ? Number(toll[1]).toLocaleString('en') : '', tone: 'red' },
          { label: 'Displaced', value: toll && Number(toll[2]) > 0 ? Number(toll[2]).toLocaleString('en') : '' },
          { label: 'From', value: quake || ahead ? '' : formatUtc(p.from).replace(/, 00:00 UTC$/, '') },
          { label: 'To', value: ahead || formatUtc(p.to) === formatUtc(p.from) ? '' : formatUtc(p.to).replace(/, 00:00 UTC$/, '') },
          { label: 'Status', value: p.current === undefined ? '' : yes(p.current) ? 'Current' : 'No longer current' },
        ],
        span: ahead ? { start: p.from, end: p.to, startLabel: 'From' } : undefined,
        source: 'GDACS · EU JRC',
        coords,
        actions: [{ label: 'GDACS report', href: p.url }],
      }));
      const pop = popupRef.current;
      const fx = startPulseFx(map, { lng: coords[0], lat: coords[1], scene: quake ? 'volcano' : scene });
      pop?.once('close', () => fx.stop());
    });

    // ── Global Event / Conflict Markers ──
    map.on('click', 'conflict-icons', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const color = p.severity === 'war' ? '#FF1744' : p.severity === 'high' ? '#FF9500' : '#FFD500';
      const sevTone: Tone = p.severity === 'war' ? 'red' : p.severity === 'high' ? 'orange' : 'yellow';
      const headlines = list<{ title?: string; url?: string; source?: string; published?: string }>(p.headlines);
      const count = Number(p.headlineCount) || 0;
      popup(coords, popupCard({
        accent: color,
        kind: 'CONFLICT ZONE',
        chip: { text: p.severity === 'war' ? 'Active war' : `${p.severity || 'unknown'} severity`, tone: sevTone },
        title: titleCase(p.label || 'Conflict zone'),
        subtitle: p.description || undefined,
        // The count only when the list below does not already show them all.
        stats: [
          { label: 'Headlines', value: count > headlines.length ? String(count) : '' },
        ],
        list: { heading: 'Headlines that mention it', items: headlines.map(h => ({ text: h.title || '', href: h.url, meta: [h.source, relativeTime(h.published)].filter(Boolean).join(' · ') })) },
        note: count > 0 ? 'Zone and severity are kept by hand; the headlines are live.' : 'Zone and severity are kept by hand.',
        source: 'TALOS watch list',
        coords,
        actions: [{ label: 'Live map', href: p.sourceUrl }],
      }));
    });


    // ── OSIRIS SDK link click ──
    const SDK_SOURCE_URLS: Record<string, string> = {
      'AIS Maritime': 'https://www.marinetraffic.com',
      'AIS Stream': 'https://aisstream.io',
      'AIS → Lattice': 'https://aisstream.io',
      'ADS-B / OpenSky': 'https://opensky-network.org',
      'ADS-B → Lattice': 'https://opensky-network.org',
      'Naval Intelligence': 'https://www.odni.gov',
    };
    ['sdk-sea','sdk-sea-glow','sdk-air','sdk-air-glow','sdk-intel','sdk-intel-glow'].forEach(layer => {
      map.on('click', layer, e => {
        if (!e.features?.length) return;
        const p = e.features[0].properties as any;
        const coords = e.lngLat;
        const srcUrl = p.url || SDK_SOURCE_URLS[p.source] || 'https://osirisai.live';
        const domainLabel = p.domain === 'SEA' ? 'MARITIME LINK' : p.domain === 'AIR' ? 'AIR CORRIDOR' : 'NAVAL INTEL';
        const domainColor = p.domain === 'SEA' ? '#4FC3F7' : p.domain === 'AIR' ? '#B3E5FC' : '#81D4FA';
        popup([coords.lng, coords.lat], popupCard({
          accent: domainColor,
          kind: domainLabel,
          title: `${p.fromName || 'Origin'} → ${p.toName || 'Destination'}`,
          subtitle: p.source ? `Reported by ${p.source}` : undefined,
          facts: [
            { label: 'From', value: p.fromName || 'Origin' },
            { label: 'To', value: p.toName || 'Destination' },
            { label: 'Domain', value: p.domain === 'SEA' ? 'Sea' : p.domain === 'AIR' ? 'Air' : 'Intelligence' },
            { label: 'Source', value: p.source || 'TALOS' },
          ],
          source: 'TALOS SDK',
          coords: [coords.lng, coords.lat],
          actions: [{ label: 'Open source', href: srcUrl }],
        }));
      });
    });

    /* ── Botnet C2 infrastructure (Feodo Tracker, researchers' posts) ──
       Every field below is read off the blocklist row or the post. The popup
       used to lead with a randomly chosen attack verb and a fabricated
       attacker origin; what a row actually supports is an address, a family,
       a hosting country and its observation times. */
    map.on('click', 'cyber-heads', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const posted = p.status === 'reported';
      const c = p.status === 'online' ? '#FF6D00' : posted ? '#FFAB40' : '#8A8880';
      const place = p.location_precision === 'city'
        ? 'Placed at city level.'
        : 'Placed at the hosting country’s centre, not the host.';
      popup(coords, popupCard({
        accent: c,
        kind: posted ? 'REPORTED C2 SERVER' : 'BOTNET C2 SERVER',
        chip: { text: p.status || 'unknown', tone: p.status === 'online' ? 'orange' : posted ? 'yellow' : 'muted' },
        title: p.malware || 'Family not reported',
        subtitle: p.hostname || undefined,
        facts: [
          { label: 'C2 address', value: `${p.ip || '—'}${p.port ? `:${p.port}` : ''}`, code: true, wide: true },
          { label: 'Hosted in', value: [p.city, p.country].filter(Boolean).join(', ') },
          { label: 'Network', value: p.as_number ? `AS${p.as_number}` : '—' },
          { label: posted ? 'Reported' : 'First seen', value: formatUtc(p.first_seen) || p.first_seen || '' },
          { label: posted ? 'Reported by' : 'Last online', value: posted ? (p.reporter ? `@${p.reporter}` : '') : (formatUtc(p.last_online) || p.last_online || '') },
        ],
        note: `${posted ? 'A researcher’s report' : 'A blocklist entry'}, not an observed attack. ${place}`,
        source: posted ? 'Post on X' : 'abuse.ch Feodo Tracker',
        coords,
        actions: [{ label: posted ? 'The post' : 'Feodo Tracker', href: p.reference || p.source_url || 'https://feodotracker.abuse.ch/browse/' }],
      }));
    });

    // ── Generic hover for clickables ──
    ['conflict-icons','cctv-dots','eq-circles','fires-heat','gdelt-dots','weather-dots','infra-dots','maritime-dots','choke-dots','news-dots','balloon-dots','rad-dots','ship-dots','sweep-device-dots','scan-targets-dots','sdk-sea','sdk-sea-glow','sdk-sea-atmo','sdk-air','sdk-air-glow','sdk-air-atmo','sdk-intel','sdk-intel-glow','sdk-intel-atmo','malware-dots','cyber-heads','gdelt-events-dots','cf-outage-dots','cf-attack-dots','alert-pin-dots','sanc-asset-dots','tvchan-dots'].forEach(layer => {
      map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
    });

    // ── Scan Targets click ──
    map.on('click', 'scan-targets-dots', (e: any) => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const coords = e.features[0].geometry.coordinates.slice();
      const known = (v: unknown) => (v && v !== 'Unknown' ? String(v) : '');
      const self = p.type === 'self_track';
      const ble = p.source === 'BLE';
      const isIp = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]*$/i.test(String(p.id || ''));
      const place = [known(p.city), known(p.country)].filter(Boolean).join(', ');
      popup(coords, popupCard({
        accent: '#FF3D3D',
        kind: self ? 'YOUR CONNECTION' : ble ? 'BLUETOOTH DEVICE' : 'RECON TARGET',
        when: ago(p.timestamp) ? `located ${ago(p.timestamp)}` : undefined,
        title: p.name || p.id || 'Unnamed target',
        subtitle: place || undefined,
        facts: [
          { label: isIp ? 'IP address' : 'ID', value: p.name ? String(p.id ?? '') : '', code: true, wide: true },
          { label: 'Provider', value: known(p.isp) },
          { label: 'Organisation', value: known(p.org) !== known(p.isp) ? known(p.org) : '' },
          { label: 'Network', value: known(p.as), wide: true },
          { label: 'Type', value: self || ble ? '' : titleCase(String(p.type || '').replace(/_/g, ' ')) },
        ],
        source: ble ? 'Bluetooth scan' : 'TALOS Recon',
        coords,
        actions: isIp ? [{ label: 'Shodan host', href: `https://www.shodan.io/host/${encodeURIComponent(p.id)}` }] : [],
      }));
    });

    // ── SCM Suppliers ──
    map.on('click', 'scm-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const color = p.risk_level === 'CRITICAL' ? '#FF1744' : p.risk_level === 'HIGH' ? '#FF9500' : '#00BCD4';
      const riskTone: Tone = p.risk_level === 'CRITICAL' ? 'red' : p.risk_level === 'HIGH' ? 'orange' : 'blue';
      const activeThreats = list<string>(p.active_threats);
      popup(coords, popupCard({
        accent: color,
        kind: 'SUPPLIER',
        title: p.name || 'Unnamed supplier',
        subtitle: [p.category, [p.city, p.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || undefined,
        stats: [
          { label: 'Supply-chain risk', value: titleCase(p.risk_level || 'unknown'), tone: riskTone },
          { label: 'Active threats', value: String(activeThreats.length), tone: activeThreats.length ? riskTone : undefined },
        ],
        list: { heading: 'Active threats', items: activeThreats.map(t => ({ text: String(t) })) },
        source: 'TALOS supply chain',
        coords,
        actions: [satelliteView(coords[0], coords[1])],
      }));
    });

    // ── IP Sweep device click ──
    map.on('click', 'sweep-device-dots', (e: any) => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const coords = e.features[0].geometry.coordinates.slice();
      const ports = list<number | string>(p.ports);
      const vulns = list<string>(p.vulns);
      const hostnames = list<string>(p.hostnames);
      const tags = list<string>(p.tags);
      const riskTones: Record<string, Tone> = { CRITICAL: 'red', HIGH: 'orange', MEDIUM: 'yellow', LOW: 'green', INFO: 'muted' };
      const riskTone = riskTones[String(p.risk_level)];
      popup(coords, popupCard({
        accent: typeof p.color === 'string' ? p.color : '#FF3D3D',
        kind: String(p.device_type || 'Device').toUpperCase(),
        title: p.ip || 'Unknown host',
        subtitle: hostnames.length ? hostnames.slice(0, 3).join(', ') : undefined,
        stats: [
          { label: 'Open ports', value: String(ports.length) },
          { label: 'Known CVEs', value: String(vulns.length), tone: vulns.length ? 'red' : undefined },
          { label: 'Risk', value: titleCase(p.risk_level || 'unknown'), tone: riskTone },
        ],
        facts: [
          { label: 'Ports', value: ports.slice(0, 24).join(', ') + (ports.length > 24 ? ` +${ports.length - 24}` : ''), code: true, wide: true },
          { label: 'Tags', value: tags.join(', '), wide: true },
        ],
        list: { heading: 'Vulnerabilities', items: vulns.slice(0, 6).map(v => ({ text: String(v), href: `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(String(v))}` })) },
        note: 'CVEs are matched by software version, not confirmed.',
        source: 'Shodan InternetDB',
        coords,
        actions: p.ip ? [{ label: 'Shodan host', href: `https://www.shodan.io/host/${encodeURIComponent(p.ip)}` }] : [],
      }));
    });

    // ── Balloons / Sondes ──
    map.on('click', 'balloon-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const alt = num(p.altitude);
      const climb = num(p.verticalRate);
      const speed = num(p.speed);
      const temp = num(p.temperature);
      popup(coords, popupCard({
        accent: typeof p.color === 'string' ? p.color : '#B3E5FC',
        kind: String(p.type || 'Balloon').toUpperCase(),
        chip: p.status ? { text: String(p.status) } : undefined,
        title: p.callsign || 'Unnamed balloon',
        subtitle: Number.isFinite(climb) ? (climb > 0.5 ? 'Climbing' : climb < -0.5 ? 'Descending' : 'Holding altitude') : undefined,
        stats: [
          { label: 'Altitude', value: Number.isFinite(alt) ? Math.round(alt).toLocaleString('en') : '—', unit: 'm' },
          { label: 'Speed', value: Number.isFinite(speed) ? String(Math.round(speed)) : '—', unit: 'km/h' },
          { label: 'Climb', value: Number.isFinite(climb) ? climb.toFixed(1) : '—', unit: 'm/s', tone: climb > 0 ? 'green' : climb < 0 ? 'orange' : undefined },
          { label: 'Air temp', value: Number.isFinite(temp) ? String(Math.round(temp)) : '—', unit: '°C' },
        ],
        source: 'Radiosonde telemetry',
        coords,
      }));
    });

    // ── Radiation ──
    map.on('click', 'rad-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const color = p.status === 'DANGER' ? '#FF1744' : p.status === 'WARNING' ? '#FF9500' : '#AB47BC';
      const tone: Tone = p.status === 'DANGER' ? 'red' : p.status === 'WARNING' ? 'orange' : 'green';
      const reading = num(p.reading);
      popup(coords, popupCard({
        accent: color,
        kind: 'RADIATION MONITOR',
        chip: p.status ? { text: String(p.status), tone } : undefined,
        title: p.name || 'Monitoring station',
        subtitle: [p.city, p.country].filter(Boolean).join(', ') || undefined,
        stats: [
          { label: 'Dose rate', value: Number.isFinite(reading) ? Math.round(reading).toLocaleString('en') : '—', unit: 'nSv/h', tone, hint: Number.isFinite(reading) ? `${(reading / 1000).toFixed(2)} µSv/h` : undefined },
          { label: 'Network', value: p.network || '—' },
        ],
        source: p.network || 'Radiation network',
        coords,
      }));
    });

    // ── Maritime Ships ──
    map.on('click', 'ship-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const color = p.type === 'military' ? '#FF1744' : p.type === 'tanker' ? '#FF9500' : '#00E5FF';
      const speed = num(p.speed);
      const heading = num(p.heading);
      const mmsi = String(p.mmsi ?? '').replace(/\D/g, '');
      const moving = Number.isFinite(speed) && speed >= 0.5;
      popup(coords, popupCard({
        accent: color,
        kind: `${String(p.type || 'vessel').toUpperCase()} VESSEL`,
        when: ago(p.timestamp) ? `fix ${ago(p.timestamp)}` : undefined,
        chip: p.flag ? { text: `Flag ${p.flag}` } : undefined,
        title: p.name || 'Unidentified vessel',
        subtitle: p.destination ? `Bound for ${p.destination}` : undefined,
        stats: [
          { label: 'Speed', value: Number.isFinite(speed) ? speed.toFixed(1) : '—', unit: 'kn', hint: Number.isFinite(speed) ? (moving ? 'under way' : 'stopped') : undefined },
          { label: 'Heading', value: Number.isFinite(heading) && heading < 360 ? `${Math.round(heading)}°` : '—', hint: Number.isFinite(heading) && heading < 360 ? compassPoint(heading) : undefined },
        ],
        facts: [
          { label: 'MMSI', value: mmsi, code: true },
        ],
        source: 'AIS',
        coords,
        actions: mmsi ? [{ label: 'MarineTraffic', href: `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${mmsi}` }] : [],
      }));
    });

    // ── Weather Events (NASA EONET + NOAA/NWS + GDACS) ──
    map.on('click', 'weather-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const provider = String(p.provider || '');
      const nws = provider === 'NOAA/NWS';
      const gdacs = provider === 'GDACS';
      const sevTone: Tone = p.severity === 'high' ? 'red' : p.severity === 'medium' ? 'orange' : 'yellow';
      // NWS's own severity word when it sent one; otherwise ours.
      const NWS_TONE: Record<string, Tone> = { Extreme: 'red', Severe: 'orange', Moderate: 'yellow', Minor: 'muted' };
      const GDACS_TONE: Record<string, Tone> = { Red: 'red', Orange: 'orange', Green: 'green' };
      const level = p.levelText && p.levelText !== 'Unknown' ? String(p.levelText) : '';
      const levelTone = (nws ? NWS_TONE[level] : gdacs ? GDACS_TONE[level] : undefined) ?? sevTone;
      const area = String(p.area || '');
      const shortArea = area.length > 150 ? `${area.slice(0, 147).replace(/[;,]\s*[^;,]*$/, '')}…` : area;
      const expires = toTime(p.expires);
      const people = gdacs ? splitFigure(p.population) : null;
      const stats: Stat[] = nws
        ? []
        : gdacs
          ? [
              { label: 'Alert', value: '', tone: levelTone },
              { label: 'People exposed', value: people?.value || '—', hint: people?.unit },
            ]
          : [{ label: 'Severity', value: titleCase(p.severity || 'low'), tone: sevTone }];
      // NWS names its warnings; EONET's titles carry the storm's own name.
      const scene: WeatherScene = weatherScene(nws ? p.type : `${p.title ?? ''} ${p.type ?? ''}`);
      const card = (d?: AlertDetails) => {
        const sec = d?.sections ?? {};
        const params = d?.params ?? [];
        const gust = params.find(r => r.label === 'Wind gusts');
        const hail = params.find(r => r.label === 'Hail');
        // An NWS warning's life, issue to expiry, is a bar under the title.
        const span = nws && expires && toTime(p.date) ? { start: p.date, end: expires, startLabel: 'Issued' } : undefined;
        const left = !span && expires && expires > Date.now() ? relativeTime(expires).replace(/^in /, '') : '';
        // The figure over the scene: the warning's own gust or hail size, else the time it has left.
        const figure = gust
          ? { value: gust.value.replace(/^up to /i, '').replace(/\s*(MPH|KT)$/i, ''), label: /KT/i.test(gust.value) ? 'kt gusts' : 'mph gusts' }
          : hail ? { value: hail.value.replace(/\s*in$/, '"'), label: 'hail' }
          : nws && left ? { value: left, label: 'left' } : undefined;
        // An NWS card leads with what is happening and what to do; the bookkeeping follows.
        const facts: Fact[] = [
          { label: 'Hazard', value: sec.HAZARD ?? sec.WHAT ?? '', wide: true },
          { label: 'Impact', value: sec.IMPACT ?? '', wide: true },
          { label: 'What to do', value: d?.instruction ?? '', wide: true },
          { label: 'Expires', value: expires && !span ? relativeTime(expires) : '', hint: expires ? formatUtc(expires).split(', ').pop() : undefined, tone: expires && expires < Date.now() ? 'muted' : undefined },
          ...params.map(r => ({ label: r.label, value: r.value })),
          { label: 'Detected by', value: params.some(r => r.label === 'Detection') ? '' : (sec.SOURCE ?? '').replace(/\.$/, '') },
          { label: 'Urgency · certainty', value: nws ? [p.urgency, p.certainty].filter(v => v && v !== 'Unknown').join(' · ') : '' },
          { label: nws ? 'Issued' : 'Reported', value: span ? '' : formatUtc(p.date) },
          { label: 'Issued by', value: p.issuer ? String(p.issuer) : '', wide: true },
          { label: 'GDACS impact', value: gdacs && p.impact ? String(p.impact) : '', wide: true },
          // The first area is the subtitle; the full list only when there are more.
          { label: 'Areas', value: nws && area.includes(';') ? shortArea : '', wide: true },
        ];
        return popupCard({
          accent: SCENE_COLOR[scene],
          kind: nws ? 'NWS ALERT' : gdacs ? 'GDACS ALERT' : 'NATURAL EVENT',
          when: ago(p.date),
          chip: nws && expires && expires < Date.now() ? { text: 'Expired', tone: 'muted' } : undefined,
          title: nws ? (p.type || 'Weather alert') : gdacs ? (area || p.title || p.type || 'Event') : (p.title || p.type || 'Natural event'),
          subtitle: nws ? (area.split(';')[0] || undefined) : gdacs ? (p.type || undefined) : (p.type && p.type !== p.title ? p.type : undefined),
          // NWS's own severity word rides on the scene, in its colour.
          visual: weatherVisual(scene, figure, level && (nws || gdacs) ? { text: nws ? `${level} · ${SCENE_LABEL[scene]}` : `${level} alert · ${SCENE_LABEL[scene]}`, tone: levelTone } : undefined),
          stats,
          span,
          facts,
          note: !nws || d?.failed ? undefined : !d ? 'Reading the NWS warning…' : d.areaPending ? 'Drawing the warning area…' : undefined,
          source: nws ? 'NWS' : gdacs ? 'GDACS · EU JRC' : 'NASA EONET',
          coords,
          actions: nws
            ? [{ label: 'Local forecast', href: `https://forecast.weather.gov/MapClick.php?lat=${coords[1].toFixed(4)}&lon=${coords[0].toFixed(4)}` }, { label: 'Alert record', href: p.source }]
            : [{ label: gdacs ? 'GDACS report' : 'Source', href: p.source }],
        });
      };
      popup(coords, card());
      // An NWS warning's own area goes on the map and its text into the card;
      // GDACS and EONET events have a point only.
      const pop = popupRef.current;
      const fx = nws
        ? startAlertFx(map, { url: p.source, lng: coords[0], lat: coords[1], scene }, d => refresh(pop, card(d)))
        : startPulseFx(map, { lng: coords[0], lat: coords[1], scene });
      pop?.once('close', () => fx.stop());
    });

    // ── Nuclear Infrastructure ──
    map.on('click', 'infra-dots', e => {
      if (!e.features?.length) return;
      const p = e.features[0].properties as any;
      const coords = (e.features[0].geometry as any).coordinates;
      const status = String(p.status ?? '');

      // Same order and colours as the infra-dots paint expression above, so the
      // popup's accent always matches the dot the user just clicked.
      const accent =
        status.includes('SEISMIC RISK') ? '#E65100' :
        status === 'Active Conflict Zone' ? '#D32F2F' :
        status.includes('Decommission') ? '#546E7A' :
        status === 'Under Construction' ? '#FFA726' :
        '#26A69A';

      const statusTone: Tone =
        status.includes('SEISMIC RISK') ? 'orange' :
        status === 'Active Conflict Zone' ? 'red' :
        status.includes('Decommission') ? 'muted' :
        status === 'Under Construction' ? 'yellow' :
        'green';

      // A facility with no reactor (waste storage, enrichment) and a research
      // reactor rated in thermal MW both carry 0 here — neither is an electrical
      // figure, so both render as "—" rather than as a real 0 MWe.
      const mwe = num(p.capacityMW);
      popup(coords, popupCard({
        accent,
        kind: 'NUCLEAR FACILITY',
        chip: status ? { text: status, tone: statusTone } : undefined,
        title: p.name || 'Nuclear facility',
        subtitle: [p.city, p.country].filter(Boolean).join(', ') || undefined,
        stats: [
          { label: 'Reactors', value: p.reactors ? String(p.reactors) : '—' },
          { label: 'Capacity', value: mwe > 0 ? mwe.toLocaleString('en') : '—', unit: mwe > 0 ? 'MWe' : undefined, },
        ],
        facts: [
          { label: 'Owner / operator', value: p.owner ? String(p.owner) : '', wide: true },
        ],
        source: 'TALOS nuclear register',
        coords,
        actions: [{ label: 'Reference', href: p.sourceUrl }, satelliteView(coords[0], coords[1], 14)],
      }));
    });

    // ── OSM site datasets — dams, data centres, military sites ──
    const osmSiteClick = (layerId: string, kind: string, accent: string) => {
      map.on('click', layerId, e => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const coords = (e.features![0].geometry as any).coordinates;
        popup(coords, popupCard({
          accent,
          kind,
          title: p.name || kind,
          facts: [
            { label: 'Operator', value: p.operator ? String(p.operator) : '', wide: true },
            { label: 'Detail', value: p.detail ? String(p.detail) : '', wide: true },
          ].filter(f => f.value),
          source: 'OpenStreetMap (ODbL)',
          coords,
          actions: [satelliteView(coords[0], coords[1], 14)],
        }));
      });
    };
    osmSiteClick('osm-dams-dots', 'DAM', '#4FC3F7');
    osmSiteClick('osm-dc-dots', 'DATA CENTRE', '#AB47BC');
    osmSiteClick('osm-mil-dots', 'MILITARY SITE', '#EF5350');
    osmSiteClick('osm-air-dots', 'AIRPORT', '#FFB300');
    osmSiteClick('osm-city-dots', 'CITY', '#B0BEC5');
    osmSiteClick('osm-places-dots', 'PLACE', '#4DB6AC');

    // Disputed territory polygons (Natural Earth, curated 11 areas).
    map.on('click', 'disputed-areas-fill', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#FF6D00',
        kind: 'DISPUTED AREA',
        title: p.name || 'Disputed area',
        facts: [
          { label: 'Administered by', value: p.heldBy ? String(p.heldBy) : '', wide: true },
          { label: 'Claimed by', value: p.claimedBy ? String(p.claimedBy) : '', wide: true },
          { label: 'Note', value: p.note ? String(p.note) : '', wide: true },
        ].filter(f => f.value),
        source: 'Natural Earth (public domain)',
        coords: c,
        actions: [satelliteView(c[0], c[1], 8)],
      }));
    });

    // Natural Earth boundary units — country / province click cards.
    const borderClick = (layerId: string, kind: string, accent: string) => {
      map.on('click', layerId, e => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
        popup(c, popupCard({
          accent,
          kind,
          title: p.name || kind,
          facts: [
            { label: 'Type', value: p.type ? String(p.type) : '' },
            { label: 'ISO', value: p.iso ? String(p.iso) : '' },
            { label: 'Country', value: p.country ? String(p.country) : '' },
          ].filter(f => f.value),
          source: 'Natural Earth (public domain)',
          coords: c,
          actions: [satelliteView(c[0], c[1], 5)],
        }));
      });
    };
    borderClick('borders-countries-fill', 'COUNTRY', '#8FA3CF');
    borderClick('borders-provinces-fill', 'PROVINCE / STATE', '#6B7A9E');

    // GNSS interference cells — click a hexagon for its stats.
    map.on('click', 'gnss-cells-fill', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: p.band === 'high' ? '#E8453A' : p.band === 'medium' ? '#FFC453' : '#2FBF71',
        kind: 'GNSS INTERFERENCE',
        title: p.band === 'high' ? 'Likely GPS jamming' : p.band === 'medium' ? 'Degraded navigation' : 'Nominal navigation',
        facts: [
          { label: 'Degraded aircraft', value: `${p.pct}%`, hint: `${p.bad} of ${p.total} reporting low accuracy` },
          { label: 'Method', value: 'gpsjam.org banding', hint: 'H3 res-4 cell · ADS-B NIC/NACp' },
          { label: 'Scope', value: 'All traffic', hint: 'airplanes.live + ADSBx · 24 h' },
        ],
        source: 'gpsjam.org daily aggregate',
        coords: c,
        actions: [satelliteView(c[0], c[1], 6)],
      }));
    });

    // ALPR camera → surveillance card (vendor, operator, facing direction).
    for (const layerId of ['alpr-us-dots', 'alpr-ca-dots']) {
      map.on('click', layerId, e => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
        popup(c, popupCard({
          accent: '#FF3355',
          kind: 'ALPR CAMERA',
          title: p.brand ? `${p.brand} camera` : 'Plate reader',
          facts: [
            { label: 'Brand', value: p.brand || 'Unknown', hint: p.operator || undefined },
            { label: 'Facing', value: p.directionCardinal || (p.direction != null ? `${p.direction}°` : 'Unknown'), hint: p.directions ? `covers ${p.directions}` : undefined },
            { label: 'Mount', value: p.mountType || 'Unknown', hint: p.surveillanceZone ? `${p.surveillanceZone} zone` : undefined },
            { label: 'Mapped', value: p.osmTimestamp ? String(p.osmTimestamp).slice(0, 10) : 'Unknown', hint: 'OpenStreetMap survey' },
          ],
          source: 'DeFlock · dontgetflocked.com (OSM)',
          coords: c,
          actions: [satelliteView(c[0], c[1], 6)],
        }));
      });
    }

    // Wildfire perimeter → incident card (acreage, containment, personnel).
    map.on('click', 'perimeters-fill', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const acres = Number.isFinite(p.acres) ? Number(p.acres).toLocaleString() : 'Unknown';
      popup(c, popupCard({
        accent: '#FF5722',
        kind: 'WILDFIRE',
        title: `${p.name || 'Unnamed'} Fire`,
        facts: [
          { label: 'Size', value: `${acres} acres`, hint: p.cause ? `Cause: ${p.cause}` : undefined },
          { label: 'Contained', value: p.pctContained != null ? `${p.pctContained}%` : 'Unknown', hint: [p.county, p.state].filter(Boolean).join(', ') || undefined },
          { label: 'Personnel', value: p.personnel != null ? `${p.personnel}` : 'Unknown', hint: p.discovered ? `discovered ${new Date(p.discovered).toISOString().slice(0, 10)}` : undefined },
        ],
        source: 'NIFC WFIGS · perimeters',
        coords: c,
        actions: [satelliteView(c[0], c[1], 6)],
      }));
    });

    // Radio station → tuner card; clicking tunes the mini player in directly.
    map.on('click', 'radio-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      if (p.url) {
        radioAudioRef.current?.pause();
        const audio = new Audio(p.url);
        audio.crossOrigin = 'anonymous';
        audio.play().catch(() => {});
        radioAudioRef.current = audio;
        setRadioNow({ name: p.name || 'Station', url: p.url, country: p.countryCode || undefined });
      }
      const actions: { label: string; href: string }[] = [];
      if (p.homepage) actions.push({ label: 'Station site', href: p.homepage });
      actions.push(satelliteView(c[0], c[1], 6));
      popup(c, popupCard({
        accent: p.cat === 'scanner' ? '#FF3355' : '#9575CD',
        kind: `RADIO · ${String(p.cat || 'music').toUpperCase()}`,
        title: p.name || 'Radio station',
        facts: [
          { label: 'Category', value: p.cat || 'music', hint: Array.isArray(p.tags) ? p.tags.slice(0, 4).join(', ') : undefined },
          { label: 'Signal', value: [p.codec, p.bitrate ? `${p.bitrate}k` : null].filter(Boolean).join(' ') || 'Stream', hint: p.country || undefined },
          { label: 'Popularity', value: `${p.clicks ?? 0} clicks`, hint: 'radio-browser community rank' },
        ],
        source: 'radio-browser.info',
        coords: c,
        actions,
      }));
    });

    // Special-use airspace zone → restriction card (altitude block, schedule).
    map.on('click', 'airspace-fill', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const feet = (v: any) => (v == null || v === '' ? null : `${Number(v).toLocaleString()} ft`);
      popup(c, popupCard({
        accent: p.type === 'prohibited' ? '#E8453A' : '#FFA726',
        kind: p.type === 'prohibited' ? 'PROHIBITED AIRSPACE' : 'RESTRICTED AIRSPACE',
        title: `${p.name || 'Unnamed'} · ${p.state || ''}`.trim(),
        facts: [
          { label: 'Altitude block', value: `${feet(p.lowerFt) ?? 'Surface'} → ${feet(p.upperFt) ?? 'Unlimited'}` },
          { label: 'Times of use', value: p.timesOfUse || 'Continuous', hint: p.agent ? `Controlling: ${p.agent}` : undefined },
          { label: 'Location', value: p.city || p.state || 'Unknown' },
        ],
        source: 'FAA Special Use Airspace',
        coords: c,
        actions: [satelliteView(c[0], c[1], 6)],
      }));
    });

    // GhostMaps placemark → intel product card.
    const gmClick = (e: any) => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#AB47BC',
        kind: 'GHOSTMAPS · S2 UNDERGROUND',
        title: p.name || 'Placemark',
        facts: [
          { label: 'Product', value: p.productTitle || p.product || 'GhostMaps' },
          ...(p.description ? [{ label: 'Detail', value: p.description }] : []),
        ],
        source: 's2underground/GhostMaps',
        coords: c,
        actions: [satelliteView(c[0], c[1], 10)],
      }));
    };
    map.on('click', 'ghostmaps-points', gmClick);
    map.on('click', 'ghostmaps-fill', gmClick);
    map.on('click', 'ghostmaps-line', gmClick);

    // PetaBencana report → card with the reporter's photo when there is one.
    map.on('click', 'petabencana-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const img = p.image_url ? safeUrl(String(p.image_url)) : null;
      const pbAccent = { flood: '#42A5F5', fire: '#FF7043', haze: '#BDB76B', wind: '#4DD0E1', volcano: '#EF5350', earthquake: '#F9A825', road: '#90A4AE' }[String(p.disaster_type)] || '#AB47BC';
      popup(c, popupCard({
        accent: pbAccent,
        kind: `PETABENCANA · ${String(p.disaster_type || 'report').toUpperCase()}`,
        chip: p.status === 'confirmed' ? { text: 'CONFIRMED', tone: 'green' } : { text: 'UNCONFIRMED' },
        title: p.text ? String(p.text).slice(0, 120) : `${titleCase(p.disaster_type || 'disaster')} report`,
        facts: [
          { label: 'Reported', value: p.created_at ? relativeTime(p.created_at) : 'recently', hint: p.region ? `region ${p.region}` : undefined },
          ...(p.flood_depth != null ? [{ label: 'Depth', value: `${p.flood_depth} cm` }] : []),
          { label: 'Via', value: p.source || 'cognicity' },
        ],
        media: img ? `<img src="${img}" alt="Report photo" style="width:100%;border-radius:4px;display:block" loading="lazy">` : undefined,
        source: 'PetaBencana · CogniCity/BNPB',
        coords: c,
        actions: [
          ...(p.report_url ? [{ label: 'Report', href: String(p.report_url) }] : []),
          satelliteView(c[0], c[1], 10),
        ],
        wide: !!img,
      }));
    });

    // Air quality — model cell shows the plume; a station shows the reading.
    map.on('click', 'aq-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const aqiAccent = { Good: '#00E400', Moderate: '#E1BE00', 'Unhealthy for sensitive groups': '#FF7E00', Unhealthy: '#FF0000', 'Very unhealthy': '#8F3F97', Hazardous: '#7E0023' }[String(p.cat)] || '#90A4AE';
      popup(c, popupCard({
        accent: String(aqiAccent),
        kind: 'AIR QUALITY',
        chip: { text: `AQI ${p.aqi}` },
        title: String(p.cat || 'Unknown'),
        facts: [
          { label: 'PM2.5', value: p.pm25 != null ? `${p.pm25} µg/m³` : '—' },
          { label: 'PM10', value: p.pm10 != null ? `${p.pm10} µg/m³` : '—' },
          { label: 'NO2', value: p.no2 != null ? `${p.no2} µg/m³` : '—' },
          { label: 'O3', value: p.o3 != null ? `${p.o3} µg/m³` : '—' },
        ],
        source: 'CAMS · Open-Meteo',
        coords: c,
        actions: [satelliteView(c[0], c[1], 9)],
      }));
    });
    map.on('click', 'aq-stations-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const aqiAccent = { Good: '#00E400', Moderate: '#E1BE00', 'Unhealthy for sensitive groups': '#FF7E00', Unhealthy: '#FF0000', 'Very unhealthy': '#8F3F97', Hazardous: '#7E0023' }[String(p.cat)] || '#90A4AE';
      popup(c, popupCard({
        accent: String(aqiAccent),
        kind: 'AIR MONITOR',
        chip: { text: `AQI ${p.aqi}` },
        title: String(p.name || 'Monitoring station'),
        facts: [
          { label: 'PM2.5', value: p.pm25 != null ? `${p.pm25} µg/m³` : '—', hint: p.time ? `read ${relativeTime(p.time)}` : undefined },
          ...(p.provider ? [{ label: 'Provider', value: String(p.provider) }] : []),
          ...(p.country ? [{ label: 'Country', value: String(p.country) }] : []),
        ],
        source: 'OpenAQ',
        coords: c,
        actions: [satelliteView(c[0], c[1], 12)],
      }));
    });

    // Panoramax — a photo's thumbnail URL is derivable from its UUID:
    // derivates/<hex[0:8] as dirs>/<rest of uuid>/thumb.jpg on the OSM-FR host.
    const pnxFile = (id: string, kind: 'thumb' | 'sd') => {
      const m = String(id).match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})-(.+)$/i);
      return m ? `https://panoramax.openstreetmap.fr/derivates/${m[1]}/${m[2]}/${m[3]}/${m[4]}/${m[5]}/${kind}.jpg` : null;
    };
    const pnxViewer = (picId: string) => `https://api.panoramax.xyz/#${new URLSearchParams({ pic: picId, focus: 'pic' })}`;

    // PortWatch chokepoint → daily transit breakdown.
    map.on('click', 'portwatch-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: p.indonesia_adjacent ? '#FFB300' : '#4FC3F7',
        kind: 'PORTWATCH · CHOKEPOINT',
        chip: p.indonesia_adjacent ? { text: 'ID-ADJACENT', tone: 'orange' } : undefined,
        title: String(p.name || 'Chokepoint'),
        facts: [
          { label: 'Date', value: p.date || '—' },
          { label: 'Total transits', value: p.n_total != null ? Number(p.n_total).toLocaleString() : '—' },
          { label: 'Containers', value: p.n_container != null ? Number(p.n_container).toLocaleString() : '—' },
          { label: 'Tankers', value: p.n_tanker != null ? Number(p.n_tanker).toLocaleString() : '—' },
          { label: 'Dry bulk', value: p.n_dry_bulk != null ? Number(p.n_dry_bulk).toLocaleString() : '—' },
          { label: 'Capacity', value: p.capacity_mt != null ? `${Number(p.capacity_mt).toLocaleString()} MT` : '—' },
        ],
        source: 'IMF PortWatch',
        coords: c,
        actions: [satelliteView(c[0], c[1], 8)],
      }));
    });

    // Aircraft emergency → squawk card.
    map.on('click', 'emergencies-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const squawkLabel = { '7700': 'GENERAL EMERGENCY', '7600': 'RADIO FAILURE', '7500': 'HIJACK', '7400': 'EMERGENCY DESCENT', '7777': 'MILITARY' }[String(p.squawk)] || `SQUAWK ${p.squawk}`;
      popup(c, popupCard({
        accent: '#FF1744',
        kind: 'AIRCRAFT EMERGENCY',
        chip: { text: squawkLabel, tone: 'red' },
        title: p.flight || p.registration || p.hex || 'Unknown aircraft',
        facts: [
          { label: 'Squawk', value: String(p.squawk || '—') },
          { label: 'Type', value: p.type || '—' },
          { label: 'Altitude', value: p.alt_baro != null ? `${Math.round(Number(p.alt_baro) * 0.3048)} m` : '—' },
          { label: 'Ground speed', value: p.gs != null ? `${Math.round(Number(p.gs) * 1.852)} km/h` : '—' },
          { label: 'Last seen', value: p.seen_s != null ? `${Math.round(Number(p.seen_s))}s ago` : '—' },
        ],
        source: 'adsb.lol',
        coords: c,
        actions: [satelliteView(c[0], c[1], 9)],
      }));
    });

    // Disease outbreak → WHO DON card.
    map.on('click', 'disease-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#E91E63',
        kind: 'DISEASE OUTBREAK',
        title: String(p.disease || p.title || 'Outbreak'),
        subtitle: p.title && p.title !== p.disease ? String(p.title).slice(0, 120) : undefined,
        facts: [
          ...(p.summary ? [{ label: 'Summary', value: String(p.summary).slice(0, 500), wide: true }] : []),
          { label: 'Published', value: p.published ? new Date(p.published).toISOString().slice(0, 10) : '—' },
        ],
        source: 'WHO Disease Outbreak News',
        coords: c,
        actions: [
          ...(p.url ? [{ label: 'WHO report', href: String(p.url) }] : []),
          satelliteView(c[0], c[1], 5),
        ],
        wide: true,
      }));
    });

    // UCDP conflict event → casualties card.
    map.on('click', 'ucdp-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#B71C1C',
        kind: 'ARMED CONFLICT · UCDP',
        chip: p.deaths_total > 0 ? { text: `${p.deaths_total} deaths`, tone: 'red' } : { text: 'NO DEATHS' },
        title: `${p.side_a || '?'} vs ${p.side_b || '?'}`,
        facts: [
          { label: 'Period', value: p.date_start === p.date_end ? (p.date_start || '—') : `${p.date_start || '—'} → ${p.date_end || '—'}` },
          { label: 'Total deaths', value: p.deaths_total != null ? Number(p.deaths_total).toLocaleString() : '—' },
          { label: 'Civilians', value: p.deaths_civilians != null ? Number(p.deaths_civilians).toLocaleString() : '—' },
          { label: 'Location', value: [p.region, p.country].filter(Boolean).join(', ') || p.where || '—' },
        ],
        source: 'UCDP Georeferenced Event Dataset',
        coords: c,
        actions: [satelliteView(c[0], c[1], 8)],
        wide: true,
      }));
    });

    // IOM DTM displacement → flow card.
    map.on('click', 'displacement-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#FB8C00',
        kind: 'DISPLACEMENT · IOM DTM',
        chip: p.figures > 0 ? { text: `${Number(p.figures).toLocaleString()} displaced`, tone: 'orange' } : undefined,
        title: String(p.admin1 || p.country || 'Displacement site'),
        facts: [
          { label: 'Displaced', value: p.figures != null ? Number(p.figures).toLocaleString() : '—' },
          { label: 'Date', value: p.date || '—' },
          { label: 'Type', value: p.event_type || '—' },
          { label: 'Reason', value: p.reason || '—' },
          { label: 'Country', value: p.country || '—' },
        ],
        source: 'IOM Displacement Tracking Matrix',
        coords: c,
        actions: [satelliteView(c[0], c[1], 9)],
      }));
    });

    // Windy webcam → live preview card (image URLs are short-lived tokens,
    // so the card is only as fresh as the viewport fetch that produced it).
    map.on('click', 'webcams-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const img = p.preview ? safeUrl(String(p.preview)) : (p.thumb ? safeUrl(String(p.thumb)) : null);
      popup(c, popupCard({
        accent: '#4DD0E1',
        kind: 'WEBCAM · WINDY',
        chip: p.cluster_size > 1 ? { text: `${p.cluster_size} cams in area`, tone: 'blue' } : undefined,
        title: String(p.title || 'Webcam'),
        facts: [
          { label: 'Location', value: [p.city, p.region, p.country].filter(Boolean).join(', ') || '—' },
          ...(p.views != null ? [{ label: 'Views', value: Number(p.views).toLocaleString() }] : []),
          { label: 'Updated', value: p.updated ? relativeTime(p.updated) : '—' },
        ],
        media: img ? `<img src="${img}" alt="Webcam preview" style="width:100%;border-radius:4px;display:block" loading="lazy">` : undefined,
        source: 'Windy Webcams',
        coords: c,
        actions: [
          { label: 'Open on Windy', href: `https://www.windy.com/webcams/${p.webcam_id}` },
          satelliteView(c[0], c[1], 14),
        ],
        wide: !!img,
      }));
    });

    // UKMTO maritime incident → incident report card.
    map.on('click', 'ukmto-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const flags = [p.fire && 'FIRE', p.sunk && 'SUNK', p.casualty && 'CASUALTIES', p.abandoned && 'ABANDONED', p.time_late && 'REPORTED LATE'].filter(Boolean).join(' · ');
      popup(c, popupCard({
        accent: '#FF8A65',
        kind: 'MARITIME INCIDENT · UKMTO',
        chip: p.casualty || p.fire || p.sunk
          ? { text: 'SEVERE', tone: 'red' }
          : { text: String(p.type || 'Incident').toUpperCase(), tone: 'orange' },
        title: String(p.place || 'Incident location'),
        subtitle: p.vessel_type ? `Vessel type: ${p.vessel_type}` : undefined,
        facts: [
          { label: 'Incident', value: p.incident_number != null ? `UKMTO ${p.incident_number}` : '—' },
          { label: 'Date', value: p.ts ? new Date(Number(p.ts)).toISOString().slice(0, 10) : '—' },
          ...(flags ? [{ label: 'Flags', value: flags, tone: 'red' as const }] : []),
          ...(p.text ? [{ label: 'Report', value: String(p.text), wide: true }] : []),
        ],
        source: 'UKMTO · hormuz.data-tracking.net',
        coords: c,
        actions: [satelliteView(c[0], c[1], 7)],
        wide: true,
      }));
    });

    // Travel advisory → level card.
    map.on('click', 'advisory-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const lvl = typeof p.level === 'number' && Number.isFinite(p.level) ? p.level : null;
      const color = lvl === 4 ? '#FF3D3D' : lvl === 3 ? '#FF9100' : lvl === 2 ? '#FFD700' : lvl === 1 ? '#4CAF50' : '#78909C';
      const latest = p.latest && typeof p.latest === 'object' ? (p.latest as any) : {};
      popup(c, popupCard({
        accent: color,
        kind: 'TRAVEL ADVISORY · US STATE DEPT',
        chip: lvl != null
          ? { text: `LEVEL ${lvl} · ${String(p.level_label || '').toUpperCase()}`, tone: lvl >= 3 ? 'red' : lvl === 2 ? 'orange' : 'green' }
          : { text: 'ALERT / WARNING', tone: 'muted' },
        title: String(p.country || 'Country'),
        facts: [
          { label: 'Latest', value: String(latest.title || '—').slice(0, 160) },
          ...(latest.summary ? [{ label: 'Summary', value: String(latest.summary).slice(0, 400), wide: true }] : []),
          { label: 'Published', value: latest.ts ? new Date(Number(latest.ts)).toISOString().slice(0, 10) : '—' },
          ...(Number(p.alerts) > 0 ? [{ label: 'Other alerts', value: String(p.alerts) }] : []),
        ],
        source: 'US Department of State',
        coords: c,
        actions: [
          ...(latest.url ? [{ label: 'Advisory', href: String(latest.url) }] : []),
          satelliteView(c[0], c[1], 5),
        ],
        wide: true,
      }));
    });

    // Sanctioned country → SDN pressure card.
    map.on('click', 'sanctions-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const ents = Array.isArray(p.entities) ? p.entities.slice(0, 8) : [];
      popup(c, popupCard({
        accent: '#9575CD',
        kind: 'SANCTIONS · OFAC SDN',
        chip: { text: `${Number(p.count || 0).toLocaleString()} ENTITIES`, tone: 'red' },
        title: String(p.country || 'Country'),
        facts: [
          { label: 'SDN entities', value: Number(p.count || 0).toLocaleString() },
          ...(ents.length ? [{ label: 'Listed names', value: ents.join('\n'), wide: true, code: true }] : []),
        ],
        source: 'OFAC Specially Designated Nationals',
        coords: c,
        actions: [
          { label: 'OFAC SDN search', href: 'https://sanctionssearch.ofac.treas.gov/' },
          satelliteView(c[0], c[1], 5),
        ],
        wide: true,
      }));
    });

    // Sanctioned vessel / aircraft → SDN asset card.
    map.on('click', 'sanc-asset-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const isVessel = p.mmsi != null || p.imo != null;
      const ids = [
        p.mmsi ? `MMSI ${p.mmsi}` : null,
        p.imo || null,
        p.callsign ? `CS ${p.callsign}` : null,
        p.tail ? `Tail ${p.tail}` : null,
        p.icao24 ? `ICAO24 ${p.icao24}` : null,
      ].filter(Boolean).join(' · ');
      popup(c, popupCard({
        accent: '#FF3D3D',
        kind: `SANCTIONED ${isVessel ? 'VESSEL' : 'AIRCRAFT'} · OFAC SDN`,
        chip: p.live
          ? { text: 'LIVE POSITION', tone: 'red' }
          : { text: 'APPROX · FLAG CENTROID', tone: 'orange' },
        title: String(p.name || 'Sanctioned asset'),
        facts: [
          ...(ids ? [{ label: 'Identifiers', value: ids, wide: true }] : []),
          ...(p.flag ? [{ label: 'Flag', value: String(p.flag).toUpperCase() }] : []),
          ...(Array.isArray(p.countries) && p.countries.length ? [{ label: 'Countries', value: p.countries.join(', ').toUpperCase() }] : []),
          { label: 'Programs', value: Array.isArray(p.programs) ? p.programs.join(' · ') : '—' },
          ...(p.sanctions ? [{ label: 'Authority', value: String(p.sanctions), wide: true }] : []),
        ],
        source: 'US OFAC SDN via OpenSanctions (CC-BY 4.0)',
        coords: c,
        actions: [
          { label: 'OFAC SDN search', href: 'https://sanctionssearch.ofac.treas.gov/' },
          satelliteView(c[0], c[1], 7),
        ],
        wide: true,
      }));
    });

    // TV channel → stream card.
    map.on('click', 'tvchan-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const cats = Array.isArray(p.categories) ? p.categories.join(' · ') : null;
      popup(c, popupCard({
        accent: '#64B5F6',
        kind: 'LIVE TV · IPTV-ORG',
        chip: { text: String(p.country || '').toUpperCase() || 'TV', tone: 'blue' },
        title: String(p.name || 'TV channel'),
        media: p.stream_url
          ? `<video src="${p.stream_url}" autoplay muted playsinline controls style="width:100%;border-radius:4px;display:block;background:#000" onerror="this.outerHTML='<div style=&quot;padding:8px;font-size:11px;opacity:.7&quot;>Stream unavailable</div>'"></video>`
          : undefined,
        facts: [
          ...(cats ? [{ label: 'Categories', value: cats }] : []),
        ],
        source: 'iptv-org · public stream index',
        coords: c,
        actions: [
          ...(p.website ? [{ label: 'Channel site', href: String(p.website) }] : []),
          ...(p.stream_url ? [{ label: 'Open stream', href: String(p.stream_url) }] : []),
        ],
      }));
    });

    // Weather alert → severity card (NWS / WMO SWIC).
    map.on('click', 'wxalert-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#FFC400',
        kind: `WEATHER ALERT · ${String(p.source || '').toUpperCase()}`,
        chip: { text: String(p.severity || 'Alert').toUpperCase(), tone: p.severity === 'Extreme' || p.severity === 'Severe' ? 'red' : 'orange' },
        title: String(p.event || 'Weather alert'),
        facts: [
          { label: 'Area', value: String(p.area || p.country || '—') },
          { label: 'Headline', value: String(p.headline || '—'), wide: true },
          ...(p.urgency ? [{ label: 'Urgency', value: String(p.urgency) }] : []),
          ...(p.certainty ? [{ label: 'Certainty', value: String(p.certainty) }] : []),
          ...(p.expires ? [{ label: 'Expires', value: new Date(p.expires).toLocaleString() }] : []),
        ],
        source: p.source === 'nws' ? 'US National Weather Service' : 'WMO Severe Weather IC',
        coords: c,
        actions: [
          ...(p.url ? [{ label: 'CAP alert', href: String(p.url) }] : []),
          satelliteView(c[0], c[1], 5),
        ],
        wide: true,
      }));
    });

    // Refugee origin country → UNHCR flow card.
    map.on('click', 'refugee-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#4DB6AC',
        kind: 'REFUGEES · UNHCR',
        chip: { text: `${Number(p.total || 0).toLocaleString()} PEOPLE`, tone: 'orange' },
        title: String(p.country || 'Origin country'),
        facts: [
          { label: 'Refugees', value: Number(p.refugees || 0).toLocaleString() },
          { label: 'Asylum seekers', value: Number(p.asylum_seekers || 0).toLocaleString() },
          { label: 'IDPs', value: Number(p.idps || 0).toLocaleString() },
          { label: 'Year', value: String(p.year || '—') },
        ],
        source: 'UNHCR Refugee Data Finder',
        coords: c,
        actions: [
          { label: 'UNHCR data', href: 'https://www.unhcr.org/refugee-statistics/' },
          satelliteView(c[0], c[1], 4),
        ],
        wide: true,
      }));
    });

    // ACLED unrest event → disorder card.
    map.on('click', 'unrest-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#EC407A',
        kind: `UNREST · ${String(p.type || 'ACLED').toUpperCase()}`,
        chip: Number(p.fatalities || 0) > 0
          ? { text: `${p.fatalities} FATAL`, tone: 'red' }
          : { text: String(p.sub_type || 'EVENT').toUpperCase(), tone: 'orange' },
        title: String(p.location || p.sub_type || 'Unrest event'),
        facts: [
          { label: 'Country', value: `${p.country || '—'}${p.admin1 ? ' · ' + p.admin1 : ''}` },
          { label: 'Date', value: String(p.date || '—') },
          ...(p.actor ? [{ label: 'Actor', value: String(p.actor), wide: true }] : []),
          ...(p.notes ? [{ label: 'Notes', value: String(p.notes), wide: true }] : []),
        ],
        source: 'ACLED',
        coords: c,
        actions: [satelliteView(c[0], c[1], 8)],
        wide: true,
      }));
    });

    // Instability choropleth → CII breakdown card.
    map.on('click', 'instability-fill', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const comp = (k: string) => Number((p.cmp && (p.cmp as any)[k]) || 0);
      popup(c, popupCard({
        accent: '#E65100',
        kind: 'INSTABILITY · CII',
        chip: { text: `${Number(p.score || 0)}/100 ${String(p.tier || '').toUpperCase()}`, tone: Number(p.score) >= 65 ? 'red' : Number(p.score) >= 45 ? 'orange' : 'green' },
        title: String(p.country || 'Country'),
        facts: [
          { label: 'Advisory', value: String(comp('advisory')) },
          { label: 'Conflict', value: String(comp('conflict')) },
          { label: 'UCDP deaths', value: String(comp('ucdp')) },
          { label: 'Displacement', value: String(comp('idp')) },
          { label: 'Refugees', value: String(comp('refugees')) },
          { label: 'Sanctions', value: String(comp('sanctions')) },
          { label: 'Net outage', value: String(comp('outage')) },
        ],
        source: 'OSIRIS composite index',
        coords: c,
        actions: [satelliteView(c[0], c[1], 3)],
        wide: true,
      }));
    });

    // Cloud provider → status card.
    map.on('click', 'svc-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const inc = Array.isArray(p.incidents) ? p.incidents.slice(0, 4).map((i: any) => i.name).join('\n') : '';
      const dn = Array.isArray(p.components_down) ? p.components_down.slice(0, 6).map((i: any) => i.name).join('\n') : '';
      popup(c, popupCard({
        accent: '#40C4FF',
        kind: 'SERVICE STATUS',
        chip: { text: String(p.indicator || 'unknown').toUpperCase(), tone: p.indicator === 'none' ? 'green' : p.indicator === 'minor' || p.indicator === 'maintenance' ? 'yellow' : 'red' },
        title: String(p.name || 'Provider'),
        facts: [
          { label: 'Status', value: String(p.description || '—'), wide: true },
          ...(inc ? [{ label: 'Incidents', value: inc, wide: true, code: true }] : []),
          ...(dn ? [{ label: 'Components down', value: dn, wide: true, code: true }] : []),
        ],
        source: 'Public status page',
        coords: c,
        actions: [
          ...(p.url ? [{ label: 'Status page', href: String(p.url) }] : []),
        ],
        wide: true,
      }));
    });

    map.on('click', 'panoramax-pics', e => {
      const p = e.features?.[0]?.properties;
      if (!p?.id) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const img = pnxFile(String(p.id), 'sd');
      popup(c, popupCard({
        accent: '#26C6DA',
        kind: 'STREET LEVEL · PANORAMAX',
        chip: p.type === 'equirectangular' ? { text: '360°', tone: 'blue' } : undefined,
        title: 'Street photo',
        facts: [
          { label: 'Captured', value: p.ts ? String(p.ts).slice(0, 10) : '—', hint: p.heading != null ? `facing ${Math.round(Number(p.heading))}°` : undefined },
          { label: 'Camera', value: p.type === 'equirectangular' ? 'Panoramic' : 'Flat' },
        ],
        media: img ? `<img src="${img}" alt="Street photo" style="width:100%;border-radius:4px;display:block" loading="lazy">` : undefined,
        source: 'Panoramax · open imagery',
        coords: c,
        actions: [{ label: 'Open viewer', href: pnxViewer(String(p.id)) }, satelliteView(c[0], c[1], 17)],
        wide: !!img,
      }));
    });

    // Sequence line → card with the collection's first photo fetched via STAC.
    // A photo dot sitting on the same line wins over the track card.
    map.on('click', 'panoramax-lines', e => {
      const p = e.features?.[0]?.properties;
      if (!p?.id) return;
      if (map.queryRenderedFeatures(e.point, { layers: ['panoramax-pics', 'mapillary-imgs'] }).length) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#26C6DA',
        kind: 'STREET LEVEL · PANORAMAX',
        title: 'Photo sequence',
        facts: [
          { label: 'Captured', value: p.date ? String(p.date).slice(0, 10) : '—' },
          { label: 'Camera', value: p.type === 'equirectangular' ? 'Panoramic' : 'Flat' },
        ],
        source: 'Panoramax · open imagery',
        coords: c,
        actions: [{ label: 'Open viewer', href: `https://api.panoramax.xyz/#focus=map&map=17/${c[1].toFixed(5)}/${c[0].toFixed(5)}` }],
      }));
      fetch(`https://api.panoramax.xyz/api/collections/${encodeURIComponent(String(p.id))}/items?limit=1`)
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          const pic = d?.features?.[0];
          if (!pic?.id) return;
          const img = pnxFile(String(pic.id), 'sd');
          popup(c, popupCard({
            accent: '#26C6DA',
            kind: 'STREET LEVEL · PANORAMAX',
            title: 'Photo sequence',
            facts: [
              { label: 'Captured', value: p.date ? String(p.date).slice(0, 10) : '—', hint: pic.properties?.datetime ? `shot ${String(pic.properties.datetime).slice(0, 10)}` : undefined },
              { label: 'Camera', value: p.type === 'equirectangular' ? 'Panoramic' : 'Flat' },
            ],
            media: img ? `<img src="${img}" alt="Street photo" style="width:100%;border-radius:4px;display:block" loading="lazy">` : undefined,
            source: 'Panoramax · open imagery',
            coords: c,
            actions: [{ label: 'Open viewer', href: pnxViewer(String(pic.id)) }, satelliteView(c[0], c[1], 17)],
            wide: !!img,
          }));
        }).catch(() => {});
    });

    // Mapillary photo dot → card; thumbnail resolves through our proxy
    // (graph → CDN redirect) so the token never reaches the browser.
    map.on('click', 'mapillary-imgs', e => {
      const f = e.features?.[0];
      const p = f?.properties;
      const imgId = p?.id; // props.id is the real image key; f.id is tile-local
      if (imgId == null || !p) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#05CB63',
        kind: 'STREET LEVEL · MAPILLARY',
        chip: p.is_pano ? { text: '360°', tone: 'blue' } : undefined,
        title: 'Street photo',
        facts: [
          { label: 'Captured', value: p.captured_at ? new Date(Number(p.captured_at)).toISOString().slice(0, 10) : '—', hint: p.compass_angle != null ? `facing ${Math.round(Number(p.compass_angle))}°` : undefined },
          { label: 'Camera', value: p.is_pano ? 'Panoramic' : 'Flat' },
        ],
        media: `<img src="/api/mapillary-thumb/${imgId}" alt="Street photo" style="width:100%;border-radius:4px;display:block" loading="lazy">`,
        source: 'Mapillary',
        coords: c,
        actions: [{ label: 'Open Mapillary', href: `https://www.mapillary.com/app/?pKey=${imgId}&focus=photo` }, satelliteView(c[0], c[1], 17)],
        wide: true,
      }));
    });

    // Mapillary track line → sequence card; a photo dot wins over the track.
    map.on('click', 'mapillary-seq', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      if (map.queryRenderedFeatures(e.point, { layers: ['mapillary-imgs', 'panoramax-pics'] }).length) return;
      const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      popup(c, popupCard({
        accent: '#05CB63',
        kind: 'STREET LEVEL · MAPILLARY',
        title: 'Photo sequence',
        facts: [
          { label: 'Captured', value: p.captured_at ? new Date(Number(p.captured_at)).toISOString().slice(0, 10) : '—' },
          { label: 'Camera', value: p.is_pano ? 'Panoramic' : 'Flat' },
        ],
        source: 'Mapillary',
        coords: c,
        actions: [{ label: 'Zoom in for photos', href: `https://www.mapillary.com/app/?lat=${c[1].toFixed(5)}&lng=${c[0].toFixed(5)}&z=17` }, satelliteView(c[0], c[1], 17)],
      }));
    });

    // Cyclone eye / cone → storm card.
    const cycloneClick = (layerId: string) => {
      map.on('click', layerId, e => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const c: [number, number] = layerId === 'cyclones-dots'
          ? (e.features![0].geometry as any).coordinates
          : [e.lngLat.lng, e.lngLat.lat];
        popup(c, popupCard({
          accent: '#FF7043',
          kind: 'TROPICAL CYCLONE',
          title: p.name || 'Active storm',
          subtitle: p.basin ? `Basin: ${String(p.basin).toUpperCase()}` : undefined,
          stats: [
            { label: 'Wind', value: p.kt ? `${p.kt}` : '', unit: 'kt' },
            { label: 'Pressure', value: p.pressure ? `${p.pressure}` : '', unit: 'mb' },
            { label: 'Motion', value: p.dir != null ? `${p.dir}°` : '', hint: p.spd ? `${p.spd} kt` : undefined },
          ],
          facts: [
            { label: 'Classification', value: p.cls ? String(p.cls) : '' },
            { label: 'Updated', value: p.updated ? String(p.updated) : '', wide: true },
          ].filter(f => f.value),
          source: 'NOAA National Hurricane Center',
          coords: c,
          actions: [satelliteView(c[0], c[1], 5)],
        }));
      });
    };
    cycloneClick('cyclones-dots');
    cycloneClick('cyclones-cone');

    // Launch pad → mission card.
    map.on('click', 'launches-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const c: [number, number] = (e.features![0].geometry as any).coordinates;
      const t0 = p.windowStart ? new Date(p.windowStart).getTime() : NaN;
      const inH = Number.isFinite(t0) ? Math.max(0, Math.round((t0 - Date.now()) / 3600000)) : null;
      popup(c, popupCard({
        accent: '#FF7043',
        kind: 'LAUNCH',
        title: p.name || 'Upcoming launch',
        subtitle: p.pad || undefined,
        chip: p.live ? { text: 'LIVE', tone: 'red' } : undefined,
        stats: [
          { label: 'T-minus', value: inH != null ? (inH >= 24 ? `${Math.floor(inH / 24)}d ${inH % 24}h` : `${inH}h`) : '', hint: p.windowStart ? formatUtc(p.windowStart) || undefined : undefined },
          { label: 'Provider', value: p.provider || '' },
          { label: 'Status', value: p.status || '', hint: p.live ? 'webcast live' : undefined },
        ],
        facts: [
          { label: 'Rocket', value: p.rocket ? String(p.rocket) : '' },
          { label: 'Mission', value: p.mission ? String(p.mission) : '', hint: p.missionType ? String(p.missionType) : undefined },
          { label: 'Window', value: p.windowStart ? `${formatUtc(p.windowStart)} → ${formatUtc(p.windowEnd)}` : '', wide: true },
          { label: 'Site', value: [p.location, p.country].filter(Boolean).join(', ') || '', wide: true },
        ].filter(f => f.value),
        source: 'Launch Library 2 · thespacedevs',
        coords: c,
        actions: [satelliteView(c[0], c[1], 7)],
      }));
    });

    // ── Maritime Ports & Naval Bases ──
    map.on('click', 'maritime-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const coords = (e.features![0].geometry as any).coordinates;
      const typeColor = p.type === 'naval' ? '#FF3D3D' : p.type === 'energy' ? '#FF9500' : '#00BCD4';
      const typeLabel = p.type === 'naval' ? 'NAVAL BASE' : p.type === 'energy' ? 'ENERGY PORT' : 'CONTAINER PORT';
      // The route joins throughput and live counts into one string; newer
      // replies also send them apart.
      const rawThroughput = String(p.throughput ?? String(p.volume ?? '').split('|')[0]).trim();
      const hasThroughput = rawThroughput !== '' && rawThroughput !== 'undefined' && rawThroughput !== 'null';
      const throughput = hasThroughput ? splitFigure(rawThroughput) : null;
      const ais = yes(p.ais);
      const nearby = num(p.ships_nearby);
      const waiting = num(p.ships_waiting);
      const live = ais && Number.isFinite(nearby);
      const congestion: Record<string, Tone> = { NORMAL: 'green', CONGESTED: 'orange', SEVERE: 'red' };
      const stats: Stat[] = [];
      if (p.rank) stats.push({ label: 'World rank', value: `#${p.rank}` });
      if (throughput) stats.push({ label: 'Throughput', value: throughput.value, unit: throughput.unit.replace(/^TEU$/, 'TEU/yr') });
      else if (hasThroughput) stats.push({ label: 'Throughput', value: rawThroughput });
      if (live) stats.push({ label: 'Ships nearby', value: String(nearby), hint: 'within 50 km' });
      popup(coords, popupCard({
        accent: typeColor,
        kind: typeLabel,
        chip: live && nearby > 0 && p.congestion ? { text: String(p.congestion), tone: congestion[String(p.congestion)] } : undefined,
        title: p.name || 'Port',
        subtitle: countryName(p.country) || undefined,
        stats,
        facts: [
          { label: 'Fleet', value: p.fleet ? String(p.fleet) : '', wide: true },
          { label: 'Waiting', value: live && Number.isFinite(waiting) ? `${waiting} of ${nearby} ships` : '' },
        ],
        source: live ? 'Port register · live AIS' : 'Port register',
        coords,
        actions: [satelliteView(coords[0], coords[1], 13)],
      }));
    });

    // ── Maritime Chokepoints ──
    map.on('click', 'choke-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      const coords = (e.features![0].geometry as any).coordinates;
      const riskCol = p.risk === 'CRITICAL' ? '#FF1744' : p.risk === 'HIGH' ? '#FF9500' : p.risk === 'ELEVATED' ? '#FFD700' : '#00E676';
      const riskTone: Tone = p.risk === 'CRITICAL' ? 'red' : p.risk === 'HIGH' ? 'orange' : p.risk === 'ELEVATED' ? 'yellow' : 'green';
      const shareText = String(p.share ?? String(p.traffic ?? '').split('|')[0]).trim();
      const share = splitFigure(shareText);
      const ais = yes(p.ais);
      const nearby = num(p.ships_nearby);
      popup(coords, popupCard({
        accent: '#FF9500',
        kind: 'MARITIME CHOKEPOINT',
        title: p.name || 'Chokepoint',
        stats: [
          ...(share ? [{ label: 'Traffic', value: share.value, unit: share.unit }] : []),
          ...(ais && Number.isFinite(nearby) ? [{ label: 'Ships nearby', value: String(nearby), hint: 'within 100 km' }] : []),
          { label: 'Risk', value: titleCase(p.risk || 'unknown'), tone: riskTone },
        ],
        facts: [{ label: 'Role', value: share ? '' : shareText, wide: true }],
        source: ais ? 'TALOS · live AIS' : 'TALOS',
        coords,
        actions: [satelliteView(coords[0], coords[1], 9)],
      }));
    });

    // ── Live News (opens feed viewer) ──
    map.on('click', 'news-dots', e => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      onEntityClick?.({
        type: 'live_news',
        name: p.name,
        city: p.city,
        country: p.country,
        url: p.url,
        category: p.category,
        embed_allowed: p.embed_allowed !== false && p.embed_allowed !== 'false',
      });
    });

    // ── Live Alert pins: the report, the place it names, and its footage ──
    const alertPopupHtml = (reports: AlertPinProps[]) => {
      const [p, ...rest] = reports;
      const c = (ALERT_KINDS[p.kind as AlertKind] ?? ALERT_KINDS.news).color;
      const label = (ALERT_KINDS[p.kind as AlertKind] ?? ALERT_KINDS.news).label;
      const link = safeUrl(p.link);
      const video = safeUrl(p.video);
      const thumb = safeUrl(p.thumb);
      /* Footage plays in place where Telegram serves the file; a video it
         only shows in the app gets its preview and a way through to it. */
      const media = video
        ? `<video src="${esc(video)}"${thumb ? ` poster="${esc(thumb)}"` : ''} controls playsinline preload="none"></video>`
        : thumb
          ? `<a href="${esc(link ?? thumb)}" target="_blank" rel="noopener noreferrer" style="display:block;position:relative;">
              <img src="${esc(thumb)}" referrerpolicy="no-referrer" alt="">
              ${p.media_kind === 'video' ? `<span style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:rgba(0,0,0,0.78);color:#fff;font-size:9px;letter-spacing:0.14em;padding:5px 11px;border-radius:2px;">▶ WATCH ON TELEGRAM${p.duration ? ` · ${esc(p.duration)}` : ''}</span>` : ''}
            </a>`
          : '';
      return popupCard({
        accent: c,
        kind: label,
        when: timeAgo(p.published),
        title: p.title,
        subtitle: [p.source_name, p.lean].filter(Boolean).join(' · ') || undefined,
        facts: [
          { label: p.precision === 'region' ? 'Region named in the post' : 'Place named in the post', value: p.place_label, wide: true },
        ],
        media,
        list: { heading: 'Also here', items: rest.slice(0, 4).map(r => ({ text: r.title, href: r.link, meta: [r.source_name, timeAgo(r.published)].filter(Boolean).join(' · ') })) },
        source: p.source_name || 'Live alerts',
        actions: [{ label: 'Open post', href: p.link }],
        wide: true,
      });
    };

    /* Several reports can name the same town; they stack, newest first. */
    const reportsAt = (coords: [number, number], leadId?: string) => {
      const seen = new Set<string>();
      return alertPinsRef.current
        .filter(f => f.geometry.coordinates[0] === coords[0] && f.geometry.coordinates[1] === coords[1])
        .map(f => f.properties)
        .filter(p => !seen.has(p.id) && seen.add(p.id))
        .sort((a, b) => (a.id === leadId ? -1 : b.id === leadId ? 1 : Date.parse(b.published) - Date.parse(a.published)));
    };

    /** Rings the pin a popup is open on, and clears the ring when it closes. */
    const markSelected = (id: string) => {
      try { map.setFilter('alert-pin-selected', ['==', ['get','id'], id]); } catch { /* style not settled */ }
    };
    const openAlertPopup = (feature: AlertPinFeature, leadId?: string) => {
      popup(feature.geometry.coordinates, alertPopupHtml(reportsAt(feature.geometry.coordinates, leadId)));
      markSelected(feature.properties.id);
      popupRef.current?.once('close', () => markSelected(''));
    };

    map.on('click', 'alert-pin-dots', e => {
      // Matched by id: a rendered feature's geometry is tile-quantised, so it
      // does not equal the coordinates the pin was placed at.
      const ids = new Set((e.features ?? []).map(f => f.properties?.id));
      const lead = alertPinsRef.current.find(f => ids.has(f.properties.id));
      if (lead) openAlertPopup(lead);
    });

    openAlertPinRef.current = (id: string) => {
      const f = alertPinsRef.current.find(x => x.properties.id === id);
      if (f) openAlertPopup(f, id);
    };

    /*
     * Keep the canvas the size of its container.
     *
     * MapLibre reads the container once, when it is constructed, and falls
     * back to 400x300 if the container has no size yet. Its own trackResize
     * watches the window, which never fires when the container is what
     * changed — so a map built a frame too early stayed 400x300 inside a full
     * screen container for the rest of the session, which is what the live
     * site was serving: a small square of map in the corner of a black page.
     * A window resize did not recover it; one resize() call did.
     */
    const sizeToContainer = new ResizeObserver(() => map.resize());
    sizeToContainer.observe(container);

    return () => {
      sizeToContainer.disconnect();
      unwireCards();
      cancelAnimationFrame(hoverFrame);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Day/Night
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const update = () => {
      const src = map.getSource('day-night') as any;
      if (!src) return;
      if (!activeLayers.day_night) { src.setData(EMPTY_FC); return; }
      src.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [computeSolarTerminator()] }, properties: {} }] });
    };
    update();
    const iv = setInterval(update, 300000); // 5 min (was 1 min — shadow barely moves)
    return () => clearInterval(iv);
  }, [mapReady, activeLayers.day_night]);

  // Helper to set GeoJSON
  const setGeo = useCallback((source: string, features: any[]) => {
    const src = mapRef.current?.getSource(source) as any;
    if (src) src.setData({ type: 'FeatureCollection', features });
  }, []);

  const setVis = useCallback((ids: string[], visible: boolean) => {
    const map = mapRef.current;
    if (!map) return;
    ids.forEach(id => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none'); });
  }, []);

  // Flight data → GeoJSON (GPU rendered)
  useEffect(() => {
    if (!mapReady) return;
    const toFeatures = (arr: any[], decimate: number = 1) => {
      let filtered = arr || [];
      if (decimate > 1) {
        filtered = filtered.filter((_, i) => i % decimate === 0);
      }
      return filtered.map((f: any) => ({
        type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [f.lng, f.lat] },
        properties: { callsign: f.callsign, heading: f.heading || 0, alt: f.alt, model: f.model, speed_knots: f.speed_knots, registration: f.registration, icao24: f.icao24, squawk: f.squawk, grounded: f.grounded, aircraft_category: f.aircraft_category },
      }));
    };
    setGeo('flights', activeLayers.flights ? toFeatures(data.commercial_flights, 10) : []);
    setGeo('private-fl', activeLayers.private ? toFeatures(data.private_flights, 2) : []);
    setGeo('jets', activeLayers.jets ? toFeatures(data.private_jets, 2) : []);
    setGeo('military', activeLayers.military ? toFeatures(data.military_flights) : []);

    // A projected path ahead of each airborne aircraft: 20 minutes of travel
    // at its reported ground speed on its current heading. Grounded aircraft
    // and trackers without a speed report get no line.
    const trailFeatures: any[] = [];
    const trailSets: [any[], number, string][] = [
      [data.commercial_flights, 10, paletteRef.current.flightCivil],
      [data.private_flights, 2, paletteRef.current.flightPrivate],
      [data.private_jets, 2, paletteRef.current.flightGov],
      [data.military_flights, 1, paletteRef.current.flightMilitary],
    ];
    trailSets.forEach(([arr, decimate, color], i) => {
      const on = [activeLayers.flights, activeLayers.private, activeLayers.jets, activeLayers.military][i];
      if (!on || !arr) return;
      arr.filter((_: any, n: number) => n % decimate === 0).forEach((f: any) => {
        if (f.grounded || typeof f.heading !== 'number' || !(f.speed_knots > 0)) return;
        const end = travel(f.lat, f.lng, f.heading, Math.min(f.speed_knots, 1200) * 1852 * (20 / 60));
        trailFeatures.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[f.lng, f.lat], [end.lng, end.lat]] },
          properties: { icao24: f.icao24, color } });
      });
    });
    setGeo('flight-trails', trailFeatures);
  }, [mapReady, data.commercial_flights, data.private_flights, data.private_jets, data.military_flights, activeLayers.flights, activeLayers.private, activeLayers.jets, activeLayers.military]);

  /**
   * Pull the palette out of the document whenever it can have changed.
   *
   * Two triggers, and they need different timing. The Style Studio writes the
   * properties and then dispatches, so reading straight away is correct. A
   * theme switch flips a class on <body> from an effect in the page component
   * — a parent, so it runs *after* this one — and reading now would return the
   * outgoing theme. The extra frame covers that case.
   */
  useEffect(() => {
    const read = () => {
      const cs = getComputedStyle(document.body);
      const next = readMapPalette(name => cs.getPropertyValue(name));
      setPalette(prev => (MAP_PALETTE_KEYS.every(k => prev[k] === next[k]) ? prev : next));
    };
    read();
    const raf = requestAnimationFrame(read);
    window.addEventListener(STYLE_EVENT, read);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener(STYLE_EVENT, read);
    };
  }, [theme]);

    // Update aircraft icon colors dynamically on theme switch
    useEffect(() => {
      if (!mapReady || !mapRef.current) return;
      const map = mapRef.current;

      const updateMapIcon = (id: string, color: string, size: number) => {
        if (!map.hasImage(id)) return;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d')!;
        const cx = size / 2, cy = size / 2;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(cx, cy - size * 0.4);
        ctx.lineTo(cx - size * 0.12, cy + size * 0.1);
        ctx.lineTo(cx - size * 0.4, cy + size * 0.2);
        ctx.lineTo(cx - size * 0.4, cy + size * 0.3);
        ctx.lineTo(cx - size * 0.12, cy + size * 0.15);
        ctx.lineTo(cx, cy + size * 0.35);
        ctx.lineTo(cx + size * 0.12, cy + size * 0.15);
        ctx.lineTo(cx + size * 0.4, cy + size * 0.3);
        ctx.lineTo(cx + size * 0.4, cy + size * 0.2);
        ctx.lineTo(cx + size * 0.12, cy + size * 0.1);
        ctx.closePath();
        ctx.fill();
        map.updateImage(id, { width: size, height: size, data: new Uint8Array(ctx.getImageData(0, 0, size, size).data) });
      };

      updateMapIcon('plane-cyan', palette.flightCivil, 24);
      updateMapIcon('plane-green', palette.flightPrivate, 24);
      updateMapIcon('plane-pink', palette.flightGov, 24);
      updateMapIcon('plane-red', palette.flightMilitary, 24);
      updateMapIcon('plane-grey', palette.flightUnknown, 24);
    }, [mapReady, palette]);

  // OI's arcs take their three tones from the Style Studio (violet, magenta, indigo unless changed).
  useEffect(() => {
    oiGlobeRef.current?.setColors({ support: palette.oiSupport, oppose: palette.oiOppose, neutral: palette.oiNeutral });
  }, [palette.oiSupport, palette.oiOppose, palette.oiNeutral]);
  // Network Intel's links are OI arcs in a colour of their own: black unless changed.
  useEffect(() => {
    netArcsRef.current?.setColor(palette.netIntel);
  }, [palette.netIntel]);

    /* Cameras are circles and a label, so no image to rebuild — the colour is
       a paint property on each. */
    useEffect(() => {
      if (!mapReady || !mapRef.current) return;
      const map = mapRef.current;
      if (map.getLayer('cctv-dots')) map.setPaintProperty('cctv-dots', 'circle-color', palette.cctv);
      if (map.getLayer('cctv-label')) map.setPaintProperty('cctv-label', 'text-color', palette.cctv);
      const picked = getComputedStyle(document.body).getPropertyValue('--gold-primary').trim();
      if (picked && map.getLayer('cctv-picked-ring')) map.setPaintProperty('cctv-picked-ring', 'circle-stroke-color', picked);
      if (picked && map.getLayer('cctv-picked-slot')) map.setPaintProperty('cctv-picked-slot', 'text-color', picked);
    }, [mapReady, palette.cctv]);

  // ── DECOUPLED LAYER RENDERERS (Performance Optimized) ──

  useEffect(() => {
    if (!mapReady) return;
    setGeo('earthquakes', activeLayers.earthquakes && data.earthquakes ? data.earthquakes.map((eq: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [eq.lng, eq.lat] }, properties: { id: eq.id, magnitude: eq.magnitude, place: eq.place, depth: eq.depth, source: eq.source, time: eq.time, ts: eq.time, url: eq.url, tsunami: eq.tsunami, felt: eq.felt, alert: eq.alert, type: eq.type, detail: eq.detail, mmi: eq.mmi, cdi: eq.cdi, magType: eq.magType, status: eq.status } })) : []);
  }, [mapReady, data.earthquakes, activeLayers.earthquakes, setGeo]);

  /** Catalogue rows -> the packed form the 3D layer draws. */
  const toSatPoints = useCallback((rows: SatelliteRow[]): SatPoint[] => rows.map((s) => ({
    lng: s.lng,
    lat: s.lat,
    altKm: s.alt,
    color: parseColor(satColorFor(s.category, s.color, palette)),
    // Stations are the ones an operator is usually looking for, so they get
    // to be findable in a field of several hundred identical dots.
    size: s.category === 'science' || /ISS|TIANGONG/i.test(s.name || '') ? 2.2 : 1,
  })), [palette]);

  /**
   * Re-points the selection at the same satellite after a refresh.
   *
   * pick() returns an index into the last setPoints() array, and every poll
   * rebuilds that array — a filtered one changes length as well as order. Left
   * as a bare index the highlight ring quietly slides onto whichever satellite
   * now sits at that slot, taking the readout with it.
   */
  const resyncSatSelection = useCallback((rows: SatelliteRow[]) => {
    const id = satSelectedIdRef.current;
    if (!id) return;
    const i = rows.findIndex(r => r.noradId === id);
    // Filtered out, or gone from the catalogue: there is nothing to point at.
    if (i < 0) { clearSat(); return; }
    satPickedRef.current = i;
    satLayerRef.current?.setSelected(i);
    // The satellite has moved since it was clicked; the readout should say where
    // it is now, not where it was.
    setSelectedSat(prev => (prev ? { ...prev, lat: rows[i].lat, lng: rows[i].lng, alt: rows[i].alt } : prev));
  }, [clearSat]);

  useEffect(() => {
    if (!mapReady) return;
    const sats = data.satellites || [];
    const al = activeLayers as any;
    
    // If 'All Satellites' is on, show everything
    if (al.satellites) {
      setGeo('satellites', sats.map((s: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] }, properties: { name: s.name, color: satColorFor(s.category, s.color, palette), mission: s.mission, alt: s.alt, noradId: s.noradId, category: s.category } })));
      satRowsRef.current = sats;
      satLayerRef.current?.setPoints(toSatPoints(sats));
      resyncSatSelection(sats);
      return;
    }
    
    // Otherwise filter by enabled sub-layers
    const enabledCategories: string[] = [];
    if (al.sat_comms) enabledCategories.push('comms');
    if (al.sat_military) enabledCategories.push('military');
    if (al.sat_navigation) enabledCategories.push('navigation');
    if (al.sat_earth) enabledCategories.push('earth_obs');
    if (al.sat_science) enabledCategories.push('science');
    
    if (enabledCategories.length === 0) {
      setGeo('satellites', []);
      satRowsRef.current = [];
      satLayerRef.current?.setPoints([]);
      clearSat();
      return;
    }
    
    const filtered = sats.filter((s: any) => enabledCategories.includes(s.category));
    setGeo('satellites', filtered.map((s: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] }, properties: { name: s.name, color: satColorFor(s.category, s.color, palette), mission: s.mission, alt: s.alt, noradId: s.noradId, category: s.category } })));
    satRowsRef.current = filtered;
    satLayerRef.current?.setPoints(toSatPoints(filtered));
    resyncSatSelection(filtered);
  }, [mapReady, data.satellites, activeLayers.satellites, (activeLayers as any).sat_comms, (activeLayers as any).sat_military, (activeLayers as any).sat_navigation, (activeLayers as any).sat_earth, (activeLayers as any).sat_science, setGeo, toSatPoints, resyncSatSelection, clearSat]);

  useEffect(() => {
    if (!mapReady) return;
    // url has to travel with the feature: /api/gdelt gives every event its own
    // GDACS report link, and dropping it here is what left the popup with
    // nothing to link to.
    setGeo('gdelt', activeLayers.global_incidents && data.gdelt ? data.gdelt.map((e: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [e.lng, e.lat] }, properties: { name: e.name, url: e.url, kind: e.type, description: e.description, alert: e.alert, severity: e.severity, population: e.population, populationValue: e.populationValue, country: e.country, eventName: e.eventName, from: e.from, to: e.to, current: e.current, weeks: e.weeks } })) : []);
  }, [mapReady, data.gdelt, activeLayers.global_incidents, setGeo]);

  /* ── GDELT 2.0 Events ── */
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('gdelt-events', al.gdelt_events && data.gdelt_events ? data.gdelt_events.map((e: any) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [e.lng, e.lat] },
      properties: {
        name: e.name, country: e.country, quad: e.quad, quad_label: e.quad_label,
        tone: e.tone, goldstein: e.goldstein, articles: e.articles, url: e.url, date: e.date,
        event_code: e.event_code, root_code: e.root_code, sources: e.sources, ts: Date.parse(e.date) || 0,
      },
    })) : []);
  }, [mapReady, data.gdelt_events, (activeLayers as any).gdelt_events, setGeo]);

  /* ── Cloudflare Radar: outages ── */
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('cf-outages', al.cf_outages && data.cf_outages ? data.cf_outages.map((o: any) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [o.lng, o.lat] },
      properties: {
        country: o.country, country_name: o.country_name, scope: o.scope, cause: o.cause,
        event_type: o.event_type, description: o.description, start: o.start, end: o.end,
        ongoing: !!o.ongoing, url: o.url,
      },
    })) : []);
  }, [mapReady, data.cf_outages, (activeLayers as any).cf_outages, setGeo]);

  /* ── Cloudflare Radar: attack origins ── */
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('cf-attacks', al.cf_attacks && data.cf_attack_origins ? data.cf_attack_origins.map((a: any) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [a.lng, a.lat] },
      properties: { country: a.country, country_name: a.country_name, share: a.share },
    })) : []);
  }, [mapReady, data.cf_attack_origins, (activeLayers as any).cf_attacks, setGeo]);

  // Malware Threats
  useEffect(() => {
    if (!mapReady) return;
    const threats: any[] = activeLayers.malware && data.malware_threats ? data.malware_threats : [];
    // How many hosts on the map share each family, for the popup's word on the arcs.
    const kin = new Map<string, number>();
    for (const t of threats) kin.set(t.malware?.toLowerCase(), (kin.get(t.malware?.toLowerCase()) ?? 0) + 1);
    setGeo('malware-nodes', threats.map((t: any) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [t.lng, t.lat] },
      properties: {
        ip: t.ip, malware: t.malware, threat_type: t.threat_type,
        country: t.country, city: t.city, port: t.port,
        asn: t.asn, as_name: t.as_name,
        // How many listings point at this host — the dot is sized by it.
        listings: t.listings ?? 1,
        family_hosts: kin.get(t.malware?.toLowerCase()) ?? 1,
        first_seen: t.first_seen, last_seen: t.last_seen,
        reference: t.reference, source: t.source,
        detected_at: t.detected_at ?? 0,
      },
    })));
  }, [mapReady, data.malware_threats, activeLayers.malware, setGeo]);

  /* Detections that landed while the operator was watching get a ring for a
     minute. Without it a pushed feed is indistinguishable from a static one —
     nodes simply appear, and the thing that makes it live goes unseen. */
  useEffect(() => {
    if (!mapReady || !mapRef.current || !activeLayers.malware) return;
    const map = mapRef.current;

    /* Arrivals are rare — a handful an hour — so the common case is that there
       is nothing to draw. Tracking whether the last tick drew anything keeps
       this from pushing an empty collection into the source five times a
       second for the entire time the layer is on. */
    let drawing = false;

    const tick = () => {
      const now = Date.now();
      const beacons = arrivalBeacons(data.malware_threats ?? [], now);

      if (beacons.length === 0) {
        if (drawing) { setGeo('malware-new', []); drawing = false; }
        return;
      }

      setGeo('malware-new', beacons.map(b => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [b.lng, b.lat] },
        properties: { age: b.age },
      })));
      drawing = true;

      try {
        // One shared pulse, so the ring reads as a beacon rather than each
        // node breathing on its own schedule.
        map.setPaintProperty('malware-new-ring', 'circle-radius',
          ['interpolate', ['linear'], ['get', 'age'], 0, 6 + Math.sin(now / 200) * 2, 1, 26]);
      } catch { /* style not settled yet */ }
    };

    tick();
    const timer = setInterval(tick, 200);
    return () => { clearInterval(timer); setGeo('malware-new', []); };
  }, [mapReady, data.malware_threats, activeLayers.malware, setGeo]);

  /* ── NETWORK INTEL LINKS ── hosts of the same malware family, joined by OI's
     own arcs (see lib/net-intel-arcs). They used to be a lattice that tied
     each host to the next two in the list, whatever they were. */
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const arcs = attachNetIntelArcs(mapRef.current);
    arcs.setColor(paletteRef.current.netIntel);
    netArcsRef.current = arcs;
    return () => { netArcsRef.current = null; arcs.destroy(); };
  }, [mapReady]);
  useEffect(() => {
    const al = activeLayers as any;
    netArcsRef.current?.set([
      ...(activeLayers.malware && data.malware_threats ? data.malware_threats : []),
      // Botnet C2 hosts join the same families. Only those placed by their own
      // address: a line to a country centroid would end somewhere the host is not.
      ...(al.cyber_attacks && data.cyber_attacks ? data.cyber_attacks : [])
        .filter((c: any) => c.location_precision === 'city' && c.malware)
        .map((c: any) => ({ ip: c.ip, lng: c.lng, lat: c.lat, malware: c.malware, asn: c.as_number })),
    ]);
  }, [mapReady, activeLayers.malware, (activeLayers as any).cyber_attacks, data.malware_threats, data.cyber_attacks]);

  /* ══ BOTNET C2 INFRASTRUCTURE ══
     Static dots, no animation. The arcs that used to fly across this layer
     were drawn between a fabricated attacker origin and the C2's country, and
     the marching-ants animation read as traffic that no source had observed.
     A blocklist has no motion in it. */
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const al = activeLayers as any;
    const indicators = data.cyber_attacks;

    if (!al.cyber_attacks || !indicators?.length) {
      setGeo('cyber-heads', []);
      return;
    }

    // A C2 with neither a geolocation nor a known country has no honest position on a map.
    const dots = indicators
      .filter((c: any) => typeof c.lng === 'number' && typeof c.lat === 'number')
      .map((c: any) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
        properties: {
          id: c.id, ip: c.ip, port: c.port, malware: c.malware, status: c.status,
          hostname: c.hostname, country: c.country, city: c.city, as_number: c.as_number, as_name: c.as_name,
          first_seen: c.first_seen, last_online: c.last_online, location_precision: c.location_precision,
          source: c.source, reference: c.reference, reporter: c.reporter,
        },
      }));

    setGeo('cyber-heads', dots);
  }, [mapReady, (activeLayers as any).cyber_attacks, data.cyber_attacks, setGeo]);



  useEffect(() => {
    if (!mapReady) return;
    setGeo('cctv', activeLayers.cctv && data.cameras ? data.cameras.map((c: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lng, c.lat] }, properties: { id: c.id, name: c.name, city: c.city, country: c.country, source: c.source, feed_url: c.feed_url, stream_url: c.stream_url, stream_type: c.stream_type, external_url: c.external_url } })) : []);
  }, [mapReady, data.cameras, activeLayers.cctv, setGeo]);

  // The cameras on the camera wall, numbered as their tiles are.
  useEffect(() => {
    if (!mapReady) return;
    setGeo('cctv-picked', pickedCameras
      .map((c, i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [Number(c.lng), Number(c.lat)] }, properties: { id: c.id, slot: i + 1 } }))
      .filter(f => f.geometry.coordinates.every(Number.isFinite)));
  }, [mapReady, pickedCameras, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('fires', activeLayers.fires && data.fires ? data.fires.map((f: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [f.lng, f.lat] }, properties: { brightness: f.brightness, frp: f.frp, confidence: f.confidence, date: f.date, time: f.time, ts: Date.parse(f.date) || 0, type: f.type, title: f.title, satellite: f.satellite, instrument: f.instrument, daynight: f.daynight } })) : []);
  }, [mapReady, data.fires, activeLayers.fires, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('weather', activeLayers.weather && data.weather_events ? data.weather_events.map((w: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [w.lng, w.lat] }, properties: { title: w.title, type: w.type, icon: w.icon, severity: w.severity, source: w.source, id: w.id, date: w.date, ts: Date.parse(w.date) || 0, expires: w.expires, area: w.area, provider: w.provider, levelText: w.levelText, urgency: w.urgency, certainty: w.certainty, issuer: w.issuer, impact: w.impact, population: w.population } })) : []);
  }, [mapReady, data.weather_events, activeLayers.weather, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('infrastructure', activeLayers.infrastructure && data.infrastructure ? data.infrastructure.map((i: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [i.lng, i.lat] }, properties: { name: i.name, city: i.city, country: i.country, status: i.status, reactors: i.reactors, capacityMW: i.capacityMW, owner: i.owner, sourceUrl: i.sourceUrl ?? null } })) : []);
  }, [mapReady, data.infrastructure, activeLayers.infrastructure, setGeo]);

  // OSM site datasets — dams, data centres, military sites (api/osm-sites).
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    const sites = (arr: any[]) => (arr ?? []).map((s: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] }, properties: { name: s.name, kind: s.kind, operator: s.operator ?? null, detail: s.detail ?? null } }));
    setGeo('osm-dams', al.dams && (data as any).dams_sites ? sites((data as any).dams_sites) : []);
    setGeo('osm-datacenters', al.datacenters && (data as any).datacenter_sites ? sites((data as any).datacenter_sites) : []);
    setGeo('osm-military', al.military_bases && (data as any).military_bases ? sites((data as any).military_bases) : []);
    setGeo('osm-airports', al.airports && (data as any).airport_sites ? sites((data as any).airport_sites) : []);
    setGeo('osm-cities', al.cities && (data as any).city_sites ? sites((data as any).city_sites) : []);
    setGeo('osm-places', al.places && (data as any).place_sites ? sites((data as any).place_sites) : []);
    setGeo('borders-countries', al.countries && (data as any).country_borders ? (data as any).country_borders : []);
    setGeo('borders-provinces', al.provinces && (data as any).province_borders ? (data as any).province_borders : []);
    setGeo('disputed-areas', al.disputed && (data as any).disputed_areas
      ? (data as any).disputed_areas.map((a: any) => ({
          type: 'Feature',
          geometry: { type: 'MultiPolygon', coordinates: (a.rings ?? []).map((ring: number[][]) => [ring]) },
          properties: { name: a.name, heldBy: a.heldBy ?? null, claimedBy: a.claimedBy ?? null, note: a.note ?? null },
        }))
      : []);
  }, [mapReady, (data as any).dams_sites, (data as any).datacenter_sites, (data as any).military_bases, (data as any).airport_sites, (data as any).city_sites, (data as any).disputed_areas, (data as any).place_sites, (data as any).country_borders, (data as any).province_borders, (activeLayers as any).dams, (activeLayers as any).datacenters, (activeLayers as any).military_bases, (activeLayers as any).airports, (activeLayers as any).cities, (activeLayers as any).disputed, (activeLayers as any).places, (activeLayers as any).countries, (activeLayers as any).provinces, setGeo]);

  // GNSS interference cells (H3 hexes) + cyclones + launch pads.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    let gnssCancelled = false;
    if (al.gnss && (data as any).gnss_cells) {
      // ~46k daily gpsjam cells arrive as {h3, good, bad} — decode boundaries
      // client-side; h3-js is imported lazily so it costs nothing off-layer.
      import('h3-js').then(({ cellToBoundary }) => {
        if (gnssCancelled) return;
        setGeo('gnss', (data as any).gnss_cells.map((c: any) => {
          const ring = cellToBoundary(c.h3).map(([la, lo]) => [lo, la]);
          ring.push(ring[0]);
          return {
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [ring] },
            properties: { cell: c.h3, total: c.good + c.bad, bad: c.bad, pct: c.pct, band: c.band },
          };
        }));
      }).catch(() => {});
    } else {
      setGeo('gnss', []);
    }

    const storms: any[] = [];
    if (al.cyclones) for (const s of (data as any).cyclone_storms ?? []) {
      if (s.cone) storms.push({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [s.cone] }, properties: { role: 'cone', name: s.name, id: s.id } });
      if (s.track) storms.push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: s.track }, properties: { role: 'track', name: s.name, id: s.id } });
      if (s.pastTrack) storms.push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: s.pastTrack }, properties: { role: 'past', name: s.name, id: s.id } });
      if (Number.isFinite(s.lng) && Number.isFinite(s.lat)) storms.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] }, properties: { role: 'eye', name: s.name, id: s.id, cls: s.classification || '', kt: s.intensityKt || 0, pressure: s.pressureMb, basin: s.basin, dir: s.motionDir, spd: s.motionKt, updated: s.updatedAt, advisory: s.advisoryUrl } });
    }
    setGeo('cyclones', storms);

    setGeo('launches', al.launches && (data as any).launch_pads
      ? (data as any).launch_pads.map((l: any) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [l.lng, l.lat] },
          properties: { name: l.name, pad: l.pad, location: l.location, provider: l.provider, rocket: l.rocket, mission: l.mission, missionType: l.missionType, missionDesc: l.missionDesc, windowStart: l.windowStart, windowEnd: l.windowEnd, status: l.status, live: l.live, country: l.country, ts: Date.parse(l.windowStart) || 0 },
        }))
      : []);
    return () => { gnssCancelled = true; };
  }, [mapReady, (data as any).gnss_cells, (data as any).cyclone_storms, (data as any).launch_pads, (activeLayers as any).gnss, (activeLayers as any).cyclones, (activeLayers as any).launches, setGeo]);

  // Wildfire perimeters — burn-boundary polygons straight through.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('fire-perimeters', al.perimeters && (data as any).fire_perimeters
      ? (data as any).fire_perimeters.map((f: any) => ({ type: 'Feature', geometry: f.geometry, properties: f }))
      : []);
  }, [mapReady, (data as any).fire_perimeters, (activeLayers as any).perimeters, setGeo]);

  // Broadcast radio — station pins straight through; tags go in as an array
  // for the card's hint line.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('radio', al.radio && (data as any).radio_stations
      ? (data as any).radio_stations.map((s: any) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
          properties: { name: s.name, url: s.url, homepage: s.homepage, cat: s.cat, tags: s.tags, country: s.country, countryCode: s.countryCode, codec: s.codec, bitrate: s.bitrate, clicks: s.clicks },
        }))
      : []);
  }, [mapReady, (data as any).radio_stations, (activeLayers as any).radio, setGeo]);

  // FAA special-use airspace — zone polygons straight through.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('drone-airspace', al.airspace && (data as any).airspace_zones
      ? (data as any).airspace_zones.map((z: any) => ({ type: 'Feature', geometry: z.geometry, properties: z }))
      : []);
  }, [mapReady, (data as any).airspace_zones, (activeLayers as any).airspace, setGeo]);

  // GhostMaps — flatten GeometryCollections; KML already parsed server-side.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    const flat: any[] = [];
    if (al.ghostmaps) {
      for (const f of (data as any).ghostmaps ?? []) {
        if (f?.geometry?.type === 'GeometryCollection') {
          for (const g of f.geometry.geometries ?? []) flat.push({ ...f, geometry: g });
        } else if (f?.geometry) flat.push(f);
      }
    }
    setGeo('ghost-maps', flat);
  }, [mapReady, (data as any).ghostmaps, (activeLayers as any).ghostmaps, setGeo]);

  // PetaBencana — Indonesian crowdsourced disaster reports, straight through.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('petabencana', al.petabencana && (data as any).pb_reports
      ? (data as any).pb_reports.map((r: any) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [r.lng, r.lat] },
        properties: { ...r, ts: Date.parse(r.created_at) || 0 },
      })) : []);
  }, [mapReady, (data as any).pb_reports, (activeLayers as any).petabencana, setGeo]);

  // Air quality — model grid + OpenAQ stations, straight through.
  useEffect(() => {
    if (!mapReady) return;
    const al = activeLayers as any;
    setGeo('air-quality', al.airquality && (data as any).aq_points
      ? (data as any).aq_points.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
    setGeo('aq-stations', al.airquality && (data as any).aq_stations
      ? (data as any).aq_stations.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).aq_points, (data as any).aq_stations, (activeLayers as any).airquality, setGeo]);

  // PortWatch chokepoints
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('portwatch', al.portwatch && d.pw_chokepoints
      ? d.pw_chokepoints.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.date ? Date.parse(p.date) : undefined } })) : []);
  }, [mapReady, (data as any).pw_chokepoints, (activeLayers as any).portwatch, setGeo]);

  // Aircraft emergencies (squawk)
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('emergencies', al.emergencies && d.squawk_aircraft
      ? d.squawk_aircraft.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).squawk_aircraft, (activeLayers as any).emergencies, setGeo]);

  // WHO disease outbreaks
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('disease', al.disease && d.don_events
      ? d.don_events.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, disease_short: (p.disease || p.title || '').split(' - ')[0].slice(0, 40), ts: p.published ? Date.parse(p.published) : undefined } })) : []);
  }, [mapReady, (data as any).don_events, (activeLayers as any).disease, setGeo]);

  // UCDP armed conflict events
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('ucdp', al.ucdp && d.ucdp_events
      ? d.ucdp_events.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.date_start ? Date.parse(p.date_start) : undefined } })) : []);
  }, [mapReady, (data as any).ucdp_events, (activeLayers as any).ucdp, setGeo]);

  // IOM DTM displacement
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('displacement', al.displacement && d.dtm_events
      ? d.dtm_events.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.date ? Date.parse(p.date) : undefined } })) : []);
  }, [mapReady, (data as any).dtm_events, (activeLayers as any).displacement, setGeo]);

  // Windy webcams — viewport-scoped clusters straight through.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('windy-webcams', al.webcams && d.windy_webcams
      ? d.windy_webcams.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.updated ? Date.parse(p.updated) : undefined } })) : []);
  }, [mapReady, (data as any).windy_webcams, (activeLayers as any).webcams, setGeo]);

  // UKMTO maritime incidents — ts already epoch-ms from the route.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('ukmto', al.ukmto && d.ukmto_incidents
      ? d.ukmto_incidents.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, place_short: String(p.place || '').slice(0, 42), ts: p.ts ?? undefined } })) : []);
  }, [mapReady, (data as any).ukmto_incidents, (activeLayers as any).ukmto, setGeo]);

  // Travel advisories — one centroid dot per country, ts from latest item.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('advisories', al.advisories && d.advisory_countries
      ? d.advisory_countries.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, latest: p.latest ?? undefined, ts: p.latest?.ts ?? undefined } })) : []);
  }, [mapReady, (data as any).advisory_countries, (activeLayers as any).advisories, setGeo]);

  // OFAC SDN sanctions pressure — static rollup, no ts.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('sanctions', al.sanctions && d.sanctioned_countries
      ? d.sanctioned_countries.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).sanctioned_countries, (activeLayers as any).sanctions, setGeo]);

  // Weather alerts — NWS + WMO SWIC, event dots with sent-ts for playback.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('weather-alerts', al.weatheralerts && d.wx_alerts
      ? d.wx_alerts.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.sent ? Date.parse(p.sent) : p.onset ? Date.parse(p.onset) : undefined } })) : []);
  }, [mapReady, (data as any).wx_alerts, (activeLayers as any).weatheralerts, setGeo]);

  // UNHCR refugee origins — annual snapshot, no ts.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('refugees', al.refugees && d.refugee_origins
      ? d.refugee_origins.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, total_k: `${Math.round((p.total || 0) / 1000)}k` } })) : []);
  }, [mapReady, (data as any).refugee_origins, (activeLayers as any).refugees, setGeo]);

  // ACLED unrest events — dated, joins playback.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('unrest', al.unrest && d.unrest_events
      ? d.unrest_events.map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: { ...p, ts: p.date ? Date.parse(p.date) : undefined } })) : []);
  }, [mapReady, (data as any).unrest_events, (activeLayers as any).unrest, setGeo]);

  // CII choropleth — scores joined onto Natural Earth admin-0 geometry.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    if (!al.instability || !d.cii_countries || !d.country_borders) { setGeo('instability', []); return; }
    const scores = new Map<string, any>(d.cii_countries.map((c: any) => [c.iso, c]));
    const feats = (d.country_borders as any[]).filter((f: any) => scores.has(f.properties?.iso2))
      .map((f: any) => {
        const s = scores.get(f.properties.iso2);
        return { ...f, properties: { ...f.properties, iso: s.iso, country: s.country, score: s.score, tier: s.tier, cmp: s.c } };
      });
    setGeo('instability', feats);
  }, [mapReady, (data as any).cii_countries, (data as any).country_borders, (activeLayers as any).instability, setGeo]);

  // Cloud provider status — HQ dots, snapshot (no ts).
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('svc-status', al.svcstatus && d.svc_providers
      ? d.svc_providers.filter((p: any) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
          .map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).svc_providers, (activeLayers as any).svcstatus, setGeo]);

  // Sanctioned vessels & aircraft — OFAC SDN assets; live joins ride the
  // AIS/ADS-B caches, the rest sit on flag-country centroids (approx flag).
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('sanctioned-assets', al.sanctioned_assets && d.sanc_assets
      ? d.sanc_assets
          .filter((p: any) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
          .map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).sanc_assets, (activeLayers as any).sanctioned_assets, setGeo]);

  // Live TV channels — iptv-org catalogue at country centroids.
  useEffect(() => {
    const al = activeLayers as any;
    const d = data as any;
    setGeo('tv-channels', al.tv && d.tv_channels
      ? d.tv_channels
          .filter((p: any) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
          .map((p: any) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] }, properties: p })) : []);
  }, [mapReady, (data as any).tv_channels, (activeLayers as any).tv, setGeo]);

  /* ── Time playback — scrub hides features newer than the cutoff ── */
  const TIME_LAYERS: Record<string, any[] | null> = {
    'eq-circles': null,
    'eq-label': ['>=', ['get', 'magnitude'], 4.5],
    'fires-heat': null,
    'weather-glow': null,
    'weather-dots': null,
    'weather-label': null,
    'gdelt-events-dots': null,
    'petabencana-dots': null,
    'petabencana-label': null,
    'portwatch-dots': null,
    'portwatch-label': null,
    'disease-dots': null,
    'disease-label': null,
    'ucdp-dots': null,
    'ucdp-label': null,
    'displacement-dots': null,
    'displacement-label': null,
    'webcams-dots': null,
    'webcams-label': null,
    'ukmto-dots': null,
    'ukmto-label': null,
    'advisory-dots': null,
    'advisory-label': null,
    'wxalert-dots': null,
    'wxalert-label': null,
    'unrest-dots': null,
    'unrest-label': null,
    'launches-dots': null,
    'launches-label': null,
    'ship-dots': null,
    'ship-label': null,
  };
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const [id, base] of Object.entries(TIME_LAYERS)) {
      if (!map.getLayer(id)) continue;
      const f = timeCutoff == null ? base : ['all', ...(base ? [base] : []), ['<=', ['get', 'ts'], timeCutoff]];
      map.setFilter(id, f as any);
    }
  }, [mapReady, timeCutoff]);

  useEffect(() => {
    if (!mapReady) return;
    // Live ship counts mean something only while AIS positions are arriving.
    const ais = (data.maritime_ships?.length ?? 0) > 0;
    setGeo('maritime', activeLayers.maritime && data.maritime_ports ? data.maritime_ports.map((p: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { name: p.name, country: p.country, type: p.type, volume: p.volume, fleet: p.fleet, rank: p.rank, throughput: p.throughput, ships_nearby: p.ships_nearby, ships_waiting: p.ships_waiting, congestion: p.congestion, ais } })) : []);
    setGeo('maritime-choke', activeLayers.maritime && data.maritime_chokepoints ? data.maritime_chokepoints.map((c: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lng, c.lat] }, properties: { name: c.name, traffic: c.traffic, risk: c.risk, share: c.share, ships_nearby: c.ships_nearby, ais } })) : []);
    setGeo('maritime-ships', activeLayers.maritime && data.maritime_ships ? data.maritime_ships.map((s: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] }, properties: { name: s.name || s.mmsi?.toString(), mmsi: s.mmsi, timestamp: s.timestamp, ts: Date.parse(s.timestamp) || 0, type: s.type || 'cargo', speed: s.speed, heading: s.heading, destination: s.destination, flag: s.flag } })) : []);
  }, [mapReady, data.maritime_ports, data.maritime_chokepoints, data.maritime_ships, activeLayers.maritime, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('balloons', activeLayers.balloons && data.balloons ? data.balloons.map((b: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [b.lng, b.lat] }, properties: { callsign: b.callsign, type: b.type, status: b.status, altitude: b.altitude, speed: b.speed, verticalRate: b.verticalRate, temperature: b.temperature, color: b.color } })) : []);
  }, [mapReady, data.balloons, activeLayers.balloons, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('radiation', activeLayers.radiation && data.radiation ? data.radiation.map((r: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [r.lng, r.lat] }, properties: { name: r.name, city: r.city, country: r.country, reading: r.reading, status: r.status, network: r.network } })) : []);
  }, [mapReady, data.radiation, activeLayers.radiation, setGeo]);

  // ══ OSIRIS SDK — Lattice Sensor Mesh ══
  // Uses real submarine cable data for SEA domain, curated routes for AIR/INTEL
  useEffect(() => {
    if (!mapReady) return;
    setGeo('sdk-entities', []);

    const anySDK = activeLayers.sdk_sea || activeLayers.sdk_air || activeLayers.sdk_naval;
    if (!anySDK) {
      setGeo('sdk-links', []);
      return;
    }

    const links: any[] = [];

    // ── SEA DOMAIN: Real submarine cable data (1-for-1 Match) ──
    if (activeLayers.sdk_sea && data.submarine_cables) {
      const ignoredColors = new Set(['#9BB5CC', '#A0B8CD', '#8EABC2', '#9bb5cc', '#a0b8cd', '#8eabc2']);
      for (const cable of data.submarine_cables) {
        if (!cable.geometry) continue;
        
        // Remove the light blue background arcs
        if (cable.properties?.color && ignoredColors.has(cable.properties.color)) continue;
        
        links.push({
          type: 'Feature',
          geometry: cable.geometry, // Raw topographic paths exactly from Submarine Map
          properties: {
            domain: 'SEA',
            fromName: cable.properties?.name || 'Submarine Cable',
            toName: cable.properties?.landing_points || '',
            source: 'Global Subsea Cable Network',
            url: 'https://www.submarinecablemap.com/',
            ...cable.properties,
            color: '#1976D2', // Darker blue as requested, more transparent in layer paint
          },
        });
      }
    }

    setGeo('sdk-links', links);
  }, [mapReady, activeLayers.sdk_sea, activeLayers.sdk_air, activeLayers.sdk_naval, data.submarine_cables, setGeo]);

  useEffect(() => {
    if (!mapReady) return;
    setGeo('live-news', activeLayers.live_news && data.live_feeds ? data.live_feeds.map((f: any) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [f.lng, f.lat] }, properties: { name: f.name, city: f.city, country: f.country, url: f.url, category: f.category, embed_allowed: f.embed_allowed !== false } })) : []);
  }, [mapReady, data.live_feeds, activeLayers.live_news, setGeo]);

  // Live Alert pins. Kept whole in the ref even when the layer is off, so the
  // feed's locate button can still open a report's pin.
  useEffect(() => {
    if (!mapReady) return;
    const reports: PinnedReport[] = Array.isArray(data.alert_pins) ? data.alert_pins : [];
    /* The feed hides what its filters exclude; the map follows it, so a search
       or a theatre filter narrows the pins to the reports being read. */
    const shown = alertPinIds ? new Set(alertPinIds) : null;
    const now = Date.now();

    const placed = reports.flatMap((n): { n: PinnedReport; lat: number; lng: number }[] => {
      if (!n?.place || !Array.isArray(n.coords)) return [];
      const [lat, lng] = n.coords;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      if (shown && !shown.has(n.id)) return [];
      return [{ n, lat, lng }];
    });

    // How many reports name each place, so a town can say it carries several.
    const perPlace = new Map<string, number>();
    for (const { lat, lng } of placed) {
      const key = `${lat},${lng}`;
      perPlace.set(key, (perPlace.get(key) ?? 0) + 1);
    }

    alertPinsRef.current = placed.map(({ n, lat, lng }): AlertPinFeature => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: {
        id: n.id,
        kind: n.alert_kind === 'rocket' || n.alert_kind === 'event' ? n.alert_kind : 'news',
        stack: perPlace.get(`${lat},${lng}`) ?? 1,
        fresh: now - Date.parse(n.published) < ALERT_FRESH_MS,
        title: n.title,
        source_name: n.source_name,
        lean: n.lean ?? '',
        published: n.published,
        link: n.link ?? '',
        place_name: n.place!.name,
        place_label: n.place!.label,
        precision: n.place!.precision,
        media_kind: n.media?.kind ?? '',
        video: n.media?.video ?? '',
        thumb: n.media?.thumb ?? '',
        duration: n.media?.duration ?? '',
      },
    }));
    setGeo('alert-pins', activeLayers.alert_pins ? alertPinsRef.current : []);
  }, [mapReady, data.alert_pins, activeLayers.alert_pins, alertPinIds, setGeo]);

  /* The newest reports pulse, so something that just landed catches the eye
     without the other pins moving. Same 200ms tick the malware ring uses. */
  useEffect(() => {
    if (!mapReady || !mapRef.current || !activeLayers.alert_pins) return;
    const map = mapRef.current;
    const tick = () => {
      try {
        map.setPaintProperty('alert-pin-pulse', 'circle-radius', 9 + Math.sin(Date.now() / 260) * 3.5);
        map.setPaintProperty('alert-pin-pulse', 'circle-stroke-opacity', 0.55 + Math.sin(Date.now() / 260) * 0.25);
      } catch { /* style not settled yet */ }
    };
    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [mapReady, activeLayers.alert_pins]);


  useEffect(() => {
    if (!mapReady) return;
    // 🔴 CONFLICT ZONES - Live from /api/conflicts 🔴
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/conflicts');
        if (cancelled) return;
        if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
        const conflictData = await res.json();
        if (cancelled) return;

        /* One marker per zone. The headlines that mention a zone are listed in
           its popup, not plotted: a headline names a place, not where on the
           map something happened. */
        const zoneFeatures = (conflictData.zones || []).map((z: any) => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [z.lng, z.lat] },
          properties: {
            label: z.label,
            severity: z.severity,
            description: z.description,
            sourceUrl: z.sourceUrl,
            headlineCount: z.headlineCount ?? 0,
            // Feature properties come back flat, so the list travels as JSON.
            headlines: JSON.stringify((z.headlines || []).slice(0, 4)),
          },
        }));

        setGeo('conflict-zones', zoneFeatures);
      } catch (e) {
        // Fallback: if API fails, use minimal known zones
        const FALLBACK_ZONES = [
          { label: 'UKRAINE WAR', severity: 'war', lat: 48.5, lng: 31.2, description: 'Ongoing Russian invasion of Ukraine.', sourceUrl: 'https://liveuamap.com/' },
          { label: 'GAZA CONFLICT', severity: 'war', lat: 31.35, lng: 34.35, description: 'Active military operations in Gaza.', sourceUrl: 'https://israelpalestine.liveuamap.com/' },
          { label: 'SUDAN CIVIL WAR', severity: 'war', lat: 15.0, lng: 30.0, description: 'SAF vs RSF armed conflict.', sourceUrl: 'https://sudan.liveuamap.com/' },
          { label: 'YEMEN WAR', severity: 'war', lat: 15.5, lng: 48.0, description: 'Houthi operations and Red Sea threats.', sourceUrl: 'https://yemen.liveuamap.com/' },
          { label: 'MYANMAR CONFLICT', severity: 'war', lat: 19.5, lng: 96.5, description: 'Military junta vs opposition forces.', sourceUrl: 'https://myanmar.liveuamap.com/' },
          { label: 'SYRIA', severity: 'high', lat: 35.0, lng: 38.5, description: 'Ongoing civil conflict.', sourceUrl: 'https://syria.liveuamap.com/' },
        ];
        const fallbackFeatures = FALLBACK_ZONES.map(z => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [z.lng, z.lat] },
          properties: { label: z.label, severity: z.severity, description: z.description, sourceUrl: z.sourceUrl },
        }));
        setGeo('conflict-zones', fallbackFeatures);
      }
    })();
    return () => { cancelled = true; };
  }, [mapReady, setGeo]);


  // Visibility
  useEffect(() => {
    if (!mapReady) return;
    setVis(['eq-circles','eq-label'], activeLayers.earthquakes);
    const anySat = activeLayers.satellites || (activeLayers as any).sat_comms || (activeLayers as any).sat_military || (activeLayers as any).sat_navigation || (activeLayers as any).sat_earth || (activeLayers as any).sat_science;
    // The circle layers stay hidden whatever the toggles say — the 3D layer
    // is the single representation, and showing both drew every satellite
    // twice, once flat on the ground and once at altitude.
    setVis(['sat-glow','sat-dots'], false);
    // Clearing the 3D layer is what actually turns satellites off.
    if (!anySat) { satRowsRef.current = []; satLayerRef.current?.setPoints([]); }
    setVis(['gdelt-dots'], activeLayers.global_incidents);
    setVis(['gdelt-events-dots'], (activeLayers as any).gdelt_events);
    setVis(['cf-outage-halo','cf-outage-dots','cf-outage-label'], (activeLayers as any).cf_outages);
    setVis(['cf-attack-dots','cf-attack-label'], (activeLayers as any).cf_attacks);

    setVis(['malware-glow','malware-dots','malware-label','malware-new-ring'], activeLayers.malware);
    setVis(['cyber-heads','cyber-labels'], (activeLayers as any).cyber_attacks);
    setVis(['day-night-fill'], activeLayers.day_night);
    setVis(['fl-commercial','fl-commercial-label'], activeLayers.flights);
    setVis(['fl-private','fl-private-label'], activeLayers.private);
    setVis(['fl-jets','fl-jets-label'], activeLayers.jets);
    setVis(['fl-military','fl-military-label'], activeLayers.military);
    setVis(['fl-trails'], activeLayers.flights || activeLayers.private || activeLayers.jets || activeLayers.military);
    setVis(['cctv-glow','cctv-dots','cctv-label'], activeLayers.cctv);
    setVis(['fires-heat'], activeLayers.fires);
    setVis(['weather-glow','weather-dots','weather-label'], activeLayers.weather);
    setVis(['infra-glow','infra-dots','infra-label'], activeLayers.infrastructure);
    setVis(['osm-dams-dots','osm-dams-label'], (activeLayers as any).dams);
    setVis(['osm-dc-dots','osm-dc-label'], (activeLayers as any).datacenters);
    setVis(['osm-mil-dots','osm-mil-label'], (activeLayers as any).military_bases);
    setVis(['osm-air-dots','osm-air-label'], (activeLayers as any).airports);
    setVis(['osm-city-dots','osm-city-label'], (activeLayers as any).cities);
    setVis(['osm-places-dots','osm-places-label'], (activeLayers as any).places);
    setVis(['disputed-areas-fill','disputed-areas-line','disputed-areas-label'], (activeLayers as any).disputed);
    setVis(['borders-countries-fill','borders-countries-line'], (activeLayers as any).countries);
    setVis(['borders-provinces-fill','borders-provinces-line'], (activeLayers as any).provinces);
    setVis(['gnss-cells-fill','gnss-cells-line'], (activeLayers as any).gnss);
    setVis(['cyclones-cone','cyclones-cone-line','cyclones-past','cyclones-track','cyclones-dots','cyclones-label'], (activeLayers as any).cyclones);
    setVis(['launches-dots','launches-label'], (activeLayers as any).launches);
    setVis(['alpr-us-dots','alpr-ca-dots'], (activeLayers as any).alpr);
    setVis(['perimeters-fill','perimeters-line','perimeters-label'], (activeLayers as any).perimeters);
    setVis(['radio-dots','radio-label'], (activeLayers as any).radio);
    setVis(['gibs-imagery-tiles'], (activeLayers as any).satimagery);
    setVis(['airspace-fill','airspace-line','airspace-label'], (activeLayers as any).airspace);
    setVis(['traffic-live-lines'], (activeLayers as any).trafficlive);
    setVis(['ghostmaps-fill','ghostmaps-line','ghostmaps-points','ghostmaps-label'], (activeLayers as any).ghostmaps);
    setVis(['petabencana-dots','petabencana-label'], (activeLayers as any).petabencana);
    setVis(['aq-dots','aq-stations-dots','aq-stations-label'], (activeLayers as any).airquality);
    setVis(['portwatch-dots','portwatch-label'], (activeLayers as any).portwatch);
    setVis(['emergencies-dots','emergencies-label'], (activeLayers as any).emergencies);
    setVis(['disease-dots','disease-label'], (activeLayers as any).disease);
    setVis(['ucdp-dots','ucdp-label'], (activeLayers as any).ucdp);
    setVis(['displacement-dots','displacement-label'], (activeLayers as any).displacement);
    setVis(['webcams-dots','webcams-label'], (activeLayers as any).webcams);
    setVis(['ukmto-dots','ukmto-label'], (activeLayers as any).ukmto);
    setVis(['advisory-dots','advisory-label'], (activeLayers as any).advisories);
    setVis(['sanctions-dots','sanctions-label'], (activeLayers as any).sanctions);
    setVis(['sanc-asset-dots','sanc-asset-label'], (activeLayers as any).sanctioned_assets);
    setVis(['tvchan-dots','tvchan-label'], (activeLayers as any).tv);
    setVis(['wxalert-dots','wxalert-label'], (activeLayers as any).weatheralerts);
    setVis(['refugee-dots','refugee-label'], (activeLayers as any).refugees);
    setVis(['unrest-dots','unrest-label'], (activeLayers as any).unrest);
    setVis(['instability-fill','instability-label'], (activeLayers as any).instability);
    setVis(['svc-dots','svc-label'], (activeLayers as any).svcstatus);
    setVis(['panoramax-lines','panoramax-pics','mapillary-seq','mapillary-imgs'], (activeLayers as any).streetlevel);
    setVis(['maritime-glow','maritime-dots','maritime-label'], activeLayers.maritime);
    setVis(['choke-glow','choke-dots','choke-label'], activeLayers.maritime);
    setVis(['ship-dots','ship-label'], activeLayers.maritime);
    setVis(['news-glow','news-dots','news-label'], activeLayers.live_news);
    setVis(['alert-pin-glow','alert-pin-dots','alert-pin-label','alert-pin-pulse','alert-pin-selected'], activeLayers.alert_pins);
    setVis(['conflict-icons'], activeLayers.conflict_zones !== false);

    setVis(['balloon-dots','balloon-label'], activeLayers.balloons);
    setVis(['rad-glow','rad-dots','rad-label'], activeLayers.radiation);
    setVis(['sdk-sea','sdk-sea-glow','sdk-sea-atmo'], activeLayers.sdk_sea !== false);
    setVis(['sdk-air','sdk-air-glow','sdk-air-atmo'], activeLayers.sdk_air !== false);
    setVis(['sdk-intel','sdk-intel-glow','sdk-intel-atmo'], activeLayers.sdk_naval !== false);
    // Sweep layers always visible when data is present (controlled by useEffect)
    setVis(['sweep-connections','sweep-pulse-ring','sweep-device-glow','sweep-device-dots','sweep-device-labels'], true);
  }, [mapReady, activeLayers, setVis]);

  // IP Sweep visualization
  useEffect(() => {
    if (!mapReady) return;
    if (!sweepData?.devices?.length) {
      setGeo('ip-sweep-devices', []);
      setGeo('ip-sweep-pulse', []);
      setGeo('ip-sweep-connections', []);
      return;
    }

    const map = mapRef.current;
    if (!map) return;

    const { center, devices } = sweepData;
    const centerCoord: [number, number] = [center.lng, center.lat];

    // Switch to globe and fly to the sweep location
    try {
      applyMapProjection(map, 'globe');
      map.setSky({ 'sky-color': '#0A0A0F', 'sky-horizon-blend': 0.02, 'horizon-color': '#0A0A0F', 'horizon-fog-blend': 0.02 });
    } catch { /* projection may not be supported */ }

    map.flyTo({ center: centerCoord, zoom: 14, pitch: 50, bearing: -20, duration: 3000, essential: true });

    // Set center pulse
    setGeo('ip-sweep-pulse', [{
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: centerCoord },
      properties: { ip: sweepData.target_ip },
    }]);

    // Build device features spread in a circle around center
    const allDeviceFeatures = devices.map((d: any, i: number) => {
      const angle = (i / devices.length) * Math.PI * 2;
      const radius = 0.001 + ((i % 7 + 1) * 0.0004);
      const dLng = centerCoord[0] + Math.cos(angle) * radius * (1 / Math.cos(center.lat * Math.PI / 180));
      const dLat = centerCoord[1] + Math.sin(angle) * radius;
      return {
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [dLng, dLat] },
        properties: {
          ip: d.ip, device_type: d.device_type, device_icon: d.device_icon,
          color: d.device_color, risk_level: d.risk_level,
          ports: JSON.stringify(d.ports), hostnames: JSON.stringify(d.hostnames),
          vulns: JSON.stringify(d.vulns), cpes: JSON.stringify(d.cpes), tags: JSON.stringify(d.tags),
        },
      };
    });

    // Connection lines from center to each device
    const connectionFeatures = allDeviceFeatures.map((f: any) => ({
      type: 'Feature' as const,
      geometry: { type: 'LineString' as const, coordinates: [centerCoord, f.geometry.coordinates] },
      properties: { color: f.properties.color },
    }));

    // Stagger the appearance after 3s flyTo completes
    const timer = setTimeout(() => {
      setGeo('ip-sweep-connections', connectionFeatures);
      const batchSize = 5;
      const batches = Math.ceil(allDeviceFeatures.length / batchSize);
      for (let b = 0; b < batches; b++) {
        setTimeout(() => {
          setGeo('ip-sweep-devices', allDeviceFeatures.slice(0, (b + 1) * batchSize));
        }, b * 100);
      }
    }, 3000);

    return () => clearTimeout(timer);
  }, [mapReady, sweepData, setGeo]);

  // Scan Targets visualization
  useEffect(() => {
    if (!mapReady || !mapRef.current || !scanTargets) return;
    const map = mapRef.current;
    
    const features = scanTargets.map(t => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [t.lng, t.lat] },
      properties: { ...t }
    }));
    
    const src = map.getSource('scan-targets') as maplibregl.GeoJSONSource;
    if (src) src.setData({ type: 'FeatureCollection', features });
  }, [scanTargets, mapReady]);

  // Projection changes are independent of terrain. Toggling elevation must not
  // zoom, tilt, or reposition the camera the user has already chosen.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const apply = () => {
      try {
        const previousMode = containerRef.current?.dataset.mapProjection;
        const projectionChanged = applyMapProjection(map, projection, terrainEnabled);
        const configureSky = projectionChanged || !previousMode;
        if (containerRef.current) containerRef.current.dataset.mapProjection = projection;
        if (projection === 'globe') {
          // The overview globe's resting tilt, which used to be the initial
          // pitch. Only when arriving from the flat map (or at start): terrain
          // swaps the globe's projection too, and must never re-tilt a camera
          // the user has already placed.
          if (previousMode !== projection && map.getPitch() < 0.5) map.easeTo({ pitch: 20, duration: 1200 });
          try {
            if (configureSky) map.setSky({
              'sky-color': '#04040A',
              'sky-horizon-blend': 0.5,
              'horizon-color': '#0a0a1a',
              'horizon-fog-blend': 0.3,
              'fog-color': '#04040A',
              'fog-ground-blend': 0.9,
            });
          } catch (e) { console.warn('[OSIRIS] Suppressed error:', e instanceof Error ? e.message : e); }
        } else {
          if (map.getPitch() > 0.5) map.easeTo({ pitch: 0, duration: 350 });
        }
      } catch (e) {
        console.warn('Projection switch failed:', e);
      }
    };
    // Switched-off terrain eases away first. Keep its projection until it is
    // gone, so the globe never has to draw that terrain for those frames.
    if (!terrainEnabled && map.getTerrain()) {
      const onTerrain = () => {
        if (map.getTerrain()) return;
        map.off('terrain', onTerrain);
        apply();
      };
      map.on('terrain', onTerrain);
      return () => { map.off('terrain', onTerrain); };
    }
    apply();
  }, [mapReady, projection, terrainEnabled]);

  // Terrain loads only at regional zooms; globe overview stays inexpensive.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !terrainEnabled) return;
    const map = mapRef.current;
    installTerrainTileProtocol(maplibregl.addProtocol);
    const dispose = attachTerrain(map, status => onTerrainStatusChange?.(status));
    return () => {
      // The map constructor effect removes the entire map first on unmount.
      if (mapRef.current === map) dispose();
    };
  }, [mapReady, terrainEnabled, terrainRetry, onTerrainStatusChange]);

  // A user-requested close-up keeps the current location and avoids a fly-out arc.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !terrainFocus || !terrainEnabled || lastTerrainFocus.current === terrainFocus) return;
    lastTerrainFocus.current = terrainFocus;
    const map = mapRef.current;
    map.easeTo({ zoom: Math.max(10.5, map.getZoom()), pitch: 45, duration: 650 });
  }, [mapReady, terrainFocus, terrainEnabled]);

  // Fly-to
  useEffect(() => {
    if (!mapReady || !mapRef.current || !flyToLocation) return;
    const map = mapRef.current;
    map.flyTo({ center: [flyToLocation.lng, flyToLocation.lat], zoom: flyToLocation.zoom ?? 8, duration: flyToLocation.duration ?? 2000 });
    const alertId = flyToLocation.alertId;
    if (!alertId) return;
    const open = () => openAlertPinRef.current?.(alertId);
    map.once('moveend', open);
    return () => { map.off('moveend', open); };
  }, [mapReady, flyToLocation]);

  // 3D buildings are independent of the elevation renderer.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const enabled = activeLayers.terrain_3d;

    try {
      if (enabled) {
        // The basemap's already-loaded vector tiles include the building footprints
        // and heights. No second worldwide vector source is needed. Basemaps
        // name the source and schema differently (openmaptiles/building with
        // render_height, protomaps/buildings with height), so take both
        // names from the style's own building layer.
        const basemapBuildings = map.getStyle().layers.find(
          (l): l is maplibregl.FillLayerSpecification =>
            l.type === 'fill' && /^buildings?$/.test(l['source-layer'] ?? ''),
        );
        const height: maplibregl.ExpressionSpecification = ['coalesce', ['get', 'height'], ['get', 'render_height'], 5];
        const minHeight: maplibregl.ExpressionSpecification = ['coalesce', ['get', 'min_height'], ['get', 'render_min_height'], 0];

        // ── 3D BUILDING EXTRUSION LAYER ──
        if (basemapBuildings && !map.getLayer('osiris-3d-buildings')) {
          map.addLayer({
            id: 'osiris-3d-buildings',
            source: basemapBuildings.source,
            'source-layer': basemapBuildings['source-layer'],
            type: 'fill-extrusion',
            minzoom: 14.5,
            paint: {
              'fill-extrusion-color': [
                'interpolate', ['linear'], height,
                0, '#1a1a2e',
                20, '#16213e',
                50, '#0f3460',
                120, '#533483',
                300, '#e94560',
              ],
              'fill-extrusion-height': [
                'interpolate', ['linear'], ['zoom'],
                14.5, 0,
                15.5, height
              ],
              'fill-extrusion-base': [
                'interpolate', ['linear'], ['zoom'],
                14.5, 0,
                15.5, minHeight
              ],
              'fill-extrusion-opacity': [
                'interpolate', ['linear'], ['zoom'],
                14.5, 0,
                15, 0.7,
              ],
            },
          });
        }

        // Pitch the camera to reveal the 3D skyline
        if (map.getPitch() < 40) {
          map.easeTo({ pitch: 50, duration: 1200 });
        }

      } else {
        // ── DISABLE 3D ──
        if (map.getLayer('osiris-3d-buildings')) map.removeLayer('osiris-3d-buildings');
      }
    } catch (e) {
      console.warn('[OSIRIS] 3D terrain toggle error:', e);
    }
  }, [mapReady, activeLayers.terrain_3d]);

  // Satellite / Dark style switching
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    try {
      if (mapStyle !== 'dark') {
        // Add satellite raster tiles
        if (!map.getSource('satellite-tiles')) {
          map.addSource('satellite-tiles', {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 18,
          });
        }
        if (!map.getLayer('satellite-layer')) {
          map.addLayer({ id: 'satellite-layer', type: 'raster', source: 'satellite-tiles', paint: { 'raster-opacity': 0.85 } }, 'day-night-fill');
        } else {
          map.setLayoutProperty('satellite-layer', 'visibility', 'visible');
        }
      } else {
        if (map.getLayer('satellite-layer')) {
          map.setLayoutProperty('satellite-layer', 'visibility', 'none');
        }
      }
    } catch (e) {
      console.warn('Style switch failed:', e);
    }
  }, [mapReady, mapStyle]);

  // Live Clouds — NOAA's satellite mosaic, hung at cloud altitude over the
  // ground; see lib/live-clouds-layer. Under the night shade and every marker.
  // On the map they also sit under the place names, as on any weather map, so
  // a storm never hides a city's name; on SAT they go above the imagery, which
  // covers those names anyway. Nothing is fetched until the layer is first
  // switched on, and switching it off frees what it held on the GPU.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    if (!activeLayers.live_clouds) {
      if (map.getLayer(CLOUDS_LAYER)) map.removeLayer(CLOUDS_LAYER);
      if (map.getLayer(CLOUDS_CREDIT)) map.removeLayer(CLOUDS_CREDIT);
      cloudLayerRef.current = null;
      return;
    }
    if (!cloudLayerRef.current || !map.getLayer(CLOUDS_LAYER)) {
      cloudLayerRef.current = createCloudLayer(CLOUDS_LAYER);
      map.addLayer(cloudLayerRef.current, 'day-night-fill');
    }
    const clouds = cloudLayerRef.current;
    clouds.setFrame(frameTime());
    // MapLibre credits the sources its visible layers draw from. The clouds
    // come from no source of its own, so an empty one carries NOAA's credit.
    if (!map.getSource(CLOUDS_CREDIT)) map.addSource(CLOUDS_CREDIT, { type: 'geojson', data: EMPTY_FC, attribution: CLOUDS_ATTRIBUTION });
    if (!map.getLayer(CLOUDS_CREDIT)) map.addLayer({ id: CLOUDS_CREDIT, type: 'circle', source: CLOUDS_CREDIT });
    const satellite = map.getLayer('satellite-layer') && map.getLayoutProperty('satellite-layer', 'visibility') !== 'none';
    // Place names, not the first label: some basemaps draw water names below their roads and borders.
    const firstLabel = map.getStyle().layers.find(layer => layer.type === 'symbol' && /^places?$/.test(layer['source-layer'] ?? ''))?.id;
    map.moveLayer(CLOUDS_LAYER, satellite || !firstLabel ? 'day-night-fill' : firstLabel);
    // A new frame lands every hour; move to it once it is up.
    const refresh = setInterval(() => clouds.setFrame(frameTime()), 5 * 60_000);
    return () => clearInterval(refresh);
  }, [mapReady, activeLayers.live_clouds, mapStyle]);

  // Rain — RainViewer's radar mosaic, keyless, its last two hours as a loop.
  // RainBar (rendered below) adds the frames and holds their time slider.

  // Wind — NOAA GFS surface wind as moving trails, through time. WindBar draws
  // it and holds the time slider; this only credits the source while it's on.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    if (!activeLayers.wind) {
      if (map.getLayer('wind-credit')) map.removeLayer('wind-credit');
      if (map.getSource('wind-credit')) map.removeSource('wind-credit');
      return;
    }
    if (!map.getSource('wind-credit')) map.addSource('wind-credit', { type: 'geojson', data: EMPTY_FC, attribution: WIND_ATTRIBUTION });
    if (!map.getLayer('wind-credit')) map.addLayer({ id: 'wind-credit', type: 'circle', source: 'wind-credit' });
  }, [mapReady, activeLayers.wind, mapStyle]);

  // OSIRIS OI — a prediction drawn as it happens: actors, the events of the
  // simulated worlds and arcs through the sky (see lib/oi/globe). The page feeds it
  // run state directly, so the map does not re-render on every event; the
  // layer re-adds itself after a style change.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const globe = attachOi(mapRef.current, {
      onSelect: key => onOiSelectRef.current?.(key),
      onHover: hover => onOiHoverRef.current?.(hover),
      onFollowChange: following => onOiFollowRef.current?.(following),
    });
    globe.setColors({ support: paletteRef.current.oiSupport, oppose: paletteRef.current.oiOppose, neutral: paletteRef.current.oiNeutral });
    oiGlobeRef.current = globe;
    onOiGlobeRef.current?.(globe);
    return () => {
      oiGlobeRef.current = null;
      onOiGlobeRef.current?.(null);
      globe.destroy();
    };
  }, [mapReady]);

  // OI Assist's marks: attached once the map is up, fed whatever the assistant marks.
  const highlighterRef = useRef<Highlighter | null>(null);
  const oiHighlightRef = useRef(oiHighlight);
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const h = attachHighlights(mapRef.current);
    h.set(oiHighlightRef.current);
    highlighterRef.current = h;
    return () => { highlighterRef.current = null; h.destroy(); };
  }, [mapReady]);
  useEffect(() => {
    oiHighlightRef.current = oiHighlight;
    highlighterRef.current?.set(oiHighlight);
  }, [oiHighlight]);

  // ── DRAWN POLYGONS ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const currentPolygons = drawnPolygons || [];
    const currentIds = currentPolygons.map(p => p.id);
    
    prevDrawnPolygonsRef.current.forEach(id => {
      if (!currentIds.includes(id)) {
        if (map.getLayer(`drawn-polygon-label-${id}`)) map.removeLayer(`drawn-polygon-label-${id}`);
        if (map.getLayer(`drawn-polygon-line-${id}`)) map.removeLayer(`drawn-polygon-line-${id}`);
        if (map.getLayer(`drawn-polygon-fill-${id}`)) map.removeLayer(`drawn-polygon-fill-${id}`);
        if (map.getSource(`drawn-polygon-${id}-label`)) map.removeSource(`drawn-polygon-${id}-label`);
        if (map.getSource(`drawn-polygon-${id}`)) map.removeSource(`drawn-polygon-${id}`);
      }
    });
    prevDrawnPolygonsRef.current = currentIds;

    currentPolygons.forEach(poly => {
      const sourceId = `drawn-polygon-${poly.id}`;
      const fillLayerId = `drawn-polygon-fill-${poly.id}`;
      const lineLayerId = `drawn-polygon-line-${poly.id}`;
      const labelLayerId = `drawn-polygon-label-${poly.id}`;

      // Build a centroid point feature for the label. A Polygon nests its ring
      // one level deeper than a LineString, so the label of a path would sit at
      // 0,0 if both were read the same way.
      const geom: any = poly.geojson.geometry;
      const ring: number[][] = geom?.type === 'LineString' ? (geom.coordinates || []) : (geom?.coordinates?.[0] || []);
      const centroid = ring.length > 0 ? [
        ring.reduce((s: number, c: number[]) => s + c[0], 0) / ring.length,
        ring.reduce((s: number, c: number[]) => s + c[1], 0) / ring.length,
      ] : [0, 0];
      const labelFC = { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, properties: { name: poly.name }, geometry: { type: 'Point' as const, coordinates: centroid } }] };

      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, { type: 'geojson', data: poly.geojson });
      } else {
        (map.getSource(sourceId) as maplibregl.GeoJSONSource).setData(poly.geojson);
      }
      if (!map.getSource(`${sourceId}-label`)) {
        map.addSource(`${sourceId}-label`, { type: 'geojson', data: labelFC as any });
      } else {
        (map.getSource(`${sourceId}-label`) as maplibregl.GeoJSONSource).setData(labelFC as any);
      }

      if (!map.getLayer(fillLayerId)) {
        map.addLayer({ id: fillLayerId, type: 'fill', source: sourceId, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': poly.color, 'fill-opacity': 0.12 } });
      }
      if (!map.getLayer(lineLayerId)) {
        map.addLayer({ id: lineLayerId, type: 'line', source: sourceId, paint: { 'line-color': poly.color, 'line-width': 2.5, 'line-dasharray': [6, 3] } });
      }
      if (!map.getLayer(labelLayerId)) {
        map.addLayer({ id: labelLayerId, type: 'symbol', source: `${sourceId}-label`, layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': poly.color, 'text-halo-color': '#000000', 'text-halo-width': 2 } });
      }
    });
  }, [mapReady, drawnPolygons]);

  // ── DIRECTIONS ROUTE ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const SRC = 'directions-route';
    const SRC_ALT = 'directions-alternates';
    const SRC_ACTIVE = 'directions-active-step';
    const SRC_ENDS = 'directions-endpoints';
    const IDS = [
      'directions-alt-line', 'directions-line-casing', 'directions-line',
      'directions-active-line', 'directions-endpoint-halo', 'directions-endpoint',
    ];

    const teardown = () => {
      IDS.forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
      [SRC, SRC_ALT, SRC_ACTIVE, SRC_ENDS].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
    };

    if (!route?.geometry?.coordinates?.length) { teardown(); return; }

    const fc = (features: GeoJSON.Feature[]) => ({ type: 'FeatureCollection' as const, features });
    const line = (coords: [number, number][]): GeoJSON.Feature => ({
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: coords },
    });
    const setData = (id: string, data: unknown) => {
      if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: data as never });
      else (map.getSource(id) as maplibregl.GeoJSONSource).setData(data as never);
    };

    setData(SRC, fc([line(route.geometry.coordinates)]));
    setData(SRC_ALT, fc((route.alternates || []).map(a => line(a.coordinates))));
    setData(SRC_ACTIVE, fc(route.activeSegment?.length ? [line(route.activeSegment)] : []));
    setData(SRC_ENDS, fc([
      { type: 'Feature', properties: { kind: 'origin' }, geometry: { type: 'Point', coordinates: [route.from.lng, route.from.lat] } },
      { type: 'Feature', properties: { kind: 'destination' }, geometry: { type: 'Point', coordinates: [route.to.lng, route.to.lat] } },
    ]));

    // Alternatives sit underneath, muted, so the chosen line stays unambiguous.
    if (!map.getLayer('directions-alt-line')) {
      map.addLayer({
        id: 'directions-alt-line', type: 'line', source: SRC_ALT,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#5C6470',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2.5, 14, 5],
          'line-opacity': 0.55,
        },
      });
    }
    if (!map.getLayer('directions-line-casing')) {
      map.addLayer({
        id: 'directions-line-casing', type: 'line', source: SRC,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#001014', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5, 14, 11], 'line-opacity': 0.9 },
      });
    }
    if (!map.getLayer('directions-line')) {
      map.addLayer({
        id: 'directions-line', type: 'line', source: SRC,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#00E5FF',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2.5, 14, 6],
          'line-opacity': 0.95,
        },
      });
    }
    if (!map.getLayer('directions-active-line')) {
      map.addLayer({
        id: 'directions-active-line', type: 'line', source: SRC_ACTIVE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#D4AF37',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 4, 14, 9],
          'line-opacity': 0.95,
        },
      });
    }
    if (!map.getLayer('directions-endpoint-halo')) {
      map.addLayer({
        id: 'directions-endpoint-halo', type: 'circle', source: SRC_ENDS,
        paint: {
          'circle-radius': 9,
          'circle-color': ['match', ['get', 'kind'], 'origin', '#00FF88', '#FF3B30'],
          'circle-opacity': 0.18,
        },
      });
    }
    if (!map.getLayer('directions-endpoint')) {
      map.addLayer({
        id: 'directions-endpoint', type: 'circle', source: SRC_ENDS,
        paint: {
          'circle-radius': 5,
          'circle-color': ['match', ['get', 'kind'], 'origin', '#00FF88', '#FF3B30'],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#001014',
        },
      });
    }
  }, [mapReady, route]);

  // ── ROUTE FRAMING ──
  // Kept apart from drawing so picking a step or an alternative redraws without
  // yanking the camera back out to the whole route.
  const routeFrameKey = route
    ? `${route.from.lat},${route.from.lng},${route.to.lat},${route.to.lng},${route.geometry.coordinates.length}`
    : null;
  useEffect(() => {
    if (!mapReady || !mapRef.current || !route?.geometry?.coordinates?.length) return;
    const coords = route.geometry.coordinates;
    let [west, south, east, north] = [coords[0][0], coords[0][1], coords[0][0], coords[0][1]];
    for (const [lng, lat] of coords) {
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
    mapRef.current.fitBounds([[west, south], [east, north]], { padding: 90, duration: 900, maxZoom: 15 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, routeFrameKey]);

  // ── LIVE USER LOCATION ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const SRC = 'user-location';
    const SRC_ACC = 'user-location-accuracy';
    const IDS = ['user-accuracy-fill', 'user-accuracy-line', 'user-dot-pulse', 'user-dot', 'user-dot-core'];

    if (!userLocation) {
      IDS.forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
      [SRC, SRC_ACC].forEach(id => { if (map.getSource(id)) map.removeSource(id); });
      return;
    }

    const { lat, lng, accuracy } = userLocation;

    // Accuracy is a real-world radius, so it must be a polygon in degrees
    // rather than a fixed pixel circle — it has to shrink as you zoom out.
    const ring: [number, number][] = [];
    const r = Math.min(Math.max(accuracy ?? 0, 0), 5000);
    if (r > 0) {
      const dLat = r / 111320;
      const dLng = r / (111320 * Math.cos((lat * Math.PI) / 180) || 1);
      for (let i = 0; i <= 64; i++) {
        const t = (i / 64) * 2 * Math.PI;
        ring.push([lng + dLng * Math.cos(t), lat + dLat * Math.sin(t)]);
      }
    }

    const point = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lng, lat] } }],
    };
    const accFc = {
      type: 'FeatureCollection',
      features: ring.length
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }]
        : [],
    };

    if (!map.getSource(SRC)) map.addSource(SRC, { type: 'geojson', data: point as never });
    else (map.getSource(SRC) as maplibregl.GeoJSONSource).setData(point as never);
    if (!map.getSource(SRC_ACC)) map.addSource(SRC_ACC, { type: 'geojson', data: accFc as never });
    else (map.getSource(SRC_ACC) as maplibregl.GeoJSONSource).setData(accFc as never);

    if (!map.getLayer('user-accuracy-fill')) {
      map.addLayer({ id: 'user-accuracy-fill', type: 'fill', source: SRC_ACC, paint: { 'fill-color': '#4285F4', 'fill-opacity': 0.12 } });
    }
    if (!map.getLayer('user-accuracy-line')) {
      map.addLayer({ id: 'user-accuracy-line', type: 'line', source: SRC_ACC, paint: { 'line-color': '#4285F4', 'line-width': 1, 'line-opacity': 0.35 } });
    }
    if (!map.getLayer('user-dot-pulse')) {
      map.addLayer({ id: 'user-dot-pulse', type: 'circle', source: SRC, paint: { 'circle-radius': 8, 'circle-color': '#4285F4', 'circle-opacity': 0.35 } });
    }
    if (!map.getLayer('user-dot')) {
      map.addLayer({ id: 'user-dot', type: 'circle', source: SRC, paint: { 'circle-radius': 7, 'circle-color': '#FFFFFF' } });
    }
    if (!map.getLayer('user-dot-core')) {
      map.addLayer({ id: 'user-dot-core', type: 'circle', source: SRC, paint: { 'circle-radius': 5, 'circle-color': '#4285F4' } });
    }
  }, [mapReady, userLocation]);

  // Pulse the halo. rAF-driven, so it stops when the tab is backgrounded.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !userLocation) return;
    const map = mapRef.current;
    let raf = 0;
    const started = performance.now();
    const tick = (now: number) => {
      if (map.getLayer('user-dot-pulse')) {
        const t = ((now - started) % 2000) / 2000;
        map.setPaintProperty('user-dot-pulse', 'circle-radius', 8 + t * 22);
        map.setPaintProperty('user-dot-pulse', 'circle-opacity', 0.35 * (1 - t));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mapReady, userLocation]);

  // ── FOLLOW MODE ──
  useEffect(() => {
    if (!mapReady || !mapRef.current || !followUser) return;
    const map = mapRef.current;
    // originalEvent is only set when a real input device drove the change, so
    // the easeTo below cannot trip this and cancel its own follow.
    const onGesture = (e: any) => { if (e?.originalEvent) onFollowInterrupt?.(); };
    map.on('dragstart', onGesture);
    map.on('zoomstart', onGesture);
    map.on('rotatestart', onGesture);
    map.on('pitchstart', onGesture);
    return () => {
      map.off('dragstart', onGesture);
      map.off('zoomstart', onGesture);
      map.off('rotatestart', onGesture);
      map.off('pitchstart', onGesture);
    };
  }, [mapReady, followUser, onFollowInterrupt]);

  // Recentering runs on every position fix, so without the handover above the
  // map fights the operator: zoom out to look ahead and the next GPS tick drags
  // the camera back to 16.5. Follow itself is unchanged and resumes on recenter.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !followUser || !userLocation) return;
    // While navigating, sit close in and rotate the map so travel direction is
    // "up" — reading a turn off a north-locked map at speed does not work.
    mapRef.current.easeTo({
      center: [userLocation.lng, userLocation.lat],
      ...(navigating
        ? {
            zoom: Math.max(mapRef.current.getZoom(), 16.5),
            pitch: 50,
            ...(typeof userLocation.heading === 'number' && !Number.isNaN(userLocation.heading)
              ? { bearing: userLocation.heading }
              : {}),
          }
        : {}),
      duration: 700,
    });
  }, [mapReady, followUser, userLocation, navigating]);

  // Restore the selected view only when guidance ends, not on first map load.
  useEffect(() => {
    const ended = wasNavigating.current && !navigating;
    wasNavigating.current = navigating;
    if (!mapReady || !mapRef.current || !ended) return;
    const map = mapRef.current;
    const pitch = projection === 'mercator' ? 0 : activeLayers.terrain_3d ? 50 : terrainEnabled && map.getZoom() >= 10 ? 45 : 20;
    map.easeTo({ pitch, bearing: 0, duration: 600 });
  }, [mapReady, navigating, projection, terrainEnabled, activeLayers.terrain_3d]);

  // ── AIRPORTS FOR WATCHED AIRCRAFT ──
  // The endpoints that survived corroboration against the aircraft's reported
  // track — where the leg began and where it is booked to end.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const SRC = 'watched-airports';
    const IDS = ['watched-airport-glow', 'watched-airport-dot', 'watched-airport-label'];

    // The same airport can serve several watched aircraft — draw it once.
    const seen = new Set<string>();
    const features = Object.values(aircraftAirports).flat()
      .filter((a) => {
        if (!a || seen.has(a.icao)) return false;
        seen.add(a.icao);
        return true;
      })
      .map((a) => ({
        type: 'Feature' as const,
        properties: { label: a.iata || a.icao, city: a.city || '' },
        geometry: { type: 'Point' as const, coordinates: [a.lng, a.lat] },
      }));

    if (features.length === 0) {
      IDS.forEach((id) => { if (map.getLayer(id)) map.removeLayer(id); });
      if (map.getSource(SRC)) map.removeSource(SRC);
      return;
    }

    const fc = { type: 'FeatureCollection' as const, features };
    if (!map.getSource(SRC)) map.addSource(SRC, { type: 'geojson', data: fc as never });
    else (map.getSource(SRC) as maplibregl.GeoJSONSource).setData(fc as never);

    if (!map.getLayer('watched-airport-glow')) {
      map.addLayer({
        id: 'watched-airport-glow', type: 'circle', source: SRC,
        paint: { 'circle-radius': 13, 'circle-color': '#FFB300', 'circle-opacity': 0.16, 'circle-blur': 0.8 },
      });
    }
    if (!map.getLayer('watched-airport-dot')) {
      map.addLayer({
        id: 'watched-airport-dot', type: 'circle', source: SRC,
        paint: {
          'circle-radius': 5,
          'circle-color': '#FFFFFF',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFB300',
        },
      });
    }
    if (!map.getLayer('watched-airport-label')) {
      map.addLayer({
        id: 'watched-airport-label', type: 'symbol', source: SRC,
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 11,
          'text-font': ['Noto Sans Bold'],
          'text-offset': [0, 1.6],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFB300', 'text-halo-color': '#0C0E1A', 'text-halo-width': 1.5 },
      });
    }
  }, [mapReady, aircraftAirports]);

  // ── ARCGIS LAYERS ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const currentLayers = arcgisLayers || [];
    const currentIds = currentLayers.map(l => l.id);

    prevArcgisLayersRef.current.forEach(id => {
      if (!currentIds.includes(id)) {
        const sourceId = `arcgis-${id}`;
        if (map.getLayer(`${sourceId}-fill`)) map.removeLayer(`${sourceId}-fill`);
        if (map.getLayer(`${sourceId}-line`)) map.removeLayer(`${sourceId}-line`);
        if (map.getLayer(`${sourceId}-circle`)) map.removeLayer(`${sourceId}-circle`);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      }
    });
    prevArcgisLayersRef.current = currentIds;

    currentLayers.forEach(layer => {
      const sourceId = `arcgis-${layer.id}`;
      const c = layer.color || '#D4AF37';
      const o = layer.opacity ?? 0.8;
      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, { type: 'geojson', data: layer.geojson });
        // A fill layer with no geometry filter is applied to LineStrings too,
        // and maplibre fills an open path by closing it — which is what draws
        // the triangular wedges across a pipeline or railway dataset. Fill is
        // only ever meaningful for polygons.
        map.addLayer({ id: `${sourceId}-fill`, type: 'fill', source: sourceId, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': c, 'fill-opacity': o * 0.15, 'fill-outline-color': c } });
        map.addLayer({ id: `${sourceId}-line`, type: 'line', source: sourceId, filter: ['match', ['geometry-type'], ['LineString', 'Polygon'], true, false], paint: { 'line-color': c, 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 1.4, 14, 2, 18, 3], 'line-opacity': o } });
        // A fixed radius does not survive a dense dataset: ~1.2k points at
        // city zoom merge into one blob. Scaling with zoom keeps them as
        // discrete stations when you are far out, and readable up close.
        map.addLayer({ id: `${sourceId}-circle`, type: 'circle', source: sourceId, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': c, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 1.5, 8, 2.5, 11, 4, 14, 6, 18, 9], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 14, 1.2], 'circle-stroke-color': '#000', 'circle-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.55, 12, 0.85] } });
      } else {
        (map.getSource(sourceId) as maplibregl.GeoJSONSource).setData(layer.geojson);
        // Update paint properties for color/opacity changes
        if (map.getLayer(`${sourceId}-fill`)) {
          map.setPaintProperty(`${sourceId}-fill`, 'fill-color', c);
          map.setPaintProperty(`${sourceId}-fill`, 'fill-opacity', o * 0.15);
          map.setPaintProperty(`${sourceId}-fill`, 'fill-outline-color', c);
        }
        if (map.getLayer(`${sourceId}-line`)) {
          map.setPaintProperty(`${sourceId}-line`, 'line-color', c);
          map.setPaintProperty(`${sourceId}-line`, 'line-opacity', o);
        }
        if (map.getLayer(`${sourceId}-circle`)) {
          map.setPaintProperty(`${sourceId}-circle`, 'circle-color', c);
          map.setPaintProperty(`${sourceId}-circle`, 'circle-opacity', o);
        }
      }
    });
  }, [mapReady, arcgisLayers]);

  // ── LIDAR TERRAIN (ArcGIS panel) ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    if (lidar?.relief) installReliefProtocol(maplibregl.addProtocol);
    try {
      syncLidarLayers(map, lidar, prevLidarRef.current);
      prevLidarRef.current = lidar ?? null;
    } catch (e) {
      console.warn('[OSIRIS] lidar overlay failed:', e);
    }
  }, [mapReady, lidar]);

  const drawCbRef = useRef({ onDrawComplete, onDrawProgress, onDrawCancel });
  /** Set by the drawing effect so on-screen buttons can dispatch into it. */
  const drawApplyRef = useRef<((a: DrawAction) => void) | null>(null);
  drawCbRef.current = { onDrawComplete, onDrawProgress, onDrawCancel };

  // ── DRAWING MODE ──
  // A four-mode state machine over one set of map handlers.
  //
  // Every mode collects points; what differs is how many are needed and what
  // geometry they produce. Rectangle and circle are two-click shapes, so the
  // cursor stands in for their second point until it is committed — which is
  // what makes the preview and the final shape come from the same code path
  // instead of two that can disagree.
  //
  // Escape cancels, Backspace removes the last vertex, Enter or a double click
  // finishes. Drawing without an undo is the difference between a tool and a
  // demo: a misplaced vertex twenty clicks in should not cost the whole shape.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const SRC = 'draw-temp-source';
    const IDS = ['draw-fill-temp', 'draw-line-temp', 'draw-points-temp'];

    const teardown = () => {
      IDS.forEach(id => { if (map.getLayer(id)) map.removeLayer(id); });
      if (map.getSource(SRC)) map.removeSource(SRC);
      drawingCoordsRef.current = [];
      map.getCanvas().style.cursor = '';
      map.doubleClickZoom.enable();
    };

    if (!drawMode) {
      teardown();
      drawCbRef.current.onDrawProgress?.(null);
      return;
    }

    map.doubleClickZoom.disable();
    map.getCanvas().style.cursor = 'crosshair';
    drawingCoordsRef.current = [];

    if (!map.getSource(SRC)) {
      map.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'draw-fill-temp', type: 'fill', source: SRC,
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#00E5FF', 'fill-opacity': 0.12 },
      });
      map.addLayer({
        id: 'draw-line-temp', type: 'line', source: SRC,
        filter: ['match', ['geometry-type'], ['LineString', 'Polygon'], true, false],
        paint: { 'line-color': '#00E5FF', 'line-width': 2, 'line-dasharray': [3, 2] },
      });
      map.addLayer({
        id: 'draw-points-temp', type: 'circle', source: SRC,
        filter: ['==', ['geometry-type'], 'MultiPoint'],
        paint: { 'circle-color': '#00E5FF', 'circle-radius': 4, 'circle-stroke-width': 1.5, 'circle-stroke-color': '#04040A' },
      });
    }

    // Declared before paint(), which closes over it. Leaving it below would
    // work only while no call happens in between — a temporal-dead-zone crash
    // waiting for someone to add one.
    let state: DrawState = initialDrawState(drawMode);

    /** Redraw the preview from committed points plus an optional cursor point. */
    const paint = (cursor?: [number, number]) => {
      const committed = state.points;
      const pts = cursor ? [...committed, cursor] : committed;
      const src = map.getSource(SRC) as maplibregl.GeoJSONSource;
      if (!src) return;

      drawCbRef.current.onDrawProgress?.(pts.length ? measure(drawMode, pts) : null);

      if (pts.length === 0) {
        src.setData({ type: 'FeatureCollection', features: [] });
        return;
      }

      const features: any[] = [
        { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: committed } },
      ];

      const geom = buildGeometry(drawMode, pts);
      if (drawMode === 'line') {
        if (pts.length > 1) {
          features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: geom } });
        }
      } else if (geom.length >= 3) {
        // Show the enclosed area as it will be, not just its outline.
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [closeRing(geom)] } });
      } else if (geom.length === 2) {
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: geom } });
      }

      src.setData({ type: 'FeatureCollection', features });
    };

    // The interaction lives in drawReducer, which is unit tested. This is the
    // adapter: map events in, reducer out, preview repainted.
    const apply = (action: DrawAction) => {
      const t = drawReducer(state, action);
      state = t.state;
      drawingCoordsRef.current = state.points;
      if (t.result) drawCbRef.current.onDrawComplete?.(t.result);
      if (t.cancelled) drawCbRef.current.onDrawCancel?.();
      paint();
    };

    let dblGuard = false;

    const onClick = (e: any) => {
      if (dblGuard) return;
      apply({ type: 'click', at: [e.lngLat.lng, e.lngLat.lat] });
    };

    const onMove = (e: any) => {
      if (state.points.length === 0) return;
      paint([e.lngLat.lng, e.lngLat.lat]);
    };

    const onDblClick = (e: any) => {
      e.preventDefault();
      dblGuard = true;
      setTimeout(() => { dblGuard = false; }, 300);
      apply({ type: 'dblclick' });
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); apply({ type: 'cancel' }); }
      else if (ev.key === 'Backspace' || ev.key === 'Delete') { ev.preventDefault(); apply({ type: 'undo' }); }
      else if (ev.key === 'Enter') { ev.preventDefault(); apply({ type: 'finish' }); }
    };
    drawApplyRef.current = apply;

    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('dblclick', onDblClick);
    window.addEventListener('keydown', onKey);

    return () => {
      map.off('click', onClick);
      map.off('mousemove', onMove);
      map.off('dblclick', onDblClick);
      window.removeEventListener('keydown', onKey);
      drawApplyRef.current = null;
      teardown();
    };
  }, [mapReady, drawMode]);

  // Buttons dispatch into the same reducer the map events use, so a shape
  // finished by clicking "Finish" is identical to one finished by Enter.
  const lastCmdSeq = useRef(-1);
  useEffect(() => {
    if (!drawCommand || drawCommand.seq === lastCmdSeq.current) return;
    lastCmdSeq.current = drawCommand.seq;
    drawApplyRef.current?.({ type: drawCommand.action } as DrawAction);
  }, [drawCommand]);

  // ── LIVE TRANSIT ── see lib/transit-layer: it draws, polls and animates on its own.
  const onTransitStatusRef = useRef(onTransitStatus);
  useEffect(() => { onTransitStatusRef.current = onTransitStatus; }, [onTransitStatus]);
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !activeLayers.transit) return;
    const detach = attachTransit(map, {
      // Through the map's one popup, so opening a vehicle closes any other card.
      openPopup: (lngLat, html, anchor) => {
        popupRef.current?.remove();
        popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: '420px', offset: 14, ...(anchor ? { anchor } : {}) }).setLngLat(lngLat).setHTML(html).addTo(map);
        return popupRef.current;
      },
      onStatus: status => onTransitStatusRef.current?.(status),
      clickableLayers: CLICKABLE_LAYERS,
    });
    return () => {
      detach();
      onTransitStatusRef.current?.(null);
    };
  }, [mapReady, activeLayers.transit]);

  // ── SIMULATED TRAFFIC ── see lib/traffic-layer: cars driven along the real
  // road geometry already inside the basemap's vector tiles.
  const onTrafficStatusRef = useRef(onTrafficStatus);
  useEffect(() => { onTrafficStatusRef.current = onTrafficStatus; }, [onTrafficStatus]);
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !activeLayers.traffic) return;
    const detach = attachTraffic(map, {
      onStatus: status => onTrafficStatusRef.current?.(status),
    });
    return () => {
      detach();
      onTrafficStatusRef.current?.(null);
    };
  }, [mapReady, activeLayers.traffic]);

  // ── MAP CENTER REPORTING ──
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const reportCenter = () => {
      const c = map.getCenter();
      const b = map.getBounds();
      onMapCenter?.({
        lat: c.lat,
        lng: c.lng,
        bounds: b ? { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() } : undefined,
      });
    };

    // Fire immediately so panels get initial coordinates
    reportCenter();

    map.on('moveend', reportCenter);
    return () => { map.off('moveend', reportCenter); };
  }, [mapReady, onMapCenter]);

  // Escape clears the selection, the way it cancels a draw — an overlay that
  // can only be dismissed by hitting a 14px target is one that stays open.
  useEffect(() => {
    if (!selectedSat) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') clearSat(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedSat, clearSat]);

  useEffect(() => {
    if (!selectedAircraft) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') clearAircraft(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedAircraft, clearAircraft]);

  // Zooming past the ceiling takes the satellites off the map, so a readout
  // left over from before the zoom would be describing something no longer
  // there — and its ring and orbit are already gone.
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !selectedSat) return;
    const onZoom = () => { if (map.getZoom() > SAT_MAX_ZOOM) clearSat(); };
    onZoom();
    map.on('zoomend', onZoom);
    return () => { map.off('zoomend', onZoom); };
  }, [mapReady, selectedSat, clearSat]);

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 w-full h-full" />
      {mapReady && mapRef.current && (
        <CctvPreviews
          mapRef={mapRef}
          active={!!activeLayers.cctv && !!activeLayers.cctv_previews}
          onOpen={(cam: PreviewCamera) => onEntityClick?.({ type: 'cctv', ...cam })}
        />
      )}
      {mapReady && (
        <LiveNewsPreviews
          mapRef={mapRef}
          active={!!activeLayers.live_news}
          feeds={data.live_feeds}
          onOpen={(feed: PreviewFeed) => onEntityClick?.({
            type: 'live_news',
            name: feed.name,
            city: feed.city,
            country: feed.country,
            url: feed.url,
            category: feed.category,
            embed_allowed: true,
          })}
        />
      )}
      {/* Keyed by satellite, so a new selection starts with no live figures
          from the last one. */}
      {selectedAircraft && (
        <AircraftCard key={selectedAircraft.icao24} ac={selectedAircraft} onClose={clearAircraft} onMap={onAircraftMap} />
      )}
      {selectedSat && (
        <SatelliteCard
          key={selectedSat.noradId ?? selectedSat.name}
          sat={selectedSat}
          onClose={clearSat}
          onLive={onSatLive}
        />
      )}
      {mapReady && <MapControls mapRef={mapRef} onInteract={onFollowInterrupt} />}
      {radioNow && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/80 border border-[#9575CD]/40 backdrop-blur-sm pointer-events-auto">
          <span className="w-1.5 h-1.5 rounded-full bg-[#FF3355] animate-pulse" />
          <span className="text-[11px] font-mono tracking-wide text-[#D1C4E9] max-w-56 truncate">{radioNow.name}{radioNow.country ? ` · ${radioNow.country}` : ''}</span>
          <button onClick={stopRadio} className="text-[10px] font-mono text-white/60 hover:text-white ml-1" aria-label="Stop radio">■ STOP</button>
        </div>
      )}
      {mapReady && (activeLayers.wind || activeLayers.rain) && (
        <div className={DOCK}>
          {activeLayers.wind && <WindBar mapRef={mapRef} controls={!!activeLayers.wind_controls} particles={!!activeLayers.wind_particles} onOff={() => onLayerOff?.('wind')} />}
          {activeLayers.rain && <RainBar mapRef={mapRef} mapStyle={mapStyle} controls={!!activeLayers.rain_controls} onOff={() => onLayerOff?.('rain')} />}
        </div>
      )}
    </>
  );
}

export default memo(OsirisMap);

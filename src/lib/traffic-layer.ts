/**
 * OSIRIS — simulated road traffic.
 *
 * Attached while the Traffic layer is on. God's Eye does this with its own
 * ECEF globe; here the same idea runs on the flat map: the road network is
 * read straight out of the protomaps vector tiles the basemap already loads
 * (`querySourceFeatures` on the `roads` source-layer), cars are scattered
 * along those polylines and driven along them, junction-to-junction. It is a
 * simulation, not a live feed — there is no probe data behind it — so the
 * layer is honest about that in its status line.
 *
 * The cars move every frame, so they are drawn on the GPU through the same
 * instanced layer the transit vehicles use; feeding them through a GeoJSON
 * source would re-tile and re-layout on every update.
 */
import type { Map as MlMap } from 'maplibre-gl';
import { createTransitVehicleLayer, packVehicle, rgb, TRANSIT_STRIDE } from './transit-gl-layer';

const GL_LAYER = 'traffic-vehicles';
const SRC_ROADS = 'traffic-roads';
const LINE_LAYER = 'traffic-flow-lines';
/** Roads only carry cars from this zoom — lower zooms have no street-level geometry anyway. */
const MIN_ZOOM = 10.5;
/** Wait for the view to settle before resampling the road network. */
const SETTLE_MS = 350;
/** How often congestion drifts and the road colours refresh. */
const FLOW_MS = 8000;
/** One car per this many metres of road, roughly. */
const CAR_DENSITY_M = 900;
const MAX_CARS = 500;
/** Endpoint snap for junction lookup, degrees (~20 m). */
const SNAP = 1 / 5000;

export type TrafficState = 'idle' | 'loading' | 'ready' | 'zoom';
export interface TrafficStatus { state: TrafficState; text: string }
export interface TrafficLayerOptions { onStatus?: (status: TrafficStatus | null) => void }

/** A road polyline with arc-length tables, so a car's position is O(1) per frame. */
interface Seg {
  pts: Float64Array;      // [lng, lat, lng, lat, ...]
  cum: Float64Array;      // cumulative metres at each vertex
  len: number;            // total metres
  kind: string;
  startKey: string;
  endKey: string;
  /** Simulated congestion: 1 = free flow, ~0.25 = gridlock. Drifts slowly. */
  cong: number;
  /** 0 free · 1 slow · 2 jammed — the property the line layer colours on. */
  bucket: 0 | 1 | 2;
}

interface Car {
  seg: number;
  /** +1 driving start→end, −1 driving end→start. */
  dir: 1 | -1;
  /** metres along the segment in the start→end direction. */
  s: number;
  /** metres per second. */
  speed: number;
  color: [number, number, number];
}

const DRIVEABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'major_road', 'minor_road', 'service', 'street', 'other', 'ferry']);
const KIND_SPEED: Record<string, [number, number]> = {
  motorway: [25, 33], trunk: [20, 28], primary: [16, 24], secondary: [12, 19], tertiary: [10, 16],
  major_road: [16, 26], minor_road: [8, 15], street: [8, 14], service: [5, 10], other: [8, 15], ferry: [8, 12],
};
/** On-screen pacing vs real m/s — Google Maps-style dots crawl; raw speeds look frantic. */
const SPEED_SCALE = 0.45;
const CAR_COLORS = [rgb('#E8EDF2'), rgb('#E8EDF2'), rgb('#E8EDF2'), rgb('#FFD27A')];

/** Initial congestion by road class — arterials jam more than side streets. */
const KIND_CONG: Record<string, [number, number]> = {
  motorway: [0.45, 1], trunk: [0.4, 1], primary: [0.35, 1], secondary: [0.4, 1], tertiary: [0.5, 1],
  major_road: [0.35, 1], minor_road: [0.6, 1], street: [0.65, 1], service: [0.75, 1], other: [0.6, 1], ferry: [0.5, 1],
};
/**
 * Bucket with hysteresis: a segment must pass the boundary by ~0.04 before
 * changing colour, so colours don't flicker when congestion hovers near a
 * threshold. Boundaries: free ≥ 0.72, slow ≥ 0.45.
 */
const bucketOf = (cong: number, prev: 0 | 1 | 2): 0 | 1 | 2 => {
  if (prev === 0) return cong < 0.68 ? (cong < 0.45 ? 2 : 1) : 0;
  if (prev === 2) return cong > 0.49 ? (cong > 0.72 ? 0 : 1) : 2;
  return cong >= 0.72 ? 0 : cong >= 0.45 ? 1 : 2;
};

const cellKey = (lng: number, lat: number) => `${Math.round(lng / SNAP)}:${Math.round(lat / SNAP)}`;
const distM = (lng1: number, lat1: number, lng2: number, lat2: number) => {
  const dx = (lng2 - lng1) * Math.cos((lat1 + lat2) * Math.PI / 360) * 111320;
  const dy = (lat2 - lat1) * 110540;
  return Math.hypot(dx, dy);
};

export function attachTraffic(map: MlMap, opts: TrafficLayerOptions): () => void {
  let disposed = false;
  // Smaller than a bus, and arrows only very close in — cars read as moving dots.
  const vehicleLayer = createTransitVehicleLayer(GL_LAYER, { sizeMul: 0.45, arrowZoom: 15 });
  let buffer = new Float32Array(MAX_CARS * TRANSIT_STRIDE);
  let segs: Seg[] = [];
  let junctions = new Map<string, number[]>();
  let cars: Car[] = [];
  let settle: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let lastFrameAt = 0;
  let lastStatus = '';
  let added = false;
  let roadsAdded = false;
  let tickCount = 0;
  let lastFlowAt = 0;

  const flowSource = () => map.getSource(SRC_ROADS) as import('maplibre-gl').GeoJSONSource | undefined;

  /** Rebuild the road GeoJSON with the current congestion buckets. */
  const setFlowData = () => {
    const src = flowSource();
    if (!src) return;
    src.setData({
      type: 'FeatureCollection',
      features: segs.map(s => {
        const coords: number[][] = [];
        for (let i = 0; i < s.pts.length; i += 2) coords.push([s.pts[i], s.pts[i + 1]]);
        return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { cong: s.bucket } };
      }),
    } as never);
  };

  const hidden = () => typeof document !== 'undefined' && document.hidden;
  const report = (state: TrafficState, text: string) => {
    if (disposed || `${state}|${text}` === lastStatus) return;
    lastStatus = `${state}|${text}`;
    opts.onStatus?.({ state, text });
  };

  /** All LineString parts of the loaded road features inside the view, deduplicated by tile id. */
  const collectRoads = (): Seg[] => {
    const feats = map.querySourceFeatures('protomaps', { sourceLayer: 'roads' });
    const b = map.getBounds();
    const seen = new Set<string>();
    const out: Seg[] = [];
    for (const f of feats) {
      const kind = String(f.properties?.kind ?? 'other');
      if (!DRIVEABLE.has(kind)) continue;
      const key = f.id != null ? `${kind}:${f.id}` : undefined;
      if (key && seen.has(key)) continue;
      const g = f.geometry as { type?: string; coordinates?: unknown };
      const polylines: number[][][] = g?.type === 'LineString' ? [g.coordinates as number[][]]
        : g?.type === 'MultiLineString' ? g.coordinates as number[][][] : [];
      for (const line of polylines) {
        if (!Array.isArray(line) || line.length < 2) continue;
        let inView = false;
        for (const [lng, lat] of line) if (b.contains([lng, lat])) { inView = true; break; }
        if (!inView) continue;
        const pts = new Float64Array(line.length * 2);
        const cum = new Float64Array(line.length);
        for (let i = 0; i < line.length; i++) {
          pts[i * 2] = line[i][0];
          pts[i * 2 + 1] = line[i][1];
          cum[i] = i === 0 ? 0 : cum[i - 1] + distM(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
        }
        const len = cum[cum.length - 1];
        if (len < 15) continue;
        if (key) seen.add(key);
        const [cl, ch] = KIND_CONG[kind] ?? [0.5, 1];
        const cong = cl + Math.random() * (ch - cl);
        out.push({
          pts, cum, len, kind,
          startKey: cellKey(pts[0], pts[1]),
          endKey: cellKey(pts[pts.length - 2], pts[pts.length - 1]),
          cong, bucket: bucketOf(cong, 1),
        });
      }
    }
    return out;
  };

  const spawnCars = () => {
    const totalLen = segs.reduce((a, s) => a + s.len, 0);
    const target = Math.min(MAX_CARS, Math.max(60, Math.floor(totalLen / CAR_DENSITY_M)));
    const cumLen = segs.map((s, i) => (i === 0 ? s.len : 0));
    for (let i = 1; i < segs.length; i++) cumLen[i] = cumLen[i - 1] + segs[i].len;
    const pickSeg = () => {
      const r = Math.random() * totalLen;
      let lo = 0, hi = cumLen.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cumLen[mid] < r) lo = mid + 1; else hi = mid; }
      return lo;
    };
    cars = Array.from({ length: target }, () => {
      const seg = pickSeg();
      const [lo, hi] = KIND_SPEED[segs[seg].kind] ?? [8, 16];
      return { seg, dir: Math.random() < 0.5 ? 1 : -1, s: Math.random() * segs[seg].len, speed: lo + Math.random() * (hi - lo), color: CAR_COLORS[(Math.random() * CAR_COLORS.length) | 0] };
    });
  };

  /** Point + heading at arc distance s along a segment. */
  const at = (seg: Seg, s: number): [number, number, number] => {
    const n = seg.cum.length;
    let i = 1;
    while (i < n - 1 && seg.cum[i] < s) i++;
    const span = seg.cum[i] - seg.cum[i - 1] || 1;
    const t = Math.min(1, Math.max(0, (s - seg.cum[i - 1]) / span));
    const x1 = seg.pts[(i - 1) * 2], y1 = seg.pts[(i - 1) * 2 + 1];
    const x2 = seg.pts[i * 2], y2 = seg.pts[i * 2 + 1];
    const lng = x1 + (x2 - x1) * t;
    const lat = y1 + (y2 - y1) * t;
    const heading = Math.atan2((x2 - x1) * Math.cos(((y1 + y2) / 2) * Math.PI / 180), y2 - y1) * 180 / Math.PI;
    return [lng, lat, (90 - heading + 360) % 360];
  };

  const nextSeg = (car: Car, arrivedKey: string): void => {
    const options = junctions.get(arrivedKey)?.filter(i => i !== car.seg) ?? [];
    const seg = options.length ? options[(Math.random() * options.length) | 0] : -1;
    if (seg >= 0) {
      car.seg = seg;
      const enterAtStart = segs[seg].startKey === arrivedKey;
      car.dir = enterAtStart ? 1 : -1;
      car.s = enterAtStart ? 0 : segs[seg].len;
      const [lo, hi] = KIND_SPEED[segs[seg].kind] ?? [8, 16];
      car.speed = Math.max(lo, Math.min(hi, car.speed));
      return;
    }
    // Dead end (or tile edge): turn around if the road is long, else respawn elsewhere.
    if (segs[car.seg].len > 120) { car.dir = car.dir === 1 ? -1 : 1; return; }
    const seg2 = (Math.random() * segs.length) | 0;
    car.seg = seg2;
    car.dir = Math.random() < 0.5 ? 1 : -1;
    car.s = Math.random() * segs[seg2].len;
  };

  const rebuild = () => {
    if (disposed) return;
    if (map.getZoom() < MIN_ZOOM) {
      segs = [];
      cars = [];
      junctions = new Map();
      vehicleLayer.setVehicles(buffer, 0);
      setFlowData();
      report('zoom', `Zoom in to ${MIN_ZOOM}+ for simulated traffic`);
      return;
    }
    segs = collectRoads();
    junctions = new Map();
    segs.forEach((s, i) => {
      (junctions.get(s.startKey) ?? junctions.set(s.startKey, []).get(s.startKey)!).push(i);
      (junctions.get(s.endKey) ?? junctions.set(s.endKey, []).get(s.endKey)!).push(i);
    });
    if (!segs.length) {
      cars = [];
      vehicleLayer.setVehicles(buffer, 0);
      setFlowData();
      report('loading', 'No road data in view yet');
      return;
    }
    setFlowData();
    spawnCars();
    report('ready', `${cars.length.toLocaleString()} cars simulated · ${segs.length.toLocaleString()} road segments`);
    lastFrameAt = performance.now();
    schedule();
  };

  const tick = (now: number) => {
    frame = undefined;
    tickCount++;
    if (disposed) return;
    if (!cars.length) return;
    const dt = Math.min(0.25, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    for (const car of cars) {
      const seg = segs[car.seg];
      if (!seg) { car.seg = 0; car.s = 0; continue; }
      car.s += car.speed * seg.cong * SPEED_SCALE * dt * car.dir;
      if (car.s >= seg.len) nextSeg(car, seg.endKey);
      else if (car.s <= 0) nextSeg(car, seg.startKey);
    }
    // Congestion drifts slowly; repaint the flow lines when a bucket flips.
    if (now - lastFlowAt >= FLOW_MS) {
      lastFlowAt = now;
      let dirty = false;
      for (const seg of segs) {
        const cong = Math.min(1, Math.max(0.22, seg.cong + (Math.random() - 0.5) * 0.04));
        if (cong !== seg.cong) {
          seg.cong = cong;
          const b = bucketOf(cong, seg.bucket);
          if (b !== seg.bucket) { seg.bucket = b; dirty = true; }
        }
      }
      if (dirty) setFlowData();
    }
    if (cars.length > buffer.length / TRANSIT_STRIDE) buffer = new Float32Array(cars.length * TRANSIT_STRIDE);
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const [lng, lat, course] = at(segs[car.seg], Math.min(Math.max(car.s, 0), segs[car.seg].len));
      packVehicle(buffer, i, lng, lat, car.color, course, false);
    }
    vehicleLayer.setVehicles(buffer, cars.length);
    schedule();
  };

  const schedule = () => {
    if (frame != null || disposed || hidden()) return;
    frame = requestAnimationFrame(tick);
  };

  const onMoveEnd = () => {
    clearTimeout(settle);
    settle = setTimeout(rebuild, SETTLE_MS);
  };

  try {
    map.addSource(SRC_ROADS, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: LINE_LAYER,
      type: 'line',
      source: SRC_ROADS,
      minzoom: MIN_ZOOM,
      paint: {
        'line-color': ['match', ['get', 'cong'], 0, '#2FBF71', 1, '#FFC453', '#E8453A'],
        'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10.5, 1.5, 14, 4, 17, 8],
        'line-opacity': 0.85,
        'line-blur': 0.6,
      },
      layout: { 'line-cap': 'round', 'line-join': 'round' },
    });
    roadsAdded = true;
    map.addLayer(vehicleLayer);
    added = true;
  } catch {
    report('loading', 'Traffic layer unavailable');
  }
  if (process.env.NODE_ENV === 'development') {
    (window as unknown as Record<string, unknown>).__trafficDebug = () => ({ segs: segs.length, cars: cars.length, junctions: junctions.size, zoom: map.getZoom(), lastStatus, tickCount, sample: cars.slice(0, 3).map(c => [c.seg, Math.round(c.s)]) });
  }
  map.on('moveend', onMoveEnd);
  map.on('data', onMoveEnd);
  map.on('zoomend', onMoveEnd);
  rebuild();

  return () => {
    disposed = true;
    clearTimeout(settle);
    if (frame != null) cancelAnimationFrame(frame);
    map.off('moveend', onMoveEnd);
    map.off('data', onMoveEnd);
    map.off('zoomend', onMoveEnd);
    if (added && map.getLayer(GL_LAYER)) map.removeLayer(GL_LAYER);
    if (roadsAdded) {
      if (map.getLayer(LINE_LAYER)) map.removeLayer(LINE_LAYER);
      if (map.getSource(SRC_ROADS)) map.removeSource(SRC_ROADS);
    }
    opts.onStatus?.(null);
  };
}

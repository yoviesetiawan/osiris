/**
 * OSIRIS — Natural Earth boundary bundles (countries, states/provinces).
 *
 * The files in public/data carry polygons in the God's Eye compact encoding:
 * each ring is a flat integer array in 10^-decimals degrees, first vertex
 * absolute then [dLon, dLat] deltas. Decoding back to plain GeoJSON happens
 * here, once, when the layer is enabled — the bundle stays small on disk and
 * the map gets ordinary features to style and query.
 */

export interface NeBorderFeature {
  type: 'Feature';
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
  properties: Record<string, unknown>;
}

interface NeBundle {
  meta?: { decimals?: number };
  features?: Record<string, unknown>[];
}

const RING_PROPS = ['polygons', 'label'] as const;

/** Decode one compacted ring (absolute first vertex, then deltas). */
function decodeRing(ring: number[], scale: number): number[][] {
  const pts: number[][] = [];
  let lng = 0, lat = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    lng += ring[i] / scale;
    lat += ring[i + 1] / scale;
    pts.push([lng, lat]);
  }
  return pts;
}

/** Decode a countries/states-provinces bundle into GeoJSON features. */
export function decodeNeBorders(bundle: NeBundle): NeBorderFeature[] {
  const scale = 10 ** (bundle.meta?.decimals ?? 3);
  const out: NeBorderFeature[] = [];
  for (const f of bundle.features ?? []) {
    const polygons = f.polygons as number[][][] | undefined;
    if (!Array.isArray(polygons)) continue;
    const properties: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      if (!(RING_PROPS as readonly string[]).includes(k)) properties[k] = v;
    }
    const label = f.label as [number, number] | undefined;
    if (Array.isArray(label) && label.length === 2) properties.labelLng = label[0], properties.labelLat = label[1];
    out.push({
      type: 'Feature',
      geometry: {
        type: 'MultiPolygon',
        coordinates: polygons.map(poly => (poly as number[][]).map(ring => decodeRing(ring as unknown as number[], scale)) as number[][][]),
      },
      properties,
    });
  }
  return out;
}

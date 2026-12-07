import { NextRequest, NextResponse } from 'next/server';

/**
 * OSIRIS — Street-level photos (Panoramax, CC-BY-SA community imagery)
 *
 * Thin bbox proxy over the public Panoramax search API so the map can render
 * ground-truth photos without exposing upstream query shape or credentials.
 * Returns slim GeoJSON features with thumbnail + full-res URLs.
 *
 *   GET /api/street-photos?bbox=minLng,minLat,maxLng,maxLat&limit=200
 */

const PANORAMAX_SEARCH = 'https://api.panoramax.xyz/api/search';
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

export async function GET(req: NextRequest) {
  const bbox = req.nextUrl.searchParams.get('bbox');
  const limit = Math.min(
    Number(req.nextUrl.searchParams.get('limit')) || DEFAULT_LIMIT,
    MAX_LIMIT,
  );

  if (!bbox) {
    return NextResponse.json({ error: 'bbox required: minLng,minLat,maxLng,maxLat' }, { status: 400 });
  }
  const parts = bbox.split(',').map(Number);
  if (parts.length !== 4 || parts.some(Number.isNaN)) {
    return NextResponse.json({ error: 'invalid bbox' }, { status: 400 });
  }
  const [w, s, e, n] = parts;

  try {
    const res = await fetch(
      `${PANORAMAX_SEARCH}?limit=${limit}&bbox=${w},${s},${e},${n}`,
      { signal: AbortSignal.timeout(20_000), next: { revalidate: 300 } },
    );
    if (!res.ok) throw new Error(`panoramax ${res.status}`);
    const data = await res.json();

    const features = (data.features ?? [])
      .filter((f: { geometry?: { coordinates?: unknown } }) =>
        Array.isArray(f.geometry?.coordinates))
      .map((f: {
        id?: string;
        geometry: { coordinates: [number, number] };
        properties?: Record<string, unknown>;
        assets?: Record<string, { href?: string }>;
      }) => ({
        type: 'Feature',
        id: f.id,
        geometry: f.geometry,
        properties: {
          id: f.id,
          captured: f.properties?.datetime ?? null,
          provider: f.properties?.provider ?? 'panoramax',
          license: 'CC-BY-SA',
          thumbnail: (f.properties?.['geovisio:thumbnail'] ?? f.assets?.thumb?.href) as string | null,
          image_url: (f.assets?.hd?.href ?? f.assets?.sd?.href ?? null) as string | null,
        },
      }));

    return NextResponse.json(
      { type: 'FeatureCollection', features, total: features.length },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' } },
    );
  } catch (err) {
    return NextResponse.json(
      { error: 'street-photos fetch failed', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

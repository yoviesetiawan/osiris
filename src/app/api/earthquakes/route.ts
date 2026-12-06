import { NextResponse } from 'next/server';

/**
 * OSIRIS — Earthquake Data API
 * USGS (global, last 24h, M2.5+) merged with BMKG (Indonesia):
 * gempaterkini (M5+) + gempadirasakan (felt reports). BMKG covers the
 * Indonesian arc faster and deeper than USGS — felt quakes under M4.5
 * never reach the USGS feed at all. No keys required.
 */

const USGS = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson';
const BMKG = 'https://data.bmkg.go.id/DataMKG/TEWS';

const ID_MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, mei: 4, jun: 5,
  jul: 6, agu: 7, sep: 8, okt: 9, nov: 10, des: 11,
};

/** "06 Des 2026" + "13:03:18 WIB" → epoch ms (WIB = UTC+7). */
export function bmkgTime(tanggal: unknown, jam: unknown): number | null {
  const m = String(tanggal ?? '').match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
  const j = String(jam ?? '').match(/(\d{1,2}):(\d{2}):(\d{2})\s*(WIB|WITA|WIT|UTC)?/i);
  if (!m || !j) return null;
  const mo = ID_MONTHS[m[2].toLowerCase()];
  if (mo == null) return null;
  const tz = (j[4] || 'WIB').toUpperCase();
  const offset = tz === 'WIB' ? 7 : tz === 'WITA' ? 8 : tz === 'WIT' ? 9 : 0;
  return Date.UTC(+m[3], mo, +m[1], +j[1] - offset, +j[2], +j[3]);
}

/** "-6.25,113.07" → [lat, lng]; falls back to Lintang/Bujur ("6.25 LS"). */
export function bmkgCoords(g: any): [number, number] | null {
  const c = String(g.Coordinates ?? '').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (c) return [+c[1], +c[2]];
  const lat = String(g.Lintang ?? '').match(/([\d.]+)\s*(LS|LU)/i);
  const lon = String(g.Bujur ?? '').match(/([\d.]+)\s*BT/i);
  if (!lat || !lon) return null;
  return [lat[2].toUpperCase() === 'LS' ? -+lat[1] : +lat[1], +lon[1]];
}

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const dLat = (a.lat - b.lat) * 111, dLng = (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
};

async function bmkgFeed(kind: 'gempaterkini' | 'gempadirasakan'): Promise<any[]> {
  try {
    const res = await fetch(`${BMKG}/${kind}.json`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = data?.Infogempa?.gempa ?? [];
    const out: any[] = [];
    for (const g of list) {
      const coords = bmkgCoords(g);
      const time = bmkgTime(g.Tanggal, g.Jam);
      const mag = parseFloat(g.Magnitude);
      if (!coords || time == null || !Number.isFinite(mag)) continue;
      out.push({
        id: `bmkg-${kind}-${time}`,
        lat: coords[0], lng: coords[1],
        depth: parseFloat(g.Kedalaman) || null,
        magnitude: mag,
        place: String(g.Wilayah ?? '').trim() || 'Indonesia',
        time,
        tsunami: /berpotensi\s+TSUNAMI/i.test(String(g.Potensi ?? '')) && !/tidak/i.test(String(g.Potensi ?? '')) ? 1 : 0,
        type: 'earthquake',
        felt: kind === 'gempadirasakan' ? String(g.Dirasakan ?? '').slice(0, 160) || true : null,
        source: 'bmkg',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function GET() {
  try {
    const [usgsRes, terkini, dirasakan] = await Promise.all([
      fetch(USGS, { signal: AbortSignal.timeout(10000) }).catch(() => null),
      bmkgFeed('gempaterkini'),
      bmkgFeed('gempadirasakan'),
    ]);

    const data = usgsRes?.ok ? await usgsRes.json() : { features: [] };
    const earthquakes = (data.features || []).map((f: any) => {
      const coords = f.geometry?.coordinates || [0, 0, 0];
      const props = f.properties || {};
      return {
        id: f.id,
        lat: coords[1], lng: coords[0], depth: coords[2],
        magnitude: props.mag, place: props.place, time: props.time,
        url: props.url, tsunami: props.tsunami, type: props.type,
        felt: props.felt, alert: props.alert, source: 'usgs' as const,
      };
    });

    // Merge BMKG: a BMKG row within 15 min and 150 km of an existing entry
    // (USGS or an already-added BMKG row) is the same quake — tag it, don't
    // duplicate it. The dirasakan feed often repeats gempaterkini events.
    let added = 0;
    for (const b of [...terkini, ...dirasakan]) {
      const hit = earthquakes.find((e: any) =>
        Math.abs((e.time ?? 0) - b.time) < 15 * 60_000 && km(e, b) < 150);
      if (hit) {
        if (hit.source === 'usgs') hit.source = 'usgs+bmkg';
        if (b.felt && !hit.felt) hit.felt = b.felt;
        continue;
      }
      earthquakes.push(b);
      added++;
    }
    earthquakes.sort((a: any, b: any) => (b.time ?? 0) - (a.time ?? 0));

    return NextResponse.json({
      earthquakes,
      total: earthquakes.length,
      bmkg: added,
      timestamp: new Date().toISOString(),
    }, {
      headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' },
    });
  } catch (error) {
    console.error('Earthquake fetch error:', error);
    return NextResponse.json({ earthquakes: [], error: 'Failed to fetch earthquake data' }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';

/**
 * OSIRIS — GDACS disaster alerts (UN/EU Global Disaster Alert & Coordination)
 *
 * Slim proxy over the public GDACS event list — the same feed ARGOS's
 * /api/gdacs serves. Earthquakes, cyclones, floods, volcanoes, droughts,
 * wildfires with alert levels and report links.
 *
 *   GET /api/gdacs → { events, total }
 */

const GDACS = 'https://www.gdacs.org/gdacsapi/api/Events/geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,DR,WF&fromdate=&todate=&alertlevel=Green;Orange;Red&country=&eventlist=' +
  '';
const URL = 'https://www.gdacs.org/gdacsapi/api/Events/geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,DR,WF';
const TTL_MS = 15 * 60_000;

let cache: { body: unknown; at: number } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < TTL_MS) {
    return NextResponse.json(cache.body);
  }
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(20_000), next: { revalidate: 900 } });
    if (!res.ok) throw new Error(`gdacs ${res.status}`);
    const data = await res.json();

    const events = (data.features ?? [])
      .filter((f: { geometry?: { coordinates?: unknown } }) => Array.isArray(f.geometry?.coordinates))
      .map((f: { geometry: { coordinates: [number, number] }; properties?: Record<string, unknown> }) => {
        const p = f.properties ?? {};
        return {
          id: `gdacs-${p.eventtype}-${p.eventid}-${p.episodeid ?? 0}`,
          type: p.eventtype,
          name: p.eventname || p.name || null,
          description: p.description || null,
          lat: f.geometry.coordinates[1],
          lng: f.geometry.coordinates[0],
          country: p.country || null,
          alert_level: p.episodealertlevel ?? p.alertlevel ?? null,
          alert_score: p.episodealertscore ?? p.alertscore ?? null,
          from: p.fromdate ?? null,
          to: p.todate ?? null,
          is_current: p.iscurrent === 'true',
          glide: p.glide ?? null,
          report_url: (p.url as { report?: string } | undefined)?.report ?? null,
        };
      });

    cache = {
      body: { events, total: events.length, source: 'GDACS (UN OCHA / EU JRC)', timestamp: new Date().toISOString() },
      at: Date.now(),
    };
    return NextResponse.json(cache.body, {
      headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=1800' },
    });
  } catch (e) {
    if (cache) return NextResponse.json(cache.body);
    return NextResponse.json(
      { error: 'gdacs fetch failed', detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}

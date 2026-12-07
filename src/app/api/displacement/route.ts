import { NextResponse } from 'next/server';
import { centroidFor } from '@/lib/countryCentroids';
import statesData from '@/../public/data/states-provinces.json';
import countriesData from '@/../public/data/countries.json';

/**
 * OSIRIS — IOM Displacement Tracking Matrix (DTM) IDP figures.
 * v3 API is per-country: admin1 records carry admin codes but no
 * coordinates, so we geocode via states-provinces.json labels and fall
 * back to the country centroid. Free with DTM_API_KEY (Ocp-Apim key).
 */

const TTL = 12 * 3600_000;
const BASE = 'https://dtmapi.iom.int/v3/displacement';
const CONCURRENCY = 8;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

// ISO3 -> ISO2 and ISO2 -> admin1 feature index, built once from bundled geo packs.
const iso3to2 = new Map<string, string>();
for (const f of (countriesData as any).features ?? []) {
  if (f.iso && f.iso2) iso3to2.set(f.iso, f.iso2);
}
const norm = (s: string | null | undefined) => (s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const admin1Index = new Map<string, { name: string; alt: string[]; label: [number, number] }[]>();
for (const f of (statesData as any).features ?? []) {
  if (!f.iso2 || !f.label) continue;
  const list = admin1Index.get(f.iso2) ?? [];
  list.push({ name: f.name, alt: f.alt ?? [], label: f.label });
  admin1Index.set(f.iso2, list);
}

function admin1Centroid(iso2: string, admin1Name: string): [number, number] | null {
  const target = norm(admin1Name);
  if (!target) return null;
  for (const f of admin1Index.get(iso2) ?? []) {
    if (norm(f.name) === target) return f.label;
    if (f.alt.some((a) => norm(a) === target)) return f.label;
  }
  return null;
}

async function dtmFetch(path: string, key: string) {
  const res = await fetch(`${BASE}/${path}`, {
    headers: { 'Ocp-Apim-Subscription-Key': key },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`DTM ${res.status}`);
  const json = await res.json();
  return json.result ?? [];
}

async function build() {
  const key = process.env.DTM_API_KEY;
  if (!key) return { events: [], no_key: true };

  const countries: { admin0Name: string; admin0Pcode: string }[] =
    await dtmFetch('country-list', key);

  const events: any[] = [];
  let missingGeo = 0;

  const fetchCountry = async (c: { admin0Name: string; admin0Pcode: string }) => {
    const rows: any[] = await dtmFetch(`admin1?Admin0Pcode=${encodeURIComponent(c.admin0Pcode)}`, key).catch(() => []);
    if (rows.length) return rows;
    return dtmFetch(`admin0?Admin0Pcode=${encodeURIComponent(c.admin0Pcode)}`, key).catch(() => []);
  };

  for (let i = 0; i < countries.length; i += CONCURRENCY) {
    const batch = countries.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map(fetchCountry));

    for (let j = 0; j < batch.length; j++) {
      const country = batch[j];
      const rows = results[j];
      if (!rows.length) continue;

      const iso2 = iso3to2.get(country.admin0Pcode) ?? null;
      const countryCentroid = iso2 ? centroidFor(iso2) : null;
      const latest = Math.max(...rows.map((x: any) => Date.parse(x.reportingDate) || 0));
      // Latest reporting round only; sum IDP figures per admin1.
      const byRegion = new Map<string, any>();
      for (const row of rows) {
        const ts = Date.parse(row.reportingDate) || 0;
        if (ts !== latest) continue;
        const k = row.admin1Pcode ?? row.admin0Pcode ?? 'x';
        const cur = byRegion.get(k);
        const fig = row.numPresentIdpInd ?? 0;
        byRegion.set(k, cur
          ? { ...cur, figures: cur.figures + fig }
          : { row, figures: fig });
      }

      for (const [code, { row, figures }] of byRegion) {
        const admin1 = row.admin1Name ?? null;
        const c = (iso2 && admin1 ? admin1Centroid(iso2, admin1) : null) ?? countryCentroid;
        if (!c) { missingGeo++; continue; }
        events.push({
          id: `dtm-${code}`,
          lat: c[1], lng: c[0],
          country: country.admin0Name,
          admin1,
          figures,
          event_type: 'displacement',
          reason: row.displacementReason ?? null,
          origin: row.idpOriginAdmin1Name ?? null,
          date: row.reportingDate?.slice(0, 10) ?? null,
        });
      }
    }
  }

  return {
    events, total: events.length,
    countries: countries.length, missing_geo: missingGeo,
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => {
      if (stale) return stale;
      throw e;
    }).finally(() => { inflight = null; });
  try {
    const data = await inflight;
    if ((data as any).no_key) {
      return NextResponse.json({ error: 'no_key', detail: 'DTM_API_KEY not set — free key at https://dtmapi.iom.int' }, { status: 503 });
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

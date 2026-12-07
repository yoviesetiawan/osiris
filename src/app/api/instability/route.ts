import { NextResponse } from 'next/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import { centroidFor } from '@/lib/countryCentroids';
import { isoForCountryName } from '@/lib/country-names';
import { GET as advisories } from '../security-advisories/route';
import { GET as sanctions } from '../sanctions/route';
import { GET as ucdp } from '../ucdp/route';
import { GET as displacement } from '../displacement/route';
import { GET as refugees } from '../refugees/route';
import { GET as radar } from '../cloudflare-radar/route';

/**
 * OSIRIS — Country Instability Index (CII).
 *
 * A composite 0–100 score per country computed by calling the sibling routes'
 * own GET handlers — so every signal shares that route's upstream cache and a
 * gated/missing feed simply contributes zero rather than failing the index.
 *
 * Components (each capped):
 *   advisory   State Dept level    0–30
 *   conflict   curated zones       0–30
 *   ucdp       deaths 90d (keyed)  0–25
 *   idp        DTM IDPs (keyed)    0–15
 *   refugees   UNHCR outflow       0–12
 *   sanctions  OFAC entities       0–12
 *   outage     Cloudflare outage   0–8
 *
 *   GET /api/instability → { countries: [{iso, country, score, tier, c}], timestamp }
 */

const TTL = 30 * 60_000;
let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

// Curated conflict zones → the countries the instability attaches to.
const ZONES: Record<string, { sev: number; isos: string[] }> = {
  ukraine: { sev: 30, isos: ['UA'] }, gaza: { sev: 30, isos: ['PS', 'IL'] },
  lebanon: { sev: 22, isos: ['LB'] }, sudan: { sev: 30, isos: ['SD'] },
  myanmar: { sev: 30, isos: ['MM'] }, yemen: { sev: 30, isos: ['YE'] },
  syria: { sev: 22, isos: ['SY'] }, drc: { sev: 30, isos: ['CD'] },
  'red-sea': { sev: 22, isos: ['YE', 'ER', 'DJ', 'SD'] },
  'taiwan-strait': { sev: 12, isos: ['TW', 'CN'] },
  'korean-dmz': { sev: 12, isos: ['KR', 'KP'] },
  sahel: { sev: 22, isos: ['NE', 'ML', 'BF', 'TD', 'MR'] },
  somalia: { sev: 22, isos: ['SO'] },
  iraq: { sev: 12, isos: ['IQ'] }, ethiopia: { sev: 12, isos: ['ET'] },
};

const ADV_PTS = [0, 4, 10, 20, 30]; // advisory level 0-4

let isoNameMap: Record<string, string> | null = null;
function nameFor(iso: string): string {
  if (!isoNameMap) {
    try {
      const places = JSON.parse(readFileSync(join(process.cwd(), 'public', 'places.json'), 'utf8'));
      isoNameMap = {};
      for (const [code, name] of Object.entries(places.countries || {})) {
        (isoNameMap as Record<string, string>)[code] = String(name);
      }
    } catch { isoNameMap = {}; }
  }
  return isoNameMap?.[iso] ?? iso;
}

async function safeJson(p: Promise<Response>): Promise<any | null> {
  try {
    const res = await p;
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

const add = (map: Map<string, number>, iso: string | null, pts: number) => {
  if (!iso || pts <= 0) return;
  map.set(iso, (map.get(iso) ?? 0) + pts);
};
const logScale = (n: number, cap: number, k: number) => Math.min(cap, Math.round(Math.log10(n + 1) * k));

async function build() {
  const [adv, sdn, ucdpData, dtm, unhcr, cf] = await Promise.all([
    safeJson(advisories()), safeJson(sanctions()), safeJson(ucdp()),
    safeJson(displacement()), safeJson(refugees()),
    safeJson(radar(new Request('http://internal/api/cloudflare-radar'))),
  ]);

  const c: Record<string, Map<string, number>> = {
    advisory: new Map(), conflict: new Map(), ucdp: new Map(),
    idp: new Map(), refugees: new Map(), sanctions: new Map(), outage: new Map(),
  };

  for (const co of adv?.countries ?? []) add(c.advisory, co.iso, ADV_PTS[co.level ?? 0] ?? 0);
  for (const co of sdn?.countries ?? []) add(c.sanctions, co.iso, logScale(co.count, 12, 4.5));
  // UCDP/DTM arrive as many rows per country — roll up first so the cap binds
  // the country's total, not each event's.
  const deathsByIso = new Map<string, number>();
  for (const e of ucdpData?.events ?? []) {
    const iso = isoForCountryName(e.country);
    if (iso) deathsByIso.set(iso, (deathsByIso.get(iso) ?? 0) + (e.deaths_total || 0));
  }
  for (const [iso, n] of deathsByIso) add(c.ucdp, iso, logScale(n, 25, 7));
  const idpByIso = new Map<string, number>();
  for (const e of dtm?.events ?? []) {
    const iso = isoForCountryName(e.country);
    if (iso) idpByIso.set(iso, (idpByIso.get(iso) ?? 0) + (e.figures || 0));
  }
  for (const [iso, n] of idpByIso) add(c.idp, iso, logScale(n, 15, 3.5));
  for (const o of unhcr?.origins ?? []) add(c.refugees, o.iso, logScale(o.total || 0, 12, 3));
  for (const o of cf?.outages ?? []) add(c.outage, o.country, o.ongoing ? 8 : 4);
  for (const z of Object.values(ZONES)) for (const iso of z.isos) add(c.conflict, iso, z.sev);

  const allIsos = new Set<string>();
  for (const m of Object.values(c)) for (const iso of m.keys()) allIsos.add(iso);

  const countries = [...allIsos].map((iso) => {
    const parts = {
      advisory: c.advisory.get(iso) ?? 0, conflict: c.conflict.get(iso) ?? 0,
      ucdp: c.ucdp.get(iso) ?? 0, idp: c.idp.get(iso) ?? 0,
      refugees: c.refugees.get(iso) ?? 0, sanctions: c.sanctions.get(iso) ?? 0,
      outage: c.outage.get(iso) ?? 0,
    };
    const score = Math.min(100, Object.values(parts).reduce((a, b) => a + b, 0));
    const cent = centroidFor(iso);
    return {
      iso, country: nameFor(iso), score,
      tier: score >= 85 ? 'severe' : score >= 65 ? 'high' : score >= 45 ? 'elevated' : score >= 25 ? 'guarded' : 'low',
      lat: cent?.[1] ?? null, lng: cent?.[0] ?? null,
      c: parts,
    };
  }).sort((a, b) => b.score - a.score);

  return {
    countries, total: countries.length,
    components: Object.fromEntries(Object.entries(c).map(([k, m]) => [k, m.size])),
    gated: { ucdp: !!ucdpData && !ucdpData.no_key, idp: !!dtm && !dtm.no_key },
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build()
    .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => { if (stale) return stale; throw e; })
    .finally(() => { inflight = null; });
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

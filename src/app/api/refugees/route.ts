import { NextResponse } from 'next/server';
import { centroidFor } from '@/lib/countryCentroids';
import { isoForCountryName } from '@/lib/country-names';
import { iso3To2 } from '@/lib/iso3';

/**
 * OSIRIS — UNHCR refugee populations, one marker per origin country.
 *
 * Source: api.unhcr.org population v1, free, no key. We fetch the most recent
 * year's global rows filtered to `coo` (country of origin), then roll the
 * `refugees` + `asylum_seekers` + `ooc` (other people of concern) counts up
 * per origin ISO. `coa` rows carry the destination side — surfaced as the
 * top asylum countries for context.
 *
 *   GET /api/refugees → { origins, asylum, year, timestamp }
 */

const BASE = 'https://api.unhcr.org/population/v1/population/';
const TTL = 24 * 60 * 60_000; // annual dataset — check daily for the new year
const UA = 'OSIRIS/1.0 (osint dashboard)';
const PAGE_SIZE = 10000; // one page covers the full coo×coa matrix (~6k rows)

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

const num = (v: any) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

async function fetchYear(year: number): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 4; page++) {
    const url = `${BASE}?year=${year}&limit=${PAGE_SIZE}&page=${page}&coo_all=true&coa_all=true`;
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`unhcr ${res.status}`);
    const d = await res.json();
    const items = d.items || [];
    out.push(...items);
    if (page >= (d.maxPages || 1) || items.length === 0) break;
  }
  return out;
}

async function build() {
  // Latest year first; fall back one year if the new cycle hasn't posted.
  const year = new Date().getUTCFullYear() - 1;
  let rows = await fetchYear(year).catch(() => []);
  let usedYear = year;
  if (!rows.length) { usedYear = year - 1; rows = await fetchYear(usedYear); }

  const origins = new Map<string, any>();
  const asylum = new Map<string, any>();

  for (const r of rows) {
    const total = num(r.refugees) + num(r.asylum_seekers) + num(r.ooc);
    const cooIso = String(r.coo_iso || '').trim().toUpperCase();
    if (cooIso && cooIso !== 'UNK' && cooIso !== '-' && total > 0) {
      const iso2 = cooIso.length === 2 ? cooIso : (iso3To2(cooIso) ?? isoForCountryName(r.coo_name));
      const c = iso2 ? centroidFor(iso2) : null;
      if (iso2 && c) {
        const cur = origins.get(iso2);
        if (!cur) origins.set(iso2, {
          iso: iso2, country: r.coo_name, lat: c[1], lng: c[0],
          refugees: num(r.refugees), asylum_seekers: num(r.asylum_seekers),
          ooc: num(r.ooc), idps: num(r.idps), total,
        });
        else {
          cur.refugees += num(r.refugees); cur.asylum_seekers += num(r.asylum_seekers);
          cur.ooc += num(r.ooc); cur.idps += num(r.idps); cur.total += total;
        }
      }
    }
    const coaIso = String(r.coa_iso || '').trim().toUpperCase();
    if (coaIso && coaIso !== '-' && coaIso !== 'UNK' && total > 0) {
      const iso2 = coaIso.length === 2 ? coaIso : (iso3To2(coaIso) ?? isoForCountryName(r.coa_name));
      if (!iso2) continue;
      const cur = asylum.get(iso2);
      if (!cur) asylum.set(iso2, { iso: iso2, country: r.coa_name, hosted: total });
      else cur.hosted += total;
    }
  }

  return {
    origins: [...origins.values()].sort((a, b) => b.total - a.total).slice(0, 120),
    asylum: [...asylum.values()].sort((a, b) => b.hosted - a.hosted).slice(0, 30),
    year: usedYear,
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  if (!inflight) {
    inflight = build()
      .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
      .catch((e) => { if (stale) return stale; throw e; })
      .finally(() => { inflight = null; });
  }
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

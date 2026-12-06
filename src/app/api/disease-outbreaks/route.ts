import { NextResponse } from 'next/server';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — WHO Disease Outbreak News, geocoded to country centroids.
 * Free, no key. Titles follow "Disease – Country/territory" so we map the
 * country fragment onto the centroid table.
 */

const API = 'https://www.who.int/api/emergencies/diseaseoutbreaknews?sf_provider=dynamicProvider372&sf_culture=en&$orderby=PublicationDateAndTime%20desc&$select=Title,ItemDefaultUrl,PublicationDateAndTime,Summary&$top=40';
const TTL = 6 * 3600_000;

const COUNTRY_NAMES: Record<string, string> = {
  'Democratic Republic of the Congo': 'CD', Congo: 'CG', Sudan: 'SD', 'South Sudan': 'SS',
  Ethiopia: 'ET', Kenya: 'KE', Uganda: 'UG', Tanzania: 'TZ', Rwanda: 'RW', Somalia: 'SO',
  Nigeria: 'NG', Ghana: 'GH', Mali: 'ML', Niger: 'NE', Chad: 'SD', Cameroon: 'CM', Gabon: 'GA',
  'Côte d’Ivoire': 'CI', "Cote d'Ivoire": 'CI', Guinea: 'GN', 'Sierra Leone': 'GN', Liberia: 'GN',
  'Burkina Faso': 'BF', Senegal: 'SN', Mozambique: 'MZ', Angola: 'AO', Zambia: 'ZM',
  Zimbabwe: 'ZW', Malawi: 'MZ', Madagascar: 'MG', 'South Africa': 'ZA', Namibia: 'ZA',
  India: 'IN', Pakistan: 'PK', Bangladesh: 'BD', 'Sri Lanka': 'LK', Nepal: 'NP',
  Indonesia: 'ID', Malaysia: 'MY', Thailand: 'TH', Vietnam: 'VN', 'Viet Nam': 'VN',
  Philippines: 'PH', Cambodia: 'KH', Laos: 'LA', 'Lao PDR': 'LA', Myanmar: 'MM',
  China: 'CN', Japan: 'JP', 'South Korea': 'KR', Korea: 'KR', 'Republic of Korea': 'KR',
  Afghanistan: 'AF', Iran: 'IR', Iraq: 'IQ', Syria: 'SY', Yemen: 'YE', 'Saudi Arabia': 'SA',
  Jordan: 'JO', Lebanon: 'LB', Israel: 'IL', Palestine: 'PS', 'occupied Palestinian territory': 'PS',
  Egypt: 'EG', Libya: 'LY', Tunisia: 'TN', Algeria: 'DZ', Morocco: 'MA',
  Russia: 'RU', Ukraine: 'UA', Poland: 'PL', Romania: 'RO', Georgia: 'GE', Turkey: 'TR',
  'United States': 'US', 'United States of America': 'US', Brazil: 'BR', Argentina: 'AR',
  Peru: 'PE', Colombia: 'CO', Venezuela: 'VE', Mexico: 'MX', Cuba: 'CU', Haiti: 'US',
  'Dominican Republic': 'DO', Bolivia: 'BO', Ecuador: 'EC', Chile: 'CL',
  France: 'FR', Germany: 'DE', Spain: 'ES', Italy: 'IT', 'United Kingdom': 'GB',
  Netherlands: 'NL', 'United Republic of Tanzania': 'TZ',
};

function geocode(title: string): [number, number] | null {
  // WHO titles end with "– Country" (en-dash) or "- Country".
  const tail = title.split(/[–—-]\s*/).pop()?.trim() ?? title;
  for (const [name, code] of Object.entries(COUNTRY_NAMES)) {
    if (new RegExp(name, 'i').test(tail) || new RegExp(name, 'i').test(title)) {
      const c = centroidFor(code);
      if (c) return c;
    }
  }
  return null;
}

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const res = await fetch(API, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'OSIRIS/1.0' } });
  if (!res.ok) throw new Error(`WHO DON ${res.status}`);
  const items = (await res.json())?.value ?? [];
  const events: any[] = [];
  for (const it of items) {
    const coords = geocode(it.Title || '');
    if (!coords) continue;
    const disease = (it.Title || '').split(/[–—-]\s*/)[0].trim();
    events.push({
      id: `don-${it.ItemDefaultUrl}`,
      disease,
      title: (it.Title || '').trim(),
      summary: (it.Summary || '').replace(/\s+/g, ' ').slice(0, 300),
      url: `https://www.who.int${it.ItemDefaultUrl}`,
      published: it.PublicationDateAndTime || null,
      lat: coords[1],
      lng: coords[0],
    });
  }
  return { events, total: events.length, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => {
      if (stale) return stale;
      throw e;
    }).finally(() => { inflight = null; });
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

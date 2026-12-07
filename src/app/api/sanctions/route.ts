import { NextResponse } from 'next/server';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — OFAC SDN sanctions pressure, aggregated to one marker per country.
 * Source: sanctionslistexport.ofac.treas.gov sdn.csv (~6MB, 19k entities, ~4s).
 * The SDN "Program(s)" field mixes program codes (SDGT, RUSSIA-EO14024…) and
 * country names — a curated token map attributes each entity once.
 * 24h TTL: the SDN list republishes a few times a week.
 */

const CSV = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/sdn.csv';
const TTL = 24 * 60 * 60_000;
const UA = 'OSIRIS/1.0 intel-map';

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

/** Program/country tokens → ISO2, longest-match-first. Multi-word entries
 *  ("SOUTH SUDAN", "REPUBLIC OF THE CONGO") must precede their parts. */
const TOKENS = ([
  ['DEMOCRATIC REPUBLIC OF THE CONGO', 'CD'], ['CONGO DEMOCRATIC REPUBLIC', 'CD'],
  ['CONGO REPUBLIC OF THE', 'CG'], ['REPUBLIC OF THE CONGO', 'CG'],
  ['KOREA DEMOCRATIC PEOPLE', 'KP'], ['DEMOCRATIC REPUBLIC OF KOREA', 'KP'],
  ['KOREA REPUBLIC OF', 'KR'], ['REPUBLIC OF KOREA', 'KR'],
  ['SOUTH KOREA', 'KR'], ['NORTH KOREA', 'KP'],
  ['BURKINA FASO', 'BF'], ['SOUTH SUDAN', 'SS'], ['SAUDI ARABIA', 'SA'],
  ['UNITED ARAB EMIRATES', 'AE'], ['UNITED STATES', 'US'], ['UNITED KINGDOM', 'GB'],
  ['GREAT BRITAIN', 'GB'], ['RUSSIA', 'RU'], ['RUSSIAN', 'RU'], ['UKRAINE', 'UA'],
  ['IRAN', 'IR'], ['IRANIAN', 'IR'], ['SYRIA', 'SY'], ['SYRIAN', 'SY'],
  ['VENEZUELA', 'VE'], ['CUBA', 'CU'], ['CUBAN', 'CU'], ['MYANMAR', 'MM'], ['BURMA', 'MM'],
  ['BELARUS', 'BY'], ['BELORUSSIA', 'BY'], ['CHINA', 'CN'], ['CHINESE', 'CN'],
  ['HONG KONG', 'HK'], ['MACAU', 'MO'], ['LIBYA', 'LY'], ['SUDAN', 'SD'],
  ['SOMALIA', 'SO'], ['YEMEN', 'YE'], ['LEBANON', 'LB'], ['HEZBOLLAH', 'LB'],
  ['MALI', 'ML'], ['NIGER', 'NE'], ['HAITI', 'HT'], ['NICARAGUA', 'NI'],
  ['ZIMBABWE', 'ZW'], ['ERITREA', 'ER'], ['CONGO', 'CD'], ['CENTRAL AFRICAN', 'CF'],
  ['SERBIA', 'RS'], ['KOSOVO', 'XK'], ['MOLDOVA', 'MD'],
  ['GEORGIA', 'GE'], ['ARMENIA', 'AM'], ['AZERBAIJAN', 'AZ'], ['ESTONIA', 'EE'],
  ['LATVIA', 'LV'], ['LITHUANIA', 'LT'], ['EGYPT', 'EG'], ['QATAR', 'QA'],
  ['KUWAIT', 'KW'], ['OMAN', 'OM'], ['BAHRAIN', 'BH'], ['JORDAN', 'JO'],
  ['IRAQ', 'IQ'], ['PAKISTAN', 'PK'], ['AFGHANISTAN', 'AF'], ['AL QAIDA', 'AF'],
  ['AL QAEDAH', 'AF'], ['TALIBAN', 'AF'], ['TURKEY', 'TR'], ['TURKIYE', 'TR'],
  ['IVORY COAST', 'CI'], ['COTE D IVOIRE', 'CI'],
  ['IRGC', 'IR'], ['IFSR', 'IR'], ['PAARSSR', 'IR'], // Iran-specific programs
  ['DPRK', 'KP'],
] as [string, string][]).sort((a, b) => b[0].length - a[0].length);

const ISO_NAME: Record<string, string> = {
  RU: 'Russia', UA: 'Ukraine', IR: 'Iran', SY: 'Syria', VE: 'Venezuela', CU: 'Cuba',
  KP: 'North Korea', MM: 'Myanmar', BY: 'Belarus', CN: 'China', HK: 'Hong Kong',
  MO: 'Macao', LY: 'Libya', SD: 'Sudan', SS: 'South Sudan', SO: 'Somalia',
  YE: 'Yemen', LB: 'Lebanon', ML: 'Mali', NE: 'Niger', BF: 'Burkina Faso',
  HT: 'Haiti', NI: 'Nicaragua', ZW: 'Zimbabwe', ER: 'Eritrea', CD: 'DR Congo',
  CG: 'Congo', CF: 'Central African Republic', RS: 'Serbia', XK: 'Kosovo',
  MD: 'Moldova', GE: 'Georgia', AM: 'Armenia', AZ: 'Azerbaijan', EE: 'Estonia',
  LV: 'Latvia', LT: 'Lithuania', EG: 'Egypt', SA: 'Saudi Arabia', AE: 'UAE',
  QA: 'Qatar', KW: 'Kuwait', OM: 'Oman', BH: 'Bahrain', JO: 'Jordan',
  IQ: 'Iraq', PK: 'Pakistan', AF: 'Afghanistan', TR: 'Turkey', US: 'United States',
  GB: 'United Kingdom', CI: 'Ivory Coast',
};

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();

function attribute(field: string): string | null {
  const n = ` ${norm(field)} `;
  for (const [tok, iso] of TOKENS) {
    if (n.includes(` ${norm(tok)} `)) return iso;
  }
  return null;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = '', row: string[] = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

async function build() {
  const res = await fetch(CSV, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`ofac ${res.status}`);
  const rows = parseCsv(await res.text());
  // Basic SDN.CSV has no header: col0=ent_num, col1=SDN_Name, col2=SDN_Type,
  // col3=Program(s) (country/program codes, bracket-separated), rest=-0- fields.

  const byCountry = new Map<string, { count: number; entities: string[] }>();
  let entities = 0;
  for (const r of rows) {
    if (r.length < 4) continue;
    const name = r[1]?.trim();
    const field = r[3] || '';
    if (!name || !field || field === '-0-') continue;
    entities++;
    const iso = attribute(field);
    if (!iso) continue;
    const short = name.length > 80 ? name.slice(0, 80) + '…' : name;
    let e = byCountry.get(iso);
    if (!e) { e = { count: 0, entities: [] }; byCountry.set(iso, e); }
    e.count++;
    if (e.entities.length < 8) e.entities.push(short);
  }
  const countries = [...byCountry.entries()]
    .map(([iso, e]) => {
      const c = centroidFor(iso);
      return c ? { iso, country: ISO_NAME[iso] ?? iso, lat: c[1], lng: c[0], count: e.count, entities: e.entities } : null;
    })
    .filter(Boolean)
    .sort((a: any, b: any) => b.count - a.count);
  return { countries, total_entities: entities, countries_count: countries.length, timestamp: new Date().toISOString() };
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

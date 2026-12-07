/**
 * Country name → ISO 3166-1 alpha-2, built from public/places.json (the same
 * 252-country table the geocoder uses) plus aliases for the spellings upstream
 * feeds actually publish — OFAC SDN ("DRCONGO", "DPRK"), US State Dept
 * ("Türkiye", "West Bank"), etc.
 *
 * Server-only: reads the JSON once and caches the folded lookup.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { fold } from './places';

/** Folded alias → ISO2, for names that differ from places.json's canonical one. */
const ALIASES: Record<string, string> = {
  'russian federation': 'RU', 'drcongo': 'CD', 'dr congo': 'CD', 'drc': 'CD',
  'congo kinshasa': 'CD', 'congo brazzaville': 'CG', 'republic of the congo': 'CG',
  'dprk': 'KP', 'democratic peoples republic of korea': 'KP',
  'democratic republic of korea': 'KP', 'north korea': 'KP',
  'republic of korea': 'KR', 'south korea': 'KR',
  'burma': 'MM', 'myanmar': 'MM', 'east timor': 'TL', 'timor-leste': 'TL',
  'vatican city': 'VA', 'holy see': 'VA', 'swaziland': 'SZ', 'macedonia': 'MK',
  'palestinian territories': 'PS', 'west bank': 'PS', 'gaza strip': 'PS', 'gaza': 'PS',
  'turkiye': 'TR', 'türkiye': 'TR', 'ivory coast': 'CI', "cote d'ivoire": 'CI',
  'cabo verde': 'CV', 'cape verde': 'CV', 'macau': 'MO', 'macao': 'MO',
  'hong kong sar': 'HK', 'falklands': 'FK', 'falkland islands': 'FK',
  'lao pdr': 'LA', 'lao people s democratic republic': 'LA', 'brunei darussalam': 'BN',
  'iran islamic republic of': 'IR', 'iran (islamic republic of)': 'IR',
  'syria syrian arab republic': 'SY', 'syria (syrian arab republic)': 'SY',
  'viet nam': 'VN', 'bolivia plurinational state of': 'BO',
  'venezuela bolivarian republic of': 'VE', 'tanzania united republic of': 'TZ',
  'moldova republic of': 'MD', 'moldova, republic of': 'MD',
  'korea': 'KR', // ambiguous upstream, but "Korea" alone in these feeds means the South
  'congo': 'CD', // ambiguous; DRC is the sanctioned/hazard-relevant reading
  'bahamas': 'BS', 'the bahamas': 'BS', 'antigua': 'AG', 'antigua and barbuda': 'AG',
  'saint kitts': 'KN', 'st kitts': 'KN', 'saint lucia': 'LC', 'st lucia': 'LC',
  'saint vincent': 'VC', 'st vincent': 'VC', 'dominican republic': 'DO',
  'czech republic': 'CZ', 'czechia': 'CZ', 'slovak republic': 'SK',
  'united states': 'US', 'united states of america': 'US', 'usa': 'US',
  'u s a': 'US', 'u s': 'US', 'america': 'US',
  'united kingdom': 'GB', 'great britain': 'GB', 'britain': 'GB', 'england': 'GB',
  'russia': 'RU', 'iran': 'IR', 'syria': 'SY', 'venezuela': 'VE',
};

let lookup: Map<string, string> | null = null;

function build(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const list = JSON.parse(readFileSync(join(process.cwd(), 'public', 'places.json'), 'utf8')) as { countries: Record<string, string> };
    for (const [iso, name] of Object.entries(list.countries)) {
      map.set(fold(name), iso);
    }
  } catch { /* places.json missing — aliases still work */ }
  for (const [name, iso] of Object.entries(ALIASES)) map.set(name, iso);
  return map;
}

/** ISO2 for a published country name, or null when it does not resolve. */
export function isoForCountryName(name: string | null | undefined): string | null {
  if (!name) return null;
  lookup ??= build();
  return lookup.get(fold(name)) ?? null;
}

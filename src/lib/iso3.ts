import countriesData from '@/../public/data/countries.json';

// ISO3 -> ISO2 lookup built once from the bundled Natural Earth pack.
const map = new Map<string, string>();
for (const f of (countriesData as any).features ?? []) {
  if (f.iso && f.iso2) map.set(String(f.iso).toUpperCase(), f.iso2);
}
map.set('PRK', 'KP').set('XKX', 'XK').set('PSE', 'PS').set('TWN', 'TW');

export function iso3To2(iso3: string | null | undefined): string | null {
  if (!iso3) return null;
  const k = String(iso3).trim().toUpperCase();
  if (k.length === 2) return k;
  return map.get(k) ?? null;
}

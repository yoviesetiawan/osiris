#!/usr/bin/env node
/**
 * Builds data/indonesia-regions.json — the full Indonesian administrative
 * hierarchy (38 provinces -> kabupaten/kota -> kecamatan) parsed from the
 * Kemendagri wilayah dump maintained at github.com/cahyadsn/wilayah
 * (db/wilayah.sql, per Kepmendagri No 300.2.2-2138 Tahun 2025).
 *
 *   node tools/generate-indonesia-regions.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = 'https://raw.githubusercontent.com/cahyadsn/wilayah/master/db/wilayah.sql';
const OUT = fileURLToPath(new URL('../data/indonesia-regions.json', import.meta.url));
const UA = 'TALOS/1.0 (+https://osirisai.live)';

const res = await fetch(SRC, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`${SRC} -> ${res.status}`);
const sql = await res.text();

const unescape = s => s.replace(/\\'/g, "'").replace(/''/g, "'");
const ROW = /\('([0-9]+(?:\.[0-9]+)*)',\s*'((?:[^'\\]|\\.)*)'\)/g;

const provinces = new Map();
const regencies = new Map();
const districts = new Map();
let rows = 0;
for (const m of sql.matchAll(ROW)) {
  const [, kode, namaRaw] = m;
  const nama = unescape(namaRaw).trim();
  const depth = kode.split('.').length;
  if (depth === 1) {
    provinces.set(kode, { id: kode, name: nama, regencies: [] });
  } else if (depth === 2) {
    const parent = kode.slice(0, kode.lastIndexOf('.'));
    regencies.set(kode, { id: kode, name: nama, province: parent, districts: [] });
  } else if (depth === 3) {
    const parent = kode.slice(0, kode.lastIndexOf('.'));
    districts.set(kode, { id: kode, name: nama, regency: parent });
  }
  // depth 4 = kelurahan/desa — intentionally out of scope for Phase 1.
  rows++;
}

for (const d of districts.values()) {
  regencies.get(d.regency)?.districts.push({ id: d.id, name: d.name });
}
for (const r of regencies.values()) {
  provinces.get(r.province)?.regencies.push(r);
}

const out = {
  source: 'https://github.com/cahyadsn/wilayah db/wilayah.sql (Kepmendagri 300.2.2-2138/2025)',
  generatedAt: new Date().toISOString(),
  provinces: [...provinces.values()].map(p => ({
    id: p.id,
    name: p.name,
    regencies: p.regencies.map(r => ({ id: r.id, name: r.name, districts: r.districts })),
  })),
};

const cities = out.provinces.reduce((n, p) => n + p.regencies.length, 0);
const districtsCount = out.provinces.reduce((n, p) => n + p.regencies.reduce((m, r) => m + r.districts.length, 0), 0);
writeFileSync(OUT, JSON.stringify(out));
console.log(`rows parsed=${rows} provinces=${out.provinces.length} regencies=${cities} districts=${districtsCount}`);
console.log(`wrote ${OUT}`);

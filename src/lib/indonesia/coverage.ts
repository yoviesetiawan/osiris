/**
 * Phase 2 — Coverage matrix and geographic gap analysis.
 *
 * Produces an honest rollup of which provinces and cities/regencies have
 * recorded CCTV sources, how many are verified public/authorized, and which
 * regions still have no coverage. Metadata-only findings do not inflate
 * the verified count.
 */
import type { PlatformDatabase } from './db';

export interface CityCoverage {
  cityId: string | null;
  city: string | null;
  sourceCount: number;
  verifiedCount: number;
  unverifiedCount: number;
}

export interface ProvinceCoverage {
  provinceId: string | null;
  province: string | null;
  sourceCount: number;
  verifiedCount: number;
  unverifiedCount: number;
  cities: CityCoverage[];
}

export interface CoverageTotals {
  sources: number;
  verified: number;
  unverified: number;
  provincesCovered: number;
  provincesWithVerified: number;
  citiesCovered: number;
  citiesWithVerified: number;
}

export interface CoverageMatrix {
  provinces: ProvinceCoverage[];
  totals: CoverageTotals;
  gapProvinces: { provinceId: string; province: string }[];
  gapCities: { provinceId: string; province: string; cityId: string; city: string }[];
}

function isVerified(accessClass: string): boolean {
  return accessClass === 'PUBLIC_VERIFIED' || accessClass === 'AUTHORIZED_VERIFIED';
}

export function coverageMatrix(db: PlatformDatabase): CoverageMatrix {
  const rows = db.prepare(`
    SELECT p.id AS province_id, p.name AS province,
           c.id AS city_id, c.name AS city,
           ac.id AS access_class, COUNT(*) AS n
    FROM cctv_sources s
    JOIN access_classifications ac ON ac.id = s.access_class_id
    LEFT JOIN provinces p ON p.id = s.province_id
    LEFT JOIN cities c ON c.id = s.city_id
    GROUP BY p.id, c.id, ac.id
  `).all() as {
    province_id: string | null;
    province: string | null;
    city_id: string | null;
    city: string | null;
    access_class: string;
    n: number;
  }[];

  const provinceMap = new Map<string | null, ProvinceCoverage>();
  for (const r of rows) {
    let prov = provinceMap.get(r.province_id);
    if (!prov) {
      prov = {
        provinceId: r.province_id,
        province: r.province,
        sourceCount: 0,
        verifiedCount: 0,
        unverifiedCount: 0,
        cities: [],
      };
      provinceMap.set(r.province_id, prov);
    }

    const cityKey = r.city_id ?? `__province:${r.province_id}`;
    let city = prov.cities.find(x => (x.cityId ?? `__province:${r.province_id}`) === cityKey);
    if (!city) {
      city = {
        cityId: r.city_id,
        city: r.city,
        sourceCount: 0,
        verifiedCount: 0,
        unverifiedCount: 0,
      };
      prov.cities.push(city);
    }

    const n = r.n;
    prov.sourceCount += n;
    city.sourceCount += n;
    if (isVerified(r.access_class)) {
      prov.verifiedCount += n;
      city.verifiedCount += n;
    } else {
      prov.unverifiedCount += n;
      city.unverifiedCount += n;
    }
  }

  // Sort within provinces by city name.
  for (const prov of provinceMap.values()) {
    prov.cities.sort((a, b) => (a.city ?? '').localeCompare(b.city ?? ''));
  }

  // All provinces sorted by name.
  const provinces = [...provinceMap.values()].sort((a, b) =>
    (a.province ?? '').localeCompare(b.province ?? ''),
  );

  const gapProvinces = (db.prepare(`
    SELECT p.id AS province_id, p.name AS province
    FROM provinces p
    LEFT JOIN cctv_sources s ON s.province_id = p.id
    WHERE s.id IS NULL
    ORDER BY p.name
  `).all() as { province_id: string; province: string }[]).map(r => ({
    provinceId: r.province_id,
    province: r.province,
  }));

  const gapCities = (db.prepare(`
    SELECT p.id AS province_id, p.name AS province, c.id AS city_id, c.name AS city
    FROM cities c
    JOIN provinces p ON p.id = c.province_id
    LEFT JOIN cctv_sources s ON s.city_id = c.id
    WHERE s.id IS NULL
    ORDER BY p.name, c.name
  `).all() as { province_id: string; province: string; city_id: string; city: string }[]).map(r => ({
    provinceId: r.province_id,
    province: r.province,
    cityId: r.city_id,
    city: r.city,
  }));

  const totals: CoverageTotals = {
    sources: provinces.reduce((n, p) => n + p.sourceCount, 0),
    verified: provinces.reduce((n, p) => n + p.verifiedCount, 0),
    unverified: provinces.reduce((n, p) => n + p.unverifiedCount, 0),
    provincesCovered: provinces.length,
    provincesWithVerified: provinces.filter(p => p.verifiedCount > 0).length,
    citiesCovered: provinces.reduce((n, p) => n + p.cities.length, 0),
    citiesWithVerified: provinces.reduce(
      (n, p) => n + p.cities.filter(c => c.verifiedCount > 0).length,
      0,
    ),
  };

  return { provinces, totals, gapProvinces, gapCities };
}

export function summarizeCoverage(matrix: CoverageMatrix): string {
  const { totals, gapProvinces } = matrix;
  const lines = [
    `${totals.sources} sources across ${totals.provincesCovered} provinces`,
    `${totals.verified} verified public/authorized, ${totals.unverified} unverified/restricted/inactive`,
    `${totals.citiesCovered} cities/regencies covered, ${totals.citiesWithVerified} with verified sources`,
    `${gapProvinces.length} provinces with no sources`,
  ];
  return lines.join(' | ');
}

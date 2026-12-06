import { describe, expect, it } from 'vitest';
import { collectEntities, searchEntities } from './entity-search';

const data = {
  cctv: [
    { id: 'cam-1', name: 'Halim Perdanakusuma Gate', lat: -6.26, lng: 106.89, city: 'Jakarta', country: 'Indonesia', type: 'cctv' },
    { id: 'cam-2', name: 'Beirut Skyline Live', lat: 33.89, lng: 35.5, city: 'Beirut', country: 'Lebanon', type: 'cctv' },
  ],
  earthquakes: [
    { id: 'q1', place: 'Southern Sumatra, Indonesia', lat: -4.9, lng: 102.9, magnitude: 5.2, depth: 35, source: 'usgs' },
  ],
  airport_sites: [
    { id: 'air-WIHH', name: 'Halim Perdanakusuma International Airport', lat: -6.26, lng: 106.89, kind: 'airport', detail: 'large airport · Jakarta, ID' },
  ],
  military_bases: [
    { id: 'mb-1', name: 'Ranai Air Base', lat: 3.9, lng: 108.38, kind: 'military', detail: 'air base · Natuna, ID' },
  ],
  nameless: [{ id: 'x', lat: 1, lng: 2, brightness: 340 }], // FIRMS-style: no name → skipped
  badcoords: [{ name: 'Nowhere' }],                       // no position → skipped
};

describe('collectEntities', () => {
  it('flattens named entities across datasets with groups and details', () => {
    const idx = collectEntities(data);
    const cctv = idx.find((h) => h.name === 'Halim Perdanakusuma Gate');
    const quake = idx.find((h) => h.name === 'Southern Sumatra, Indonesia');
    expect(cctv).toMatchObject({ group: 'CCTV', layer: 'cctv', detail: 'Jakarta · Indonesia', zoom: 14 });
    expect(quake).toMatchObject({ group: 'Earthquake', layer: 'earthquakes', zoom: 7 });
    expect(quake?.detail).toContain('M5.2');
  });

  it('skips entities without a name or a position', () => {
    const idx = collectEntities(data);
    expect(idx.some((h) => h.layer === 'nameless')).toBe(false);
    expect(idx.some((h) => h.name === 'Nowhere')).toBe(false);
    expect(idx).toHaveLength(5);
  });

  it('reads GeoJSON features: properties for the name, geometry for the pin', () => {
    const idx = collectEntities({
      fc: {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: { name: 'Test Feature' }, geometry: { type: 'Point', coordinates: [106.8, -6.2] } }],
      },
    });
    expect(idx[0]).toMatchObject({ name: 'Test Feature', lat: -6.2, lng: 106.8 });
  });

  it('labels unregistered datasets with a readable group', () => {
    const idx = collectEntities({ weird_feed: [{ name: 'Thing', lat: 0, lng: 0 }] });
    expect(idx[0]?.group).toBe('Weird Feed');
  });
});

describe('searchEntities', () => {
  const idx = collectEntities(data);

  it('ranks prefix and word-boundary matches above loose substrings', () => {
    const hits = searchEntities(idx, 'halim');
    expect(hits.map((h) => h.name)).toEqual([
      'Halim Perdanakusuma Gate',
      'Halim Perdanakusuma International Airport',
    ]);
  });

  it('matches case- and accent-insensitively', () => {
    expect(searchEntities(idx, 'BEIRUT')[0]?.name).toBe('Beirut Skyline Live');
  });

  it('matches across datasets', () => {
    const names = searchEntities(collectEntities({ ...data, place_sites: [{ name: 'Sumatra', lat: 0, lng: 102 }] }), 'sumatra').map((h) => h.name);
    expect(names).toContain('Southern Sumatra, Indonesia');
    expect(names).toContain('Sumatra');
  });

  it('needs two characters and honours the limit', () => {
    expect(searchEntities(idx, 'h')).toEqual([]);
    const many = collectEntities({ cctv: Array.from({ length: 30 }, (_, i) => ({ name: `Cam ${i}`, lat: i, lng: i })) });
    expect(searchEntities(many, 'cam', 5)).toHaveLength(5);
  });

  it('dedupes the same name at the same spot', () => {
    const dup = collectEntities({ a: [{ name: 'Same', lat: 1.001, lng: 2.001 }], b: [{ name: 'Same', lat: 1.001, lng: 2.001 }] });
    expect(searchEntities(dup, 'same')).toHaveLength(1);
  });
});

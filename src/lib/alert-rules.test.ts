import { describe, expect, it } from 'vitest';
import { ALERT_RULES, evalRules, type AlertRule } from './alert-rules';

const data = {
  earthquakes: [
    { id: 'q-big', place: 'Maluku Sea', magnitude: 7.2, depth: 40, lat: -2, lng: 128, tsunami: 1 },
    { id: 'q-small', place: 'Denver', magnitude: 3.1, depth: 5, lat: 39, lng: -105 },
  ],
  pb_reports: [{ id: 'r1', disaster_type: 'fire', lat: -6.4, lng: 106.8 }],
  gnss_cells: [{ id: 'h1', band: 'high' }, { id: 'h2', band: 'low' }],
};

const rule = (id: string) => ALERT_RULES.find(r => r.id === id)!;

describe('evalRules', () => {
  it('fires for entities that satisfy an armed rule', () => {
    const hits = evalRules([rule('eq-major')], data, new Set());
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ name: 'Maluku Sea', lat: -2, lng: 128 });
    expect(hits[0].detail).toContain('M7.2');
  });

  it('fires once per entity per rule — the seen-set is the memory', () => {
    const seen = new Set<string>();
    expect(evalRules([rule('eq-tsunami')], data, seen)).toHaveLength(1);
    expect(evalRules([rule('eq-tsunami')], data, seen)).toHaveLength(0);
    // A different entity id under the same rule still trips.
    const again = evalRules([rule('eq-tsunami')], { earthquakes: [...data.earthquakes, { id: 'q-new', place: 'Banda', magnitude: 6.5, tsunami: 1, lat: -5, lng: 126 }] }, seen);
    expect(again.map(h => h.name)).toEqual(['Banda']);
  });

  it('treats a catch-all rule as "new arrivals only"', () => {
    const hits = evalRules([rule('pb-report')], data, new Set());
    expect(hits).toHaveLength(1);
    expect(hits[0].rule.id).toBe('pb-report');
  });

  it('handles GeoJSON features', () => {
    const fc = { features: [{ type: 'Feature', properties: { id: 'f1', name: 'Perimeter A', containment: 30 }, geometry: { type: 'Point', coordinates: [100, 1] } }] };
    const hits = evalRules([rule('fire-perimeter')], { fire_perimeters: fc }, new Set());
    expect(hits[0]).toMatchObject({ name: 'Perimeter A', lat: 1, lng: 100 });
  });

  it('launch-soon only fires inside the six-hour window', () => {
    const soon = { id: 'l1', name: 'Falcon 9 | X', windowStart: new Date(Date.now() + 3 * 3600_000).toISOString(), lat: 34, lng: -120 };
    const later = { id: 'l2', name: 'Falcon 9 | Y', windowStart: new Date(Date.now() + 30 * 3600_000).toISOString(), lat: 34, lng: -120 };
    const hits = evalRules([rule('launch-soon')], { launch_pads: [soon, later] }, new Set());
    expect(hits.map(h => h.name)).toEqual(['Falcon 9 | X']);
  });

  it('a throwing test never breaks the sweep', () => {
    const bad: AlertRule = { id: 'bad', label: 'bad', desc: '', layer: 'earthquakes', test: () => { throw new Error('boom'); } };
    expect(evalRules([bad], data, new Set())).toEqual([]);
  });
});

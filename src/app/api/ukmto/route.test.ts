import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

/** The republisher's compressed table: {v,t:{c,k,r},s} — k indexes the
 *  string-valued columns; those cells hold indexes into the s string table. */
const COLS = ['id', 'type', 'lat', 'lon', 'ts', 'vessel_type', 'place', 'fire', 'sunk', 'abandoned', 'casualty', 'time_late', 'text'];
// string columns: id(0), type(1), vessel_type(5), place(6), text(12)
const STRCOLS = [0, 1, 5, 6, 12];

const S = [
  'UKMTO-101', 'Attack', 'Tanker', 'Strait of Hormuz',
  'UKMTO reported an attack on a tanker. Incident date: 01 Jan 26 Incident time: 1430Z',
  'UKMTO-102', 'Advisory', 'Cargo', 'Gulf of Aden',
  'Advisory issued to vessels. Incident date: 02 Jan 26 Incident time: 0915Z',
];
// s indexes: 0=UKMTO-101 1=Attack 2=Tanker 3=Strait of Hormuz 4=text1 5=UKMTO-102 6=Advisory 7=Cargo 8=Gulf of Aden 9=text2

const ROWS = [
  [0, 1, 25.5, 56.4, 1767225600, 2, 3, 0, 0, 0, 1, 0, 4],
  [5, 6, 12.6, 45.0, 1767312000, 7, 8, 0, 0, 0, 0, 0, 9],
];

const SNAP = { v: 1, built: 1767225600, t: { c: COLS, k: STRCOLS, r: ROWS }, s: S };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('GET /api/ukmto', () => {
  it('decodes the compressed table into normalized incidents', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(SNAP), { status: 200 })));
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.total).toBe(2);
    const first = d.incidents.find((i: any) => i.incident_number === 101);
    expect(first.type).toBe('Attack');
    expect(first.place).toBe('Strait of Hormuz');
    expect(first.casualty).toBe(true);
    expect(first.vessel_type).toBe('Tanker');
    expect(first.lat).toBe(25.5);
    // stated time inside the report text wins over the drifting ts column
    expect(first.ts).toBe(Date.UTC(2026, 0, 1, 14, 30));
  });

  it('502s when the snapshot is malformed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ v: 2, nope: true }), { status: 200 })));
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(502);
  });

  it('502s on upstream failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const GET = await freshGET();
    expect((await GET()).status).toBe(502);
  });
});

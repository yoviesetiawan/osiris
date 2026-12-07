import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

// Basic SDN.CSV shape: ent_num,"NAME",type,"PROGRAMS",-0-,…  (no header)
const CSV = [
  '1,"PUTIN, Vladimir",-0- ,"RUSSIA-EO14024",-0- ,-0- ',
  '2,"SECOND RUSSIAN ENTITY",-0- ,"RUSSIA-EO14024",-0- ,-0- ',
  '3,"TEHRAN BANK",-0- ,"IRAN-EO13902] [NPWMD] [IFSR",-0- ,-0- ',
  '4,"PYONGYANG TRADING",-0- ,"DPRK4",-0- ,-0- ',
  '5,"GLOBAL TERROR CELL",-0- ,"SDGT] [IFSR",-0- ,-0- ',
  '6,"UNKNOWN PROGRAM ENTITY",-0- ,"GLOMAG",-0- ,-0- ',
  '7,"NO COUNTRY FIELD",-0- ,"-0- ,-0- ,-0- ,-0- ',
].join('\n');

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('GET /api/sanctions', () => {
  it('attributes SDN entities to countries and aggregates', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(CSV, { status: 200 })));
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(200);
    const d = await res.json();
    const ru = d.countries.find((c: any) => c.iso === 'RU');
    expect(ru.count).toBe(2);
    expect(ru.entities[0]).toContain('PUTIN');
    const ir = d.countries.find((c: any) => c.iso === 'IR');
    expect(ir.count).toBe(2); // IRAN-EO… plus SDGT] [IFSR (Iran sanctions evasion)
    const kp = d.countries.find((c: any) => c.iso === 'KP');
    expect(kp.count).toBe(1);
    expect(d.countries.some((c: any) => c.iso === undefined)).toBe(false);
    expect(d.total_entities).toBe(7);
  });

  it('502s on upstream failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const GET = await freshGET();
    expect((await GET()).status).toBe(502);
  });
});

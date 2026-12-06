import { describe, expect, it, vi } from 'vitest';
import {
  INDONESIA_CCTV_SOURCES,
  probeCctvSource,
  summarizeSources,
  type AccessClass,
  type CctvSourceRecord,
} from './indonesia-sources';

const ACCESS_CLASSES: readonly AccessClass[] = [
  'PUBLIC_VERIFIED',
  'AUTHORIZED_VERIFIED',
  'RESTRICTED',
  'EXPOSED_UNVERIFIED',
  'UNKNOWN',
  'INACTIVE',
];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONFIDENCE = ['high', 'medium', 'low'];
const METHODS = ['official-docs', 'codebase', 'live-probe', 'aggregator', 'manual'];

function rec(over: Partial<CctvSourceRecord> = {}): CctvSourceRecord {
  return {
    id: 'test-src',
    name: 'Test Source',
    region: 'Test Province',
    access: 'PUBLIC_VERIFIED',
    discoveryMethod: 'manual',
    discoveredAt: '2026-12-06',
    confidence: 'high',
    ...over,
  };
}

describe('INDONESIA_CCTV_SOURCES registry integrity', () => {
  it('is non-empty with unique ids', () => {
    expect(INDONESIA_CCTV_SOURCES.length).toBeGreaterThan(0);
    expect(new Set(INDONESIA_CCTV_SOURCES.map(s => s.id)).size).toBe(INDONESIA_CCTV_SOURCES.length);
  });

  it('every record has valid enums, ISO date, region, and confidence', () => {
    for (const s of INDONESIA_CCTV_SOURCES) {
      expect(ACCESS_CLASSES).toContain(s.access);
      expect(METHODS).toContain(s.discoveryMethod);
      expect(CONFIDENCE).toContain(s.confidence);
      expect(s.discoveredAt).toMatch(DATE_RE);
      expect(s.region.length).toBeGreaterThan(0);
      expect(s.name.length).toBeGreaterThan(0);
    }
  });

  it('non-public classes never carry an indexUrl', () => {
    for (const s of INDONESIA_CCTV_SOURCES) {
      if (s.access === 'RESTRICTED' || s.access === 'EXPOSED_UNVERIFIED' || s.access === 'INACTIVE') {
        expect(s.indexUrl, `${s.id} must not store an index URL`).toBeUndefined();
      }
    }
  });

  it('probable records with indexUrl use https only', () => {
    for (const s of INDONESIA_CCTV_SOURCES) {
      if (s.indexUrl) expect(s.indexUrl.startsWith('https://'), s.id).toBe(true);
    }
  });

  it('contains the verified Indonesian sources this codebase knows', () => {
    const byId = new Map(INDONESIA_CCTV_SOURCES.map(s => [s.id, s]));
    expect(byId.get('bali-satudata')?.indexUrl).toBe('https://balisatudata.baliprov.go.id/api/v1/report-cctv');
    expect(byId.get('banyuwangi-live-cctv')?.indexUrl).toContain('live.banyuwangikab.go.id');
    expect(byId.get('bpjt-tol-cctv')?.indexUrl).toContain('bpjt.pu.go.id');
    expect(byId.get('opencctv-aggregator')?.indexUrl).toContain('opencctv.org');
    expect(byId.get('indonesia-national-its-portals')?.access).toBe('RESTRICTED');
  });
});

describe('probeCctvSource policy', () => {
  it.each(['RESTRICTED', 'EXPOSED_UNVERIFIED', 'INACTIVE'] as const)(
    'skips %s without any fetch call',
    async access => {
      const fetchSpy = vi.fn();
      const result = await probeCctvSource(
        rec({ access, indexUrl: 'https://example.go.id/api' }),
        { fetchImpl: fetchSpy as unknown as typeof fetch },
      );
      expect(result.outcome).toBe('skipped-policy');
      expect(result.reachable).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('reports no-index-url for probable records lacking one', async () => {
    const fetchSpy = vi.fn();
    const result = await probeCctvSource(rec({ access: 'UNKNOWN' }), {
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(result.outcome).toBe('no-index-url');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects non-https index URLs without fetching', async () => {
    const fetchSpy = vi.fn();
    const result = await probeCctvSource(rec({ indexUrl: 'http://example.go.id' }), {
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(result.reachable).toBe(false);
    expect(result.error).toBe('non-https-index-url');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('probeCctvSource connectivity', () => {
  function fakeFetch(status: number, contentType = 'application/json') {
    return vi.fn(async () => new Response('{}', { status, headers: { 'content-type': contentType } }));
  }

  it('returns reachable with status and content-type on 200', async () => {
    const spy = fakeFetch(200);
    const result = await probeCctvSource(rec({ indexUrl: 'https://example.go.id/api' }), {
      fetchImpl: spy as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ outcome: 'reachable', reachable: true, httpStatus: 200, contentType: 'application/json' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('falls back to GET when HEAD is refused with 405', async () => {
    let n = 0;
    const spy = vi.fn(async () => new Response('{}', { status: n++ === 0 ? 405 : 200 }));
    const result = await probeCctvSource(rec({ indexUrl: 'https://example.go.id/api' }), {
      fetchImpl: spy as unknown as typeof fetch,
    });
    expect(result.reachable).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('never sends credential headers', async () => {
    const seen: Record<string, string>[] = [];
    const spy = vi.fn(async (_url: unknown, init?: RequestInit) => {
      seen.push((init?.headers ?? {}) as Record<string, string>);
      return new Response('{}', { status: 200 });
    });
    await probeCctvSource(rec({ indexUrl: 'https://example.go.id/api' }), {
      fetchImpl: spy as unknown as typeof fetch,
    });
    for (const headers of seen) {
      const keys = Object.keys(headers).map(k => k.toLowerCase());
      expect(keys).not.toContain('authorization');
      expect(keys).not.toContain('cookie');
    }
  });

  it('reports unreachable on 404 and on thrown errors', async () => {
    const notFound = await probeCctvSource(rec({ indexUrl: 'https://example.go.id/missing' }), {
      fetchImpl: fakeFetch(404) as unknown as typeof fetch,
    });
    expect(notFound).toMatchObject({ outcome: 'unreachable', reachable: false, httpStatus: 404 });

    const boom = vi.fn(async () => { throw new Error('network down'); });
    const failed = await probeCctvSource(rec({ indexUrl: 'https://example.go.id/api' }), {
      fetchImpl: boom as unknown as typeof fetch,
    });
    expect(failed).toMatchObject({ outcome: 'unreachable', reachable: false, error: 'network down' });
  });
});

describe('summarizeSources', () => {
  it('counts access classes and verified regions from records only', () => {
    const fixture: CctvSourceRecord[] = [
      rec({ id: 'a', region: 'Bali', access: 'PUBLIC_VERIFIED' }),
      rec({ id: 'b', region: 'Bali', access: 'AUTHORIZED_VERIFIED' }),
      rec({ id: 'c', region: 'Jakarta', access: 'RESTRICTED' }),
      rec({ id: 'd', region: 'Solo', access: 'EXPOSED_UNVERIFIED' }),
    ];
    const s = summarizeSources(fixture);
    expect(s.total).toBe(4);
    expect(s.byAccess.PUBLIC_VERIFIED).toBe(1);
    expect(s.byAccess.AUTHORIZED_VERIFIED).toBe(1);
    expect(s.byAccess.RESTRICTED).toBe(1);
    expect(s.byAccess.EXPOSED_UNVERIFIED).toBe(1);
    expect(s.verifiedPublic).toBe(2);
    expect(s.provincesCovered).toEqual(['Bali']);
  });

  it('real registry summary distinguishes verified from metadata-only', () => {
    const s = summarizeSources();
    expect(s.total).toBe(INDONESIA_CCTV_SOURCES.length);
    expect(s.byAccess.RESTRICTED).toBeGreaterThanOrEqual(1);
    expect(s.provincesCovered).toContain('Bali');
    expect(s.provincesCovered).not.toContain('Jakarta');
  });
});

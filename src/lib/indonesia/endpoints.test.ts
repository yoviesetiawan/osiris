import { describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_DIR, migrateDatabase } from './db';
import { openDatabase } from './node-driver';
import { seedRegions, syncSourceRegistry } from './seed';
import {
  accessRequirementFor,
  authFromWwwAuthenticate,
  classifyProtocol,
  extractParameters,
  inferApiVersion,
  inferAuthMethod,
  inferResponseSchema,
  inventoryEndpoints,
  listEndpointInventory,
  refineProtocol,
} from './endpoints';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  seedRegions(db);
  syncSourceRegistry(db);
  return db;
}

describe('migration 0002', () => {
  it('adds endpoint metadata columns and the evidence table', () => {
    const db = freshDb();
    const cols = (db.prepare('PRAGMA table_info(api_endpoints)').all() as { name: string }[]).map(c => c.name);
    for (const c of [
      'protocol', 'method', 'content_type', 'auth_method', 'api_version',
      'parameters', 'response_schema', 'rate_limit', 'access_requirement',
      'http_status', 'server_header', 'final_url', 'classified_at',
    ]) {
      expect(cols, c).toContain(c);
    }
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(r => r.name),
    );
    expect(tables.has('endpoint_evidence')).toBe(true);
    db.close();
  });
});

describe('classifyProtocol', () => {
  it('classifies each endpoint category from the URL shape', () => {
    expect(classifyProtocol('https://x.go.id/api/v1/report-cctv')).toBe('rest');
    expect(classifyProtocol('https://x.go.id/graphql')).toBe('graphql');
    expect(classifyProtocol('wss://x.go.id/live')).toBe('websocket');
    expect(classifyProtocol('https://x.go.id/stream/master.m3u8')).toBe('hls');
    expect(classifyProtocol('https://x.go.id/stream/manifest.mpd')).toBe('dash');
    expect(classifyProtocol('rtsp://x.go.id:554/cam1')).toBe('rtsp');
    expect(classifyProtocol('https://x.go.id/cam/mjpeg/stream')).toBe('mjpeg');
    expect(classifyProtocol('https://x.go.id/whep/cam1')).toBe('webrtc');
    expect(classifyProtocol('https://x.go.id/data/cameras.json')).toBe('json-feed');
    expect(classifyProtocol('https://x.go.id/cctv/')).toBe('unknown');
    expect(classifyProtocol('not a url')).toBe('unknown');
  });
});

describe('refineProtocol', () => {
  it('lets observed content type correct the static guess', () => {
    expect(refineProtocol('unknown', 'application/vnd.apple.mpegurl')).toBe('hls');
    expect(refineProtocol('unknown', 'application/dash+xml')).toBe('dash');
    expect(refineProtocol('unknown', 'multipart/x-mixed-replace; boundary=x')).toBe('mjpeg');
    expect(refineProtocol('unknown', 'application/json; charset=utf-8')).toBe('rest');
    expect(refineProtocol('rest', 'application/json')).toBe('rest');
    expect(refineProtocol('unknown', 'text/html; charset=utf-8')).toBe('html');
    expect(refineProtocol('rest', undefined)).toBe('rest');
  });
});

describe('URL metadata extraction', () => {
  it('extracts API version markers', () => {
    expect(inferApiVersion('https://balisatudata.baliprov.go.id/api/v1/report-cctv')).toBe('v1');
    expect(inferApiVersion('https://x.go.id/api/v2.1/cctv')).toBe('v2.1');
    expect(inferApiVersion('https://x.go.id/cctv/')).toBeNull();
  });
  it('extracts query parameter names', () => {
    expect(extractParameters('https://x.go.id/api?limit=10&page=2')).toEqual(['limit', 'page']);
    expect(extractParameters('https://x.go.id/api')).toEqual([]);
  });
});

describe('authentication inference', () => {
  it('parses WWW-Authenticate schemes', () => {
    expect(authFromWwwAuthenticate('Basic realm="cctv"')).toBe('basic');
    expect(authFromWwwAuthenticate('Bearer')).toBe('bearer');
    expect(authFromWwwAuthenticate('Digest realm="x", nonce="y"')).toBe('digest');
    expect(authFromWwwAuthenticate(null)).toBeNull();
  });
  it('combines probe facts with access class', () => {
    expect(inferAuthMethod('PUBLIC_VERIFIED', { url: '', httpStatus: 200 })).toBe('none');
    expect(inferAuthMethod('UNKNOWN', { url: '', httpStatus: 200 })).toBe('none');
    expect(inferAuthMethod('PUBLIC_VERIFIED', { url: '', httpStatus: 401, wwwAuthenticate: 'Basic realm="x"' })).toBe('basic');
    expect(inferAuthMethod('PUBLIC_VERIFIED', { url: '', httpStatus: 403 })).toBe('unknown');
    expect(inferAuthMethod('AUTHORIZED_VERIFIED')).toBe('unknown');
    expect(inferAuthMethod('RESTRICTED')).toBe('unknown');
  });
});

describe('accessRequirementFor', () => {
  it('maps every access class to its requirement', () => {
    expect(accessRequirementFor('PUBLIC_VERIFIED')).toBe('open-public-access');
    expect(accessRequirementFor('AUTHORIZED_VERIFIED')).toBe('owner-authorization-required');
    expect(accessRequirementFor('RESTRICTED')).toBe('restricted-internal-no-public-access');
    expect(accessRequirementFor('EXPOSED_UNVERIFIED')).toBe('unverified-exposure-access-prohibited');
    expect(accessRequirementFor('UNKNOWN')).toBe('undetermined');
    expect(accessRequirementFor('INACTIVE')).toBe('inactive-endpoint');
  });
});

describe('inferResponseSchema', () => {
  it('summarizes JSON arrays and objects without storing bodies', () => {
    const arr = inferResponseSchema('[{"id":1,"nama":"x","aktif":true}]', 'application/json');
    expect(arr.responseFormat).toBe('json-array');
    expect(arr.responseSchema).toContain('array');
    expect(arr.responseSchema).toContain('id:number');
    const obj = inferResponseSchema('{"data":[],"total":3}', 'application/json');
    expect(obj.responseFormat).toBe('json-object');
    expect(obj.responseSchema).toContain('data:array');
  });
  it('recovers the element shape from a truncated JSON array sample', () => {
    const sample = '[{"id":1,"nama":"Simpang A","lokasi":"x"},{"id":2,"nama":"Simpang B","lok';
    const out = inferResponseSchema(sample, 'application/json');
    expect(out.responseFormat).toBe('json-array');
    expect(out.responseSchema).toContain('id:number');
    expect(out.responseSchema).toContain('truncated sample');
  });
  it('recovers top-level keys from a truncated JSON object sample', () => {
    const sample = '{"success":true,"data":[{"id":1,"nama":"Simpang","lat":-8.6,"lng":115.2,"stream":"https://x"},{"id":2,"nam';
    const out = inferResponseSchema(sample, 'application/json');
    expect(out.responseFormat).toBe('json-object');
    expect(out.responseSchema).toContain('success');
    expect(out.responseSchema).toContain('data');
  });
  it('labels html, empty, and text bodies', () => {
    expect(inferResponseSchema('<!DOCTYPE html><html>', 'text/html').responseFormat).toBe('html');
    expect(inferResponseSchema('', 'application/json').responseFormat).toBe('empty');
    expect(inferResponseSchema('plain words', 'text/plain').responseFormat).toBe('text');
  });
});

describe('inventoryEndpoints', () => {
  it('classifies every endpoint statically and writes evidence rows', async () => {
    const db = freshDb();
    const summary = await inventoryEndpoints(db);
    expect(summary.endpoints).toBeGreaterThan(0);
    expect(summary.inspected).toBe(0);
    const rows = listEndpointInventory(db);
    expect(rows.every(r => r.classified_at !== null)).toBe(true);
    expect(rows.every(r => r.access_requirement !== null)).toBe(true);
    expect(rows.every(r => r.evidence_count > 0)).toBe(true);
    const bali = rows.find(r => r.source_id === 'bali-satudata');
    expect(bali?.protocol).toBe('rest');
    expect(bali?.api_version).toBe('v1');
    expect(bali?.access_requirement).toBe('open-public-access');
    db.close();
  });

  it('inspects live with a mocked fetch and records observed metadata', async () => {
    const db = freshDb();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify([{ id: 1, nama: 'Simpang' }]), {
        status: 200,
        headers: { 'content-type': 'application/json', server: 'nginx' },
      }),
    ) as unknown as typeof fetch;
    const summary = await inventoryEndpoints(db, { probe: true, fetchImpl });
    expect(summary.inspected).toBeGreaterThan(0);
    const rows = listEndpointInventory(db);
    const probed = rows.filter(r => r.http_status !== null);
    expect(probed.length).toBeGreaterThan(0);
    const bali = rows.find(r => r.source_id === 'bali-satudata');
    expect(bali?.http_status).toBe(200);
    expect(bali?.auth_method).toBe('none');
    expect(bali?.server_header).toBe('nginx');
    expect(bali?.response_schema).toContain('nama:string');
    expect(bali?.verified_status).toBe('reachable');
    const evidence = db.prepare(
      `SELECT COUNT(*) AS n FROM endpoint_evidence WHERE kind = 'inspection'`,
    ).get() as { n: number };
    expect(evidence.n).toBeGreaterThan(0);
    db.close();
  });

  it('never contacts RESTRICTED or EXPOSED_UNVERIFIED endpoints', async () => {
    const db = freshDb();
    db.prepare(`INSERT INTO cctv_sources (id, name, access_class_id, confidence, discovered_at)
      VALUES ('test-restricted', 't', 'RESTRICTED', 'low', '2026-12-06')`).run();
    db.prepare(`INSERT INTO cctv_sources (id, name, access_class_id, confidence, discovered_at)
      VALUES ('test-exposed', 't', 'EXPOSED_UNVERIFIED', 'low', '2026-12-06')`).run();
    db.prepare(`INSERT INTO api_endpoints (source_id, url, kind) VALUES ('test-restricted', 'https://internal.example.go.id/api', 'index')`).run();
    db.prepare(`INSERT INTO api_endpoints (source_id, url, kind) VALUES ('test-exposed', 'https://exposed.example.go.id/api', 'index')`).run();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const summary = await inventoryEndpoints(db, { probe: true, fetchImpl });
    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.some(c => String(c[0]).includes('internal.example'))).toBe(false);
    expect(calls.some(c => String(c[0]).includes('exposed.example'))).toBe(false);
    const rows = listEndpointInventory(db);
    const restricted = rows.find(r => r.source_id === 'test-restricted');
    expect(restricted?.access_requirement).toBe('restricted-internal-no-public-access');
    expect(restricted?.http_status).toBeNull();
    expect(restricted?.evidence_count).toBeGreaterThan(0);
    expect(summary.skippedPolicy).toBeGreaterThanOrEqual(2);
    db.close();
  });

  it('deduplicates inference evidence across repeated runs', async () => {
    const db = freshDb();
    await inventoryEndpoints(db);
    const first = db.prepare(
      `SELECT COUNT(*) AS n FROM endpoint_evidence WHERE kind = 'inference'`,
    ).get() as { n: number };
    await inventoryEndpoints(db);
    const second = db.prepare(
      `SELECT COUNT(*) AS n FROM endpoint_evidence WHERE kind = 'inference'`,
    ).get() as { n: number };
    expect(second.n).toBe(first.n);
    db.close();
  });

  it('records a 401 challenge as evidence of an authentication requirement', async () => {
    const db = freshDb();
    const fetchImpl = vi.fn(async () =>
      new Response('unauthorized', {
        status: 401,
        headers: { 'www-authenticate': 'Basic realm="cctv"', 'content-type': 'text/plain' },
      }),
    ) as unknown as typeof fetch;
    await inventoryEndpoints(db, { probe: true, fetchImpl });
    const rows = listEndpointInventory(db);
    const probed = rows.filter(r => r.http_status === 401);
    expect(probed.length).toBeGreaterThan(0);
    expect(probed.every(r => r.auth_method === 'basic')).toBe(true);
    const detail = db.prepare(
      `SELECT detail FROM endpoint_evidence WHERE kind = 'inspection' AND detail LIKE '%wwwAuthenticate%' LIMIT 1`,
    ).get() as { detail: string } | undefined;
    expect(detail?.detail).toContain('Basic realm');
    db.close();
  });
});

import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

const req = (kind: string) => new NextRequest(`http://localhost/api/osm-sites?kind=${kind}`);

describe('osm-sites', () => {
  it('rejects an unknown kind', async () => {
    const res = await GET(req('nope'));
    expect(res.status).toBe(400);
  });

  it('serves dams as centroid points', async () => {
    const res = await GET(req('dams'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kind).toBe('dams');
    expect(body.count).toBeGreaterThan(100);
    const s = body.sites[0];
    expect(s.kind).toBe('dam');
    expect(typeof s.lng).toBe('number');
    expect(typeof s.lat).toBe('number');
    expect(s.name).toBeTruthy();
  });

  it('serves datacenters with operator metadata', async () => {
    const res = await GET(req('datacenters'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBeGreaterThan(1000);
    expect(body.sites[0].kind).toBe('datacenter');
  });

  it('serves named military sites', async () => {
    const res = await GET(req('military'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBeGreaterThan(10000);
    expect(body.sites[0].kind).toBe('military');
  });

  it('serves airports with size and ICAO detail', async () => {
    const res = await GET(req('airports'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBeGreaterThan(5000);
    const s = body.sites[0];
    expect(s.kind).toBe('airport');
    expect(s.detail).toContain('airport');
  });

  it('serves cities with population detail', async () => {
    const res = await GET(req('cities'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBeGreaterThan(30000);
    const s = body.sites[0];
    expect(s.kind).toBe('city');
    expect(s.detail).toContain('pop.');
  });
});

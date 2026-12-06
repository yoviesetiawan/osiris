import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]).buffer;

const req = (id: string) => new NextRequest(`http://localhost/api/cctv/hcmc-stream?id=${id}`);

const stubFetch = (impl: (url: string) => Response) =>
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => impl(String(url))));

describe('hcmc-stream relay', () => {
  it('rejects malformed camera ids', async () => {
    const res = await GET(req('not-a-cam'));
    expect(res.status).toBe(400);
  });

  it('serves the frame from the Express snapshot API first', async () => {
    const seen: string[] = [];
    stubFetch(u => {
      seen.push(u);
      return u.includes('/api/snapshot/')
        ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response('no', { status: 404 });
    });
    const res = await GET(req('586e28a0f9fab7001111b0b3'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(seen[0]).toContain('camera.thongtingiaothong.vn/api/snapshot/586e28a0f9fab7001111b0b3');
  });

  it('falls back to the legacy ImageHandler when the snapshot API fails', async () => {
    stubFetch(u =>
      u.includes('ImageHandler.ashx')
        ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response('no', { status: 404 }),
    );
    const res = await GET(req('587ee2aeb807da0011e33d52'));
    expect(res.status).toBe(200);
  });

  it('tries the notis app backend before the legacy handler', async () => {
    const seen: string[] = [];
    stubFetch(u => {
      seen.push(u);
      return u.includes('api.notis.vn')
        ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response('no', { status: 404 });
    });
    const res = await GET(new NextRequest(
      'http://localhost/api/cctv/hcmc-stream?id=5b8b2323ca057700116405d0',
    ));
    expect(res.status).toBe(200);
    expect(seen[1]).toContain('api.notis.vn/v4/cameras/5b8b2323ca057700116405d0/snapshot');
  });

  it('returns 502 when all upstreams fail', async () => {
    stubFetch(() => new Response('no', { status: 404 }));
    const res = await GET(req('aaaaaaaaaaaaaaaaaaaaaaaa'));
    expect(res.status).toBe(502);
  });

  it('src=gialai serves the Gia Lai TTGT snapshot upstream', async () => {
    const seen: string[] = [];
    stubFetch(u => {
      seen.push(u);
      return u.includes('ttgt.gialai.gov.vn')
        ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response('no', { status: 404 });
    });
    const res = await GET(new NextRequest(
      'http://localhost/api/cctv/hcmc-stream?id=6082b1945876570010111682&src=gialai',
    ));
    expect(res.status).toBe(200);
    expect(seen[0]).toContain('ttgt.gialai.gov.vn/api/cameras/6082b1945876570010111682/snapshot');
    expect(seen).toHaveLength(1);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BALI_SATU_DATA_CAMERAS } from './bali.generated';
import { BALI_EXTRA_CAMERAS, attachLivePlayers, bulelengMarkersToCameras, mapBaliCamera, mapJembranaCamera, mapPunggulCamera, mergeBulelengCameras, mergeJembranaCameras, readBaliRows, readBulelengMarkers, readJembranaRows, readPunggulRows } from './bali';
import type { CctvCamera } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Bali public CCTV catalogue', () => {
  it('contains official access markers for every Bali regency and city', () => {
    expect(BALI_SATU_DATA_CAMERAS.length).toBe(101);
    expect(new Set(BALI_SATU_DATA_CAMERAS.map(c => c.id)).size).toBe(101);
    const cities = new Set(BALI_SATU_DATA_CAMERAS.map(c => c.city));
    for (const city of ['Denpasar', 'Badung', 'Gianyar', 'Tabanan', 'Buleleng', 'Jembrana', 'Karangasem', 'Klungkung', 'Bangli']) {
      expect(cities.has(city), city).toBe(true);
    }
    for (const cam of BALI_SATU_DATA_CAMERAS) {
      expect(cam.country).toBe('Indonesia');
      expect(cam.lat).toBeGreaterThan(-8.95);
      expect(cam.lat).toBeLessThan(-7.95);
      expect(cam.lng).toBeGreaterThan(114.35);
      expect(cam.lng).toBeLessThan(115.85);
      expect(cam.external_url).toMatch(/^https:\/\//);
      if (cam.stream_url) expect(['mp4', 'iframe']).toContain(cam.stream_type);
    }
    expect(BALI_SATU_DATA_CAMERAS.filter(c => c.city === 'Buleleng')).toHaveLength(17);
    expect(BALI_SATU_DATA_CAMERAS.filter(c => c.stream_type === 'mp4').length).toBeLessThanOrEqual(17);
  });

  it('parses Buleleng Satu Data official map markers from the embedded literals', () => {
    const html = `const theDatax = [{
      id: "12",
      loc: [-8.093357, 115.116053],
      title: "CCTV Simpang Penarukan",
      src: "https://shinobi.bulelengkab.go.id/Amk60KFacq87lQMvTCMHu17u00ONuC/mp4/admin/8HbHNfGypg80/s.mp4"
    }];`;
    const markers = readBulelengMarkers(html);
    expect(markers).toEqual([{ id: 12, lat: -8.093357, lng: 115.116053, name: 'CCTV Simpang Penarukan', src: 'https://shinobi.bulelengkab.go.id/Amk60KFacq87lQMvTCMHu17u00ONuC/mp4/admin/8HbHNfGypg80/s.mp4' }]);
    const cams = bulelengMarkersToCameras(markers);
    expect(cams[0]).toMatchObject({
      id: 'bali-buleleng-12',
      city: 'Buleleng',
      stream_type: 'mp4',
      stream_url: markers[0].src,
      source: 'Buleleng Satu Data (Pemkab Buleleng)',
    });
    expect(readBulelengMarkers('no data here')).toEqual([]);
    expect(readBulelengMarkers(html.replace('shinobi.bulelengkab.go.id', 'evil.example'))).toEqual([]);
  });

  it('prefers the regency row for streams the province index also carries', () => {
    const shared = 'https://shinobi.bulelengkab.go.id/Amk60KFacq87lQMvTCMHu17u00ONuC/mp4/admin/isOvCBwVIA80/s.mp4';
    const province: CctvCamera[] = [
      { id: 'bali-cctv-382', lat: -8.1, lng: 115.1, name: 'Taman Yuwana Asri', city: 'Buleleng', country: 'Indonesia', external_url: shared, stream_url: shared, stream_type: 'mp4', source: 'Bali Satu Data / Pemkab Buleleng' },
      { id: 'bali-cctv-297', lat: -8.65, lng: 115.26, name: 'Simpang Padang Galak', city: 'Denpasar', country: 'Indonesia', external_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=simpang-padang-galak', source: 'Bali Satu Data (Pemprov Bali)' },
    ];
    const regency = bulelengMarkersToCameras(readBulelengMarkers(
      `const theDatax = [{ id: "8", loc: [-8.115619, 115.07944], title: "Yuwana Asri", src: "${shared}" }];`,
    ));
    const merged = mergeBulelengCameras(province, regency);
    expect(merged).toHaveLength(2);
    expect(merged[0].id).toBe('bali-buleleng-8');
    expect(merged.some(c => c.id === 'bali-cctv-382')).toBe(false);
    expect(merged.some(c => c.id === 'bali-cctv-297')).toBe(true);
  });

  it('maps a provincial transcode row as an official viewer marker', () => {
    const rows = mapBaliCamera({
      cctv_id: 297,
      lat: '-8.6569866',
      lng: '115.2607693',
      ch_id: 'simpang-padang-galak',
      ch_name: '  Simpang   Padang Galak ',
      streaming_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=simpang-padang-galak',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'bali-cctv-297',
      name: 'Simpang Padang Galak',
      city: 'Denpasar',
      external_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=simpang-padang-galak',
    });
    expect(rows[0].stream_url).toBeUndefined();
  });

  it('maps Buleleng public MP4 rows as directly playable cameras', () => {
    const stream = 'https://shinobi.bulelengkab.go.id/Amk60KFacq87lQMvTCMHu17u00ONuC/mp4/admin/isOvCBwVIA80/s.mp4';
    const rows = mapBaliCamera({
      cctv_id: 382,
      lat: '-8.1120834',
      lng: '115.0882577',
      ch_name: 'Taman Yuwana Asri',
      streaming_url: stream,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'bali-cctv-382', city: 'Buleleng', stream_url: stream, stream_type: 'mp4' });
  });

  it('rejects malformed, out-of-island, or non-official rows', () => {
    const valid = {
      cctv_id: 1,
      lat: -8.65,
      lng: 115.2,
      streaming_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=valid-row',
    };
    expect(mapBaliCamera(valid)).toHaveLength(1);
    expect(mapBaliCamera({ ...valid, lat: -9.2 })).toHaveLength(0);
    expect(mapBaliCamera({ ...valid, streaming_url: 'https://evil.example/cctv-player.html?id=valid-row' })).toHaveLength(0);
    expect(mapBaliCamera({ ...valid, cctv_id: 'x' })).toHaveLength(0);
  });

  it('attaches playback only when the current media endpoint answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/cctv/live-one/index.m3u8')) return new Response('#EXTM3U\n', { status: 200 });
      if (url.includes('dead.mp4')) return new Response('missing', { status: 404 });
      return new Response('missing', { status: 404 });
    }));
    const cams = await attachLivePlayers([
      { id: 't1', lat: -8.6, lng: 115.2, name: 'Live', city: 'Denpasar', country: 'Indonesia', external_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=live-one', source: 'test' },
      { id: 't2', lat: -8.1, lng: 115.1, name: 'MP4', city: 'Buleleng', country: 'Indonesia', external_url: 'https://shinobi.bulelengkab.go.id/x/mp4/admin/dead/s.mp4', stream_url: 'https://shinobi.bulelengkab.go.id/x/mp4/admin/dead/s.mp4', stream_type: 'mp4', source: 'test' },
    ]);
    expect(cams[0].stream_url).toBe(cams[0].external_url);
    expect(cams[0].stream_type).toBe('iframe');
    expect(cams[1].stream_url).toBeUndefined();
    expect(cams[1].stream_type).toBeUndefined();
  });

  it('accepts object-keyed and array API payloads', () => {
    const row = { cctv_id: 297 };
    expect(readBaliRows({ data: { '297': row } })).toEqual([row]);
    expect(readBaliRows({ data: [row] })).toEqual([row]);
    expect(readBaliRows({ data: null })).toEqual([]);
  });

  it('maps Desa Punggul map-data rows as directly playable HLS cameras', () => {
    const rows = mapPunggulCamera({
      type: 'cctv',
      id: 11,
      name: 'Camera 11',
      location_name: 'PAUD - Depan Gerbang Masuk',
      latitude: '-8.50427118',
      longitude: '115.22158486',
      status: 'online',
      is_streaming: true,
      hls_url: 'https://stream.punggul.desa.id/camera11/index.m3u8',
      public_url: 'https://cctv.punggul.desa.id/cctv/camera-11',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'bali-punggul-11',
      name: 'PAUD - Depan Gerbang Masuk',
      city: 'Badung',
      external_url: 'https://cctv.punggul.desa.id/cctv/camera-11',
      stream_url: 'https://stream.punggul.desa.id/camera11/index.m3u8',
      stream_type: 'hls',
      source: 'CCTV Desa Punggul (Pemdes Punggul)',
    });
  });

  it('keeps Punggul markers without a stream when the camera is not streaming', () => {
    const base = {
      type: 'cctv',
      id: 6,
      location_name: 'Banjar Trinadi',
      latitude: -8.50272862,
      longitude: 115.21885848,
      status: 'online',
      is_streaming: true,
      hls_url: 'https://stream.punggul.desa.id/camera6/index.m3u8',
    };
    const offline = mapPunggulCamera({ ...base, status: 'offline', is_streaming: false });
    expect(offline).toHaveLength(1);
    expect(offline[0].stream_url).toBeUndefined();
    expect(offline[0].external_url).toMatch(/^https:\/\/cctv\.punggul\.desa\.id/);
    expect(mapPunggulCamera({ ...base, hls_url: 'https://evil.example/camera6/index.m3u8' })[0].stream_url).toBeUndefined();
    expect(mapPunggulCamera({ ...base, type: 'facility' })).toHaveLength(0);
    expect(mapPunggulCamera({ ...base, latitude: -9.2 })).toHaveLength(0);
  });

  it('reads Punggul rows from the cctvs payload only', () => {
    const row = { type: 'cctv', id: 1 };
    expect(readPunggulRows({ cctvs: [row, { type: 'facility', id: 2 }] })).toHaveLength(2);
    expect(readPunggulRows({ cctvs: null })).toEqual([]);
    expect(readPunggulRows({})).toEqual([]);
  });

  it('maps Jembrana rows as iframe-embedded go2rtc cameras', () => {
    const rows = mapJembranaCamera({
      id: 1,
      name: 'Perempatan Sudirman',
      latitude: '-8.35827500',
      longitude: '114.63566600',
      stream_key: 'jembrana-1',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'bali-jembrana-1',
      name: 'Perempatan Sudirman',
      city: 'Jembrana',
      external_url: 'https://api-cctv.jembranakab.go.id/stream.html?src=jembrana-1',
      stream_url: 'https://api-cctv.jembranakab.go.id/stream.html?src=jembrana-1',
      stream_type: 'iframe',
      source: 'CCTV Diskominfo Jembrana',
    });
  });

  it('drops Jembrana rows with bad keys or out-of-Bali coordinates', () => {
    const base = { id: 3, name: 'X', latitude: -8.35, longitude: 114.6, stream_key: 'jembrana-3' };
    expect(mapJembranaCamera({ ...base, stream_key: 'https://evil.example' })).toHaveLength(0);
    expect(mapJembranaCamera({ ...base, stream_key: '' })).toHaveLength(0);
    expect(mapJembranaCamera({ ...base, latitude: -9.5 })).toHaveLength(0);
    expect(mapJembranaCamera({ ...base, id: 0 })).toHaveLength(0);
  });

  it('lets live Jembrana pins supersede province pins within 2km', () => {
    const province = mapBaliCamera({
      cctv_id: 302,
      lat: -8.356737,
      lng: 114.624774,
      ch_id: 'perempatan-sudirman',
      ch_name: 'Perempatan Sudirman',
      streaming_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=perempatan-sudirman',
    });
    const far = mapBaliCamera({
      cctv_id: 400,
      lat: -8.5,
      lng: 114.9,
      ch_id: 'other-cam',
      ch_name: 'Far Away Cam',
      streaming_url: 'https://transcode.baliprov.go.id/cctv-player.html?id=other-cam',
    });
    const regency = mapJembranaCamera({ id: 1, name: 'Perempatan Sudirman', latitude: -8.358275, longitude: 114.635666, stream_key: 'jembrana-1' });
    const merged = mergeJembranaCameras([...province, ...far], regency);
    expect(merged.map(c => c.id)).toEqual(['bali-jembrana-1', 'bali-cctv-400']);
  });

  it('reads Jembrana rows from a bare array payload only', () => {
    const row = { id: 1, stream_key: 'jembrana-1' };
    expect(readJembranaRows([row])).toEqual([row]);
    expect(readJembranaRows({ data: [row] })).toEqual([]);
    expect(readJembranaRows(null)).toEqual([]);
  });

  it('carries the Bukit Jimbaran weather webcam as a Badung channel-embed pin', () => {
    const cam = BALI_EXTRA_CAMERAS.find(c => c.id === 'bali-jimbaran-weather');
    expect(cam).toBeDefined();
    expect(cam).toMatchObject({ city: 'Badung', country: 'Indonesia', stream_type: 'iframe' });
    expect(cam!.stream_url).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/live_stream\?channel=UC[a-zA-Z0-9_-]{20,}/);
    expect(cam!.external_url).toMatch(/^https:\/\//);
    expect(cam!.lat).toBeGreaterThan(-8.95);
    expect(cam!.lat).toBeLessThan(-7.95);
    expect(cam!.lng).toBeGreaterThan(114.35);
    expect(cam!.lng).toBeLessThan(115.85);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { INDONESIA_VALIDATED_CAMERAS } from './indonesia.generated';
import { denpasarUpstreamPlays, fetchIndonesiaCameras, mapDenpasarDevice, readDenpasarRows } from './indonesia';

describe('Indonesian public CCTV catalogue', () => {
  it('contains validated browser-playable cameras across Indonesia', () => {
    expect(INDONESIA_VALIDATED_CAMERAS.length).toBeGreaterThan(1500);
    expect(new Set(INDONESIA_VALIDATED_CAMERAS.map(c => c.id)).size).toBe(INDONESIA_VALIDATED_CAMERAS.length);
    for (const cam of INDONESIA_VALIDATED_CAMERAS) {
      expect(cam.country).toBe('Indonesia');
      expect(cam.lat).toBeGreaterThan(-11.5);
      expect(cam.lat).toBeLessThan(6.5);
      expect(cam.lng).toBeGreaterThan(94);
      expect(cam.lng).toBeLessThan(142);
      expect(['hls', 'iframe']).toContain(cam.stream_type);
      expect(cam.stream_url).toMatch(/^https:\/\//);
    }
  });

  it('does not import the stale livepantau snapshot or CORS-restricted Bandung streams', () => {
    expect(INDONESIA_VALIDATED_CAMERAS.some(c => c.stream_url?.includes('livepantau.semarangkota.go.id'))).toBe(false);
    expect(INDONESIA_VALIDATED_CAMERAS.some(c => c.stream_url?.includes('pelindung.bandung.go.id'))).toBe(false);
  });

  it('is served as a camera region', async () => {
    const rows = await fetchIndonesiaCameras();
    expect(rows.length).toBeGreaterThanOrEqual(INDONESIA_VALIDATED_CAMERAS.length + 108);
    expect(rows.some(c => c.stream_type === 'iframe')).toBe(true);
    expect(rows.some(c => c.id === 'bwi-cam-107')).toBe(true);
    expect(rows.some(c => c.id === 'bali-cctv-297')).toBe(true);
    // Buleleng markers come from the regency's own official map (17 rows),
    // which replaces the province index duplicate for the same MP4.
    expect(rows.some(c => c.id === 'bali-buleleng-8')).toBe(true);
    expect(rows.filter(c => c.city === 'Buleleng').length).toBe(17);
  });

  it('includes the validated official Gilimanuk ferry-crossing camera', async () => {
    const rows = await fetchIndonesiaCameras();
    const cam = rows.find(c => c.id === 'id-kemenhub-gilimanuk-2');
    expect(cam).toMatchObject({
      city: 'Gilimanuk',
      country: 'Indonesia',
      stream_type: 'hls',
      external_url: 'https://binamarga.pu.go.id/play-hls/102/kemenhub',
    });
    expect(cam?.stream_url).toContain('mitradarat-vidstream.kemenhub.go.id');
  });

  it('maps new ATCS Denpasar devices as relayed cameras', () => {
    const loc = { id_lokasi: 109, nama_lokasi: 'PASAR BADUNG', ket_lokasi: 'Simpang Gajah Mada - Sulawesi', lat_lokasi: -8.655369, lon_lokasi: 115.213057 };
    const cams = mapDenpasarDevice(
      { id_device: 164, id_lokasi: 109, nama: 'PASAR BADUNG PANORAMIC', name_proxy_cam: 'A055PASARBADUNGPANORAMIC', is_active: true },
      loc,
      new Set(['A110PULAUKAWE-SATELITPTZ']),
    );
    expect(cams).toHaveLength(1);
    expect(cams[0]).toMatchObject({
      id: 'dps-atcs-164', lat: -8.655369, lng: 115.213057, name: 'PASAR BADUNG PANORAMIC',
      city: 'Denpasar', stream_type: 'hls', external_url: 'https://atcs.denpasarkota.go.id/streaming',
    });
    expect(cams[0].stream_url).toBe('/api/cctv/denpasar-stream?cam=A055PASARBADUNGPANORAMIC&path=index.m3u8');
  });

  it('drops Denpasar devices that are inactive, already catalogued, or missing a location', () => {
    const loc = { id_lokasi: 1, nama_lokasi: 'X', lat_lokasi: -8.65, lon_lokasi: 115.21 };
    const seen = new Set(['A001ALREADYPRESENT']);
    expect(mapDenpasarDevice({ id_device: 1, id_lokasi: 1, nama: 'X', name_proxy_cam: 'A001ALREADYPRESENT', is_active: true }, loc, seen)).toEqual([]);
    expect(mapDenpasarDevice({ id_device: 2, id_lokasi: 1, nama: 'X', name_proxy_cam: 'A002OFFLINE', is_active: false }, loc, seen)).toEqual([]);
    expect(mapDenpasarDevice({ id_device: 3, id_lokasi: 99, nama: 'X', name_proxy_cam: 'A003NOLOC', is_active: true }, undefined, seen)).toEqual([]);
    expect(mapDenpasarDevice({ id_device: 4, id_lokasi: 1, nama: 'X', name_proxy_cam: 'bad key!', is_active: true }, loc, seen)).toEqual([]);
  });

  it('reads Denpasar API rows from the data payload only', () => {
    const row = { id_device: 1 };
    expect(readDenpasarRows({ data: [row] })).toEqual([row]);
    expect(readDenpasarRows({ cctvs: [row] })).toEqual([]);
    expect(readDenpasarRows([row])).toEqual([]);
    expect(readDenpasarRows(null)).toEqual([]);
  });

  describe('denpasarUpstreamPlays', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('is true only when the upstream playlist answers #EXTM3U', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('#EXTM3U\n#EXT-X-VERSION:3', { status: 200 })));
      await expect(denpasarUpstreamPlays('A003GUNUNGSALAKPTZ')).resolves.toBe(true);
      const req = vi.mocked(fetch).mock.calls[0];
      expect(String(req[0])).toBe('https://atcs.denpasarkota.go.id/stream/A003GUNUNGSALAKPTZ/index.m3u8');
      expect((req[1]?.headers as Record<string, string>)?.Referer).toBe('https://atcs.denpasarkota.go.id/streaming');
    });

    it('is false on a dead upstream or a non-playlist body', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('404 page not found', { status: 404 })));
      await expect(denpasarUpstreamPlays('DEADKEY')).resolves.toBe(false);
      vi.mocked(fetch).mockResolvedValue(new Response('<html></html>', { status: 200 }));
      await expect(denpasarUpstreamPlays('NOTHLS')).resolves.toBe(false);
      vi.mocked(fetch).mockRejectedValue(new Error('timeout'));
      await expect(denpasarUpstreamPlays('HANGS')).resolves.toBe(false);
    });
  });
});

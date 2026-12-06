import { describe, expect, it } from 'vitest';
import { INDONESIA_VALIDATED_CAMERAS } from './indonesia.generated';
import { fetchIndonesiaCameras } from './indonesia';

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
});

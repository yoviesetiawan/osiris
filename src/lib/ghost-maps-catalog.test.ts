import { describe, expect, it } from 'vitest';
import {
  buildGhostMapsCatalog,
  parseGhostMapsEdition,
  parseGitRefAdvertisement,
  ghostMapsRawUrl,
} from './ghost-maps-catalog';

const SHA = 'a'.repeat(40);

const blob = (path: string, sha = SHA, size = 1024) => ({ path, type: 'blob', sha, size });

describe('parseGhostMapsEdition', () => {
  it('extracts date + edition from S2 file names', () => {
    const r = parseGhostMapsEdition('Iran Kinetic Events October_12_2026_v1.kmz');
    expect(r.dateMs).toBe(Date.UTC(2026, 9, 12));
    expect(r.edition).toBe(1);
  });

  it('undated names get dateMs null and edition 0', () => {
    expect(parseGhostMapsEdition('Yemen FLOT.kmz')).toEqual({ dateMs: null, edition: 0 });
  });

  it('rejects rolled-over dates like September 31', () => {
    expect(parseGhostMapsEdition('X September_31_2026.kmz').dateMs).toBeNull();
  });
});

describe('buildGhostMapsCatalog', () => {
  it('picks the newest dated edition per product', () => {
    const tree = [
      blob('ArcGIS Data for ATAK (KMZs)/Common Intelligence Picture/Master Database/CIP_October_10_2026.kmz'),
      blob('ArcGIS Data for ATAK (KMZs)/Common Intelligence Picture/Master Database/CIP_December_1_2026_Export_1.kmz'),
      blob('Incident Response Products for ATAK (KMZs and Documents)/Yemen2026/Yemen FLOT November_16_2026.kmz'),
    ];
    const rows = buildGhostMapsCatalog(tree);
    const cip = rows.find(r => r.id === 'cip');
    const yemen = rows.find(r => r.id === 'yemen-flot');
    expect(cip?.fileName).toContain('December_1_2026');
    expect(yemen?.fileName).toContain('November_16_2026');
    expect(rows.filter(r => r.id === 'cip')).toHaveLength(1);
  });

  it('newest uncurated dated incident file becomes latest-drop', () => {
    const tree = [
      blob('Incident Response Products for ATAK (KMZs and Documents)/Someplace/Event October_12_2026_v1.kmz'),
      blob('Incident Response Products for ATAK (KMZs and Documents)/0_Archive/Old January_1_2020.kmz'),
    ];
    const rows = buildGhostMapsCatalog(tree);
    const drop = rows.find(r => r.id === 'latest-drop');
    expect(drop?.fileName).toContain('October_12_2026');
  });

  it('skips non-KMZ, non-blob and oversized entries', () => {
    const tree = [
      blob('ArcGIS Data for ATAK (KMZs)/Border Crisis Map/S2Underground_Border_Crisis_Map_June_02_2026_v1.kmz', SHA, 60 * 1024 * 1024),
      { path: 'x.kmz', type: 'tree', sha: SHA },
      blob('not-a-zip.kml'),
    ] as any[];
    expect(buildGhostMapsCatalog(tree)).toHaveLength(0);
  });
});

describe('parseGitRefAdvertisement', () => {
  it('finds the branch head in a pkt-line advertisement', () => {
    const head = 'b'.repeat(40);
    const text = `001e${head} HEAD\0multi_ack\n0042${head} refs/heads/main\n0000`;
    expect(parseGitRefAdvertisement(text)).toBe(head);
  });
});

describe('ghostMapsRawUrl', () => {
  it('pins raw URLs to the commit and escapes path segments', () => {
    const url = ghostMapsRawUrl(SHA, 'ArcGIS Data for ATAK (KMZs)/x y.kmz');
    expect(url).toBe(`https://raw.githubusercontent.com/s2underground/GhostMaps/${SHA}/ArcGIS%20Data%20for%20ATAK%20(KMZs)/x%20y.kmz`);
  });
});

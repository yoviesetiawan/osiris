/**
 * S2 Underground GhostMaps catalog — which KMZ in the public repository is
 * the current edition of each product. Ported from God's Eye View
 * (src/layers/ghostMaps/catalog.js); pure, no I/O, unit-testable.
 */

export const GHOSTMAPS_REPO = Object.freeze({
  owner: 's2underground',
  name: 'GhostMaps',
  branch: 'main',
  url: 'https://github.com/s2underground/GhostMaps',
});

export const GHOSTMAPS_MAX_FILE_BYTES = 50 * 1024 * 1024;

const ARCGIS = 'ArcGIS Data for ATAK (KMZs)/';
const INCIDENTS = 'Incident Response Products for ATAK (KMZs and Documents)/';

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const GHOSTMAPS_PRODUCTS = Object.freeze([
  Object.freeze({
    id: 'cip',
    title: 'Common Intelligence Picture',
    defaultOn: true,
    pattern: new RegExp(`^${escape(ARCGIS)}Common Intelligence Picture/Master Database/[^/]+\\.kmz$`, 'i'),
  }),
  Object.freeze({
    id: 'kinetic-30d',
    title: 'Kinetic Activity (30 days)',
    defaultOn: true,
    pattern: new RegExp(`^${escape(ARCGIS)}Common Intelligence Picture/30-Day Pulls/Kinetic[^/]*\\.kmz$`, 'i'),
  }),
  Object.freeze({
    id: 'border-crisis',
    title: 'Border Crisis Map',
    defaultOn: false,
    pattern: new RegExp(`^${escape(ARCGIS)}Border Crisis Map/S2Underground_Border_Crisis_Map[^/]*\\.kmz$`, 'i'),
  }),
  Object.freeze({
    id: 'iran-cip',
    title: 'Iran Common Intelligence Picture',
    defaultOn: false,
    pattern: new RegExp(`^${escape(INCIDENTS)}Iran[^/]*/Iran Common Intelligence Picture/[^/]+\\.kmz$`, 'i'),
  }),
  Object.freeze({
    id: 'iran-kinetic',
    title: 'Iran Kinetic Events',
    defaultOn: false,
    pattern: new RegExp(`^${escape(INCIDENTS)}Iran[^/]*/Iran Kinetic Events/[^/]+\\.kmz$`, 'i'),
  }),
  Object.freeze({
    id: 'yemen-flot',
    title: 'Yemen FLOT',
    defaultOn: false,
    pattern: new RegExp(`^${escape(INCIDENTS)}Yemen[^/]*/Yemen FLOT[^/]*\\.kmz$`, 'i'),
  }),
]);

export const GHOSTMAPS_LATEST_DROP = Object.freeze({
  id: 'latest-drop',
  title: 'Latest incident drop',
  defaultOn: false,
});

const LATEST_DROP_EXCLUDED = /\/(?:0_Archive|Basedata|Reference Material)(?:\/|$)/i;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE_IN_NAME =
  /(january|february|march|april|may|june|july|august|september|sept|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)[ _-]?(\d{1,2})(?:st|nd|rd|th)?[ ,_-]+(20\d\d)/i;
const EDITION_IN_NAME = /(?:[ _-]export)?[ _-]v?(\d{1,3})$/i;

export function parseGhostMapsEdition(fileName: string): { dateMs: number | null; edition: number } {
  const stem = String(fileName || '').replace(/\.km[lz]$/i, '');
  const match = DATE_IN_NAME.exec(stem);
  let dateMs: number | null = null;
  if (match) {
    const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
    const day = Number(match[2]);
    const year = Number(match[3]);
    const at = Date.UTC(year, month, day);
    if (month >= 0 && new Date(at).getUTCDate() === day) dateMs = at;
  }
  const tail = match ? stem.slice(match.index + match[0].length) : stem;
  const edition = Number(EDITION_IN_NAME.exec(tail)?.[1] ?? 0);
  return { dateMs, edition };
}

interface CatalogCandidate {
  path: string;
  fileName: string;
  version: string;
  size: number;
  dateMs: number | null;
  edition: number;
}

function newer(a: CatalogCandidate, b?: CatalogCandidate | null) {
  if (!b) return true;
  const ad = a.dateMs ?? -Infinity;
  const bd = b.dateMs ?? -Infinity;
  if (ad !== bd) return ad > bd;
  if (a.edition !== b.edition) return a.edition > b.edition;
  return a.path > b.path;
}

export function ghostMapsFileTitle(fileName: string) {
  return String(fileName || '')
    .replace(/\.km[lz]$/i, '')
    .replace(/^S2Underground_/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface GhostMapsCatalogRow extends CatalogCandidate {
  id: string;
  title: string;
  defaultOn: boolean;
  fileTitle: string;
}

export function buildGhostMapsCatalog(
  tree: Array<{ path: string; type: string; sha: string; size?: number }>,
): GhostMapsCatalogRow[] {
  const best = new Map<string, CatalogCandidate>();
  let drop: CatalogCandidate | null = null;
  for (const entry of Array.isArray(tree) ? tree : []) {
    if (entry?.type !== 'blob' || typeof entry.path !== 'string') continue;
    if (!/\.kmz$/i.test(entry.path)) continue;
    if (!/^[0-9a-f]{40}$/.test(entry.sha || '')) continue;
    const size = Number(entry.size);
    if (!Number.isFinite(size) || size <= 0 || size > GHOSTMAPS_MAX_FILE_BYTES) continue;
    const fileName = entry.path.slice(entry.path.lastIndexOf('/') + 1);
    const candidate: CatalogCandidate = {
      path: entry.path,
      fileName,
      version: entry.sha,
      size,
      ...parseGhostMapsEdition(fileName),
    };
    const product = GHOSTMAPS_PRODUCTS.find(({ pattern }) => pattern.test(entry.path));
    if (product) {
      if (newer(candidate, best.get(product.id))) best.set(product.id, candidate);
    } else if (
      entry.path.startsWith(INCIDENTS) &&
      !LATEST_DROP_EXCLUDED.test(`/${entry.path}`) &&
      candidate.dateMs != null &&
      newer(candidate, drop)
    ) {
      drop = candidate;
    }
  }
  const rows: GhostMapsCatalogRow[] = [];
  for (const product of [...GHOSTMAPS_PRODUCTS, GHOSTMAPS_LATEST_DROP]) {
    const file = product === GHOSTMAPS_LATEST_DROP ? drop : best.get(product.id);
    if (!file) continue;
    rows.push({
      id: product.id,
      title: product.title,
      defaultOn: product.defaultOn,
      ...file,
      fileTitle: ghostMapsFileTitle(file.fileName),
    });
  }
  return rows;
}

export function ghostMapsRawUrl(commit: string, path: string) {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${GHOSTMAPS_REPO.owner}/${GHOSTMAPS_REPO.name}/${commit}/${encoded}`;
}

export function parseGitRefAdvertisement(text: string, branch = GHOSTMAPS_REPO.branch): string | null {
  const ref = `refs/heads/${branch}`;
  for (const line of String(text || '').split('\n')) {
    const match = /^[0-9a-f]{4}([0-9a-f]{40}) ([^\0\s]+)/.exec(line);
    if (match && match[2] === ref) return match[1];
  }
  return null;
}

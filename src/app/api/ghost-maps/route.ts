import { NextRequest, NextResponse } from 'next/server';
import { unzipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import { kml } from '@tmcw/togeojson';
import { stealthFetch } from '@/lib/stealthFetch';
import {
  GHOSTMAPS_REPO,
  buildGhostMapsCatalog,
  ghostMapsRawUrl,
  parseGitRefAdvertisement,
} from '@/lib/ghost-maps-catalog';

/**
 * OSIRIS — S2 Underground GhostMaps intel products.
 *
 * Reads the public github.com/s2underground/GhostMaps repository: branch head
 * via git smart-HTTP (no REST quota), recursive tree via the REST API, then
 * downloads each curated KMZ by commit-pinned raw URL, unzips it and parses
 * the KML server-side into GeoJSON.
 *
 *   GET /api/ghost-maps              → all catalog products, flattened
 *   GET /api/ghost-maps?products=…   → subset by product id
 *
 * Response: { commit, products: [{id,title,fileTitle,size,features}],
 *             features: GeoJSON.Feature[] } — each feature carries
 *             {product, productTitle, name, description} + KML style props.
 */

const TREE_API = (sha: string) =>
  `https://api.github.com/repos/${GHOSTMAPS_REPO.owner}/${GHOSTMAPS_REPO.name}/git/trees/${sha}?recursive=1`;
const REF_ADVERT = `${GHOSTMAPS_REPO.url}.git/info/refs?service=git-upload-pack`;

const CACHE_TTL = 30 * 60_000; // new drops land a few times a day
const KMZ_TIMEOUT = 60_000;
const MAX_FEATURES_TOTAL = 30_000;
const MAX_KMZ_BYTES = 50 * 1024 * 1024;

let cache: { key: string; data: any; ts: number } | null = null;
let inFlight = new Map<string, Promise<any>>();

function stripHtml(html: unknown) {
  const raw = typeof html === 'string' ? html
    : html && typeof (html as any).value === 'string' ? (html as any).value
    : html && typeof html === 'object' ? Object.entries(html as Record<string, unknown>).map(([k, v]) => `${k}: ${v}`).join('\n')
    : '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 600);
}

async function readHeadSha() {
  const res = await stealthFetch(REF_ADVERT, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`refs_${res.status}`); }
  const sha = parseGitRefAdvertisement(await res.text());
  if (!sha) throw new Error('head_not_advertised');
  return sha;
}

async function readTree(sha: string) {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await stealthFetch(TREE_API(sha), { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`tree_${res.status}`); }
  const payload = await res.json();
  if (!Array.isArray(payload?.tree)) throw new Error('tree_malformed');
  return payload.tree;
}

function kmzToFeatures(kmz: Uint8Array) {
  const entries = unzipSync(kmz);
  const kmlName = Object.keys(entries).find(n => /(^|\/)doc\.kml$/i.test(n))
    ?? Object.keys(entries).find(n => /\.kml$/i.test(n));
  if (!kmlName) throw new Error('no_kml');
  const xml = new TextDecoder().decode(entries[kmlName]);
  const dom = new DOMParser().parseFromString(xml, 'text/xml');
  const fc: any = kml(dom);
  return Array.isArray(fc?.features) ? fc.features : [];
}

async function build(products?: string[]) {
  const sha = await readHeadSha();
  const tree = await readTree(sha);
  const catalog = buildGhostMapsCatalog(tree);
  const wanted = catalog.filter(r => !products || products.includes(r.id));

  const productsOut: any[] = [];
  const features: any[] = [];
  await Promise.all(wanted.map(async row => {
    try {
      const res = await stealthFetch(ghostMapsRawUrl(sha, row.path), { signal: AbortSignal.timeout(KMZ_TIMEOUT) });
      if (!res.ok) { await res.body?.cancel(); return; }
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_KMZ_BYTES) { await res.body?.cancel(); return; }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > MAX_KMZ_BYTES) return;
      const feats = kmzToFeatures(buf);
      for (const f of feats) {
        if (features.length >= MAX_FEATURES_TOTAL) break;
        if (!f?.geometry) continue;
        f.properties = {
          ...f.properties,
          product: row.id,
          productTitle: row.title,
          name: f.properties?.name ?? row.fileTitle,
          description: f.properties?.description ? stripHtml(f.properties.description) || undefined : undefined,
        };
        features.push(f);
      }
      productsOut.push({ id: row.id, title: row.title, fileTitle: row.fileTitle, file: row.fileName, size: row.size, features: feats.length });
    } catch {
      // one broken KMZ must not sink the catalog
    }
  }));
  return { commit: sha, products: productsOut, features, fetchedAt: Date.now() };
}

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const products = req.nextUrl.searchParams.get('products')?.split(',').map(s => s.trim()).filter(Boolean);
  const key = products?.join(',') ?? '*';
  if (cache && cache.key === key && Date.now() - cache.ts < CACHE_TTL) {
    return NextResponse.json(cache.data, { headers: { 'Cache-Control': 'public, max-age=900' } });
  }
  try {
    let pending = inFlight.get(key);
    if (!pending) {
      pending = build(products).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    const data = await pending;
    cache = { key, data, ts: Date.now() };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'public, max-age=900' } });
  } catch {
    if (cache && cache.key === key) return NextResponse.json({ ...cache.data, stale: true });
    return NextResponse.json({ features: [], products: [], error: 'upstream_unavailable' }, { status: 502 });
  }
}

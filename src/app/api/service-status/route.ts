import { NextResponse } from 'next/server';

/**
 * OSIRIS — Cloud / infrastructure provider health, aggregated.
 *
 * Statuspage.io vendors expose a public /api/v2/summary.json; GCP publishes
 * incidents.json; AWS only offers an RSS channel. One request fans out to all
 * providers and rolls each up to a single indicator.
 *
 *   GET /api/service-status → { providers, degraded, timestamp }
 */

const TTL = 5 * 60_000;
const UA = 'OSIRIS/1.0 (osint dashboard)';

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

const STATUSPAGE: { id: string; name: string; url: string }[] = [
  { id: 'cloudflare', name: 'Cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/summary.json' },
  { id: 'github', name: 'GitHub', url: 'https://www.githubstatus.com/api/v2/summary.json' },
  { id: 'openai', name: 'OpenAI', url: 'https://status.openai.com/api/v2/summary.json' },
  { id: 'vercel', name: 'Vercel', url: 'https://www.vercel-status.com/api/v2/summary.json' },
];

const RANK: Record<string, number> = { none: 0, minor: 1, major: 2, critical: 3, maintenance: 1 };

// HQ positions — jittered so the status dots don't stack on the map.
const HQ: Record<string, [number, number]> = {
  cloudflare: [-122.44, 37.78], github: [-122.35, 37.72], openai: [-122.42, 37.86],
  vercel: [-122.30, 37.81], gcp: [-122.03, 37.37], aws: [-122.33, 47.61],
};

async function statuspage(p: (typeof STATUSPAGE)[number]) {
  const res = await fetch(p.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${p.id} ${res.status}`);
  const d = await res.json();
  const components = (d.components || []).filter((c: any) => c.status !== 'operational');
  return {
    id: p.id, name: p.name, url: d.page?.url || p.url.replace('/api/v2/summary.json', ''),
    indicator: d.status?.indicator || 'none',
    description: d.status?.description || '',
    incidents: (d.incidents || []).slice(0, 5).map((i: any) => ({ name: i.name, status: i.status, impact: i.impact, updated: i.updated_at })),
    components_down: components.slice(0, 10).map((c: any) => ({ name: c.name, status: c.status })),
    updated: d.page?.updated_at || null,
  };
}

async function gcp() {
  const res = await fetch('https://status.cloud.google.com/incidents.json', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`gcp ${res.status}`);
  const items: any[] = await res.json();
  const open = items.filter((i) => !i.end);
  return {
    id: 'gcp', name: 'Google Cloud', url: 'https://status.cloud.google.com/',
    indicator: open.length ? 'minor' : 'none',
    description: open.length ? `${open.length} ongoing incident${open.length > 1 ? 's' : ''}` : 'All Systems Operational',
    incidents: open.slice(0, 5).map((i) => ({ name: i.external_desc || i.service_name || 'Incident', status: 'investigating', impact: i.severity || 'medium', updated: i.modified })),
    components_down: [],
    updated: items[0]?.modified || null,
  };
}

async function aws() {
  const res = await fetch('https://status.aws.amazon.com/rss/all.rss', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`aws ${res.status}`);
  const xml = await res.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const title = (/<title>([\s\S]*?)<\/title>/.exec(m[1])?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const pub = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(m[1])?.[1] || '';
    return { name: title.slice(0, 200), status: 'resolved', impact: 'minor', updated: pub };
  }).filter((i) => i.name && !/service is operating normally/i.test(i.name));
  const recent = items.filter((i) => Date.now() - Date.parse(i.updated) < 72 * 3600_000);
  return {
    id: 'aws', name: 'AWS', url: 'https://status.aws.amazon.com/',
    indicator: recent.length ? 'minor' : 'none',
    description: recent.length ? `${recent.length} recent issue${recent.length > 1 ? 's' : ''} (72h)` : 'All Systems Operational',
    incidents: recent.slice(0, 5),
    components_down: [],
    updated: null,
  };
}

async function build() {
  const jobs = [...STATUSPAGE.map(statuspage), gcp(), aws()];
  const results = await Promise.allSettled(jobs);
  const providers = results
    .map((r, i) => {
      const p = r.status === 'fulfilled'
        ? r.value
        : { id: `p${i}`, name: ['Cloudflare', 'GitHub', 'OpenAI', 'Vercel', 'Google Cloud', 'AWS'][i], url: '', indicator: 'unknown', description: 'status unreachable', incidents: [], components_down: [], updated: null };
      const hq = HQ[p.id];
      return { ...p, lat: hq?.[1] ?? null, lng: hq?.[0] ?? null };
    })
    .sort((a, b) => (RANK[b.indicator] ?? -1) - (RANK[a.indicator] ?? -1));
  return {
    providers,
    degraded: providers.filter((p) => p.indicator !== 'none' && p.indicator !== 'unknown').length,
    timestamp: new Date().toISOString(),
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  if (!inflight) {
    inflight = build()
      .then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
      .catch((e) => { if (stale) return stale; throw e; })
      .finally(() => { inflight = null; });
  }
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

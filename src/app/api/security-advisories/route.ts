import { NextResponse } from 'next/server';
import { isoForCountryName } from '@/lib/country-names';
import { centroidFor } from '@/lib/countryCentroids';

/**
 * OSIRIS — Government travel advisories, rolled up to one marker per country.
 * Primary source: US State Dept Travel Advisories & Alerts RSS (TAsTWs.xml),
 * ~218 items mixing Level 1-4 advisories with security alerts/warnings.
 * Each country's worst current level wins; alerts count separately.
 */

const FEED = 'https://travel.state.gov/_res/rss/TAsTWs.xml';
const TTL = 6 * 60 * 60_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) OSIRIS/1.0';

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

const LEVELS: Record<number, string> = {
  1: 'Exercise Normal Precautions',
  2: 'Exercise Increased Caution',
  3: 'Reconsider Travel',
  4: 'Do Not Travel',
};

const stripHtml = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, '')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

interface Item { country: string; iso: string | null; level: number | null; kind: string; title: string; summary: string; ts: number; url: string | null }

function parseItems(xml: string): Item[] {
  const out: Item[] = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const x = m[1];
    const tag = (t: string) => {
      const g = x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i'));
      return g ? stripHtml(g[1]) : '';
    };
    const title = tag('title');
    const link = tag('link') || null;
    const pub = Date.parse(tag('pubDate'));
    if (!title || Number.isNaN(pub)) continue;
    // "Haiti - Level 4: Do Not Travel" / "Iraq - Travel Warning" / "X - Security Alert"
    const dash = title.indexOf(' - ');
    const country = (dash > 0 ? title.slice(0, dash) : title).trim();
    const rest = dash > 0 ? title.slice(dash + 3) : '';
    const lvl = /Level\s*([1-4])/i.exec(rest);
    const kind = lvl ? 'advisory' : /warning/i.test(rest) ? 'warning' : 'alert';
    const level = lvl ? Number(lvl[1]) : kind === 'warning' ? 4 : null;
    const summary = tag('description').slice(0, 400);
    const iso = isoForCountryName(country);
    out.push({
      country, iso, level, kind,
      title: title.length > 160 ? title.slice(0, 160) + '…' : title,
      summary, ts: pub, url: link,
    });
  }
  return out;
}

async function build() {
  const res = await fetch(FEED, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`state.gov ${res.status}`);
  const items = parseItems(await res.text()).sort((a, b) => b.ts - a.ts).slice(0, 400);

  // Roll up to one dot per country: worst level wins, most recent item on top.
  const byCountry = new Map<string, any>();
  for (const it of items) {
    if (!it.iso) continue;
    const c = centroidFor(it.iso);
    if (!c) continue;
    const cur = byCountry.get(it.iso);
    const latest = !cur || it.ts > cur.latest.ts ? it : cur.latest;
    const entry = {
      iso: it.iso, country: it.country, lat: c[1], lng: c[0],
      level: Math.max(it.level ?? 0, cur?.level ?? 0) || null,
      level_label: null as string | null,
      alerts: (cur?.alerts ?? 0) + (it.kind !== 'advisory' ? 1 : 0),
      latest, // items sorted desc — keep the newest item seen per country
    };
    entry.level_label = entry.level ? LEVELS[entry.level] : null;
    byCountry.set(it.iso, entry);
  }
  const countries = [...byCountry.values()].sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || b.alerts - a.alerts);

  return {
    countries, items: items.slice(0, 120),
    total_items: items.length, countries_count: countries.length,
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

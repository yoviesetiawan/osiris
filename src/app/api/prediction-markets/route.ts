import { NextResponse } from 'next/server';

/**
 * OSIRIS — Polymarket geopolitics prediction markets.
 * Free gamma-api, no key. Fetches top-volume active events and keeps those
 * tagged or titled with geopolitical/military/election themes.
 */

const API = 'https://gamma-api.polymarket.com/events';
const TTL = 10 * 60_000;
const GEOPOLITICAL = /iran|ukraine|russia|china|taiwan|israel|gaza|hamas|nato|korea|syria|yemen|houthi|venezuela|cuba|sanction|strike|missile|war|invasion|ceasefire|election|president|nuclear|military|hormuz|tariff|trade war|cou|soviet|geopolitic/i;

let cache: { data: any; at: number } | null = null;
let stale: any = null;
let inflight: Promise<any> | null = null;

async function build() {
  const res = await fetch(`${API}?limit=100&active=true&order=volume&ascending=false`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Polymarket ${res.status}`);
  const events = (await res.json()) ?? [];
  const markets = events
    .filter((e: any) => {
      const hay = `${e.title} ${(e.tags ?? []).map((t: any) => t.label || '').join(' ')}`;
      return GEOPOLITICAL.test(hay);
    })
    .map((e: any) => {
      const m = (e.markets ?? [])[0];
      // Polymarket sends these as JSON strings, but a malformed or already-
      // decoded field must not take the whole route down with it.
      const parseArr = (v: unknown): any[] => {
        if (Array.isArray(v)) return v;
        if (typeof v !== 'string') return [];
        try { const d = JSON.parse(v); return Array.isArray(d) ? d : []; } catch { return []; }
      };
      const prices = parseArr(m?.outcomePrices);
      const outcomes = parseArr(m?.outcomes);
      return {
        id: `pm-${e.id}`,
        title: e.title,
        slug: e.slug,
        url: `https://polymarket.com/event/${e.slug}`,
        volume: e.volume ?? 0,
        volume1wk: e.volume1wk ?? null,
        end_date: e.endDate ?? null,
        image: e.icon || e.image || null,
        outcomes,
        prices: prices.map((p: string) => Number(p)).filter(Number.isFinite),
        top_outcome: outcomes[0] && prices[0] != null ? `${outcomes[0]} ${(Number(prices[0]) * 100).toFixed(0)}%` : null,
        tags: (e.tags ?? []).map((t: any) => t.label).filter(Boolean).slice(0, 4),
      };
    })
    .sort((a: any, b: any) => (b.volume1wk ?? b.volume) - (a.volume1wk ?? a.volume))
    .slice(0, 25);
  return { markets, total: markets.length, timestamp: new Date().toISOString() };
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) return NextResponse.json(cache.data);
  inflight ??= build().then((d) => { cache = { data: d, at: Date.now() }; stale = d; return d; })
    .catch((e) => {
      if (stale) return stale;
      throw e;
    }).finally(() => { inflight = null; });
  try {
    return NextResponse.json(await inflight);
  } catch (e: any) {
    return NextResponse.json({ error: 'upstream', detail: e?.message }, { status: 502 });
  }
}

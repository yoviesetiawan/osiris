'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { toWarning, type WarningAlert } from './LiveAlerts';

/**
 * Breaking News Banner — a slim ticker pinned under the header that rotates
 * through the gravest items already flowing into the dashboard:
 *   · official warnings (NOAA/NWS, GDACS, EONET) at high/medium severity
 *   · earthquakes M6+ in the last 48h
 *   · wire/Telegram reports the pipeline flagged BREAKING in the last 24h
 * Clicking an item flies the map to it; the strip hides itself when nothing
 * qualifies and can be dismissed until the item set changes.
 */

type Level = 'critical' | 'high' | 'medium';

interface BannerItem {
  id: string;
  ts: number;
  title: string;
  sub: string;
  url: string | null;
  lat: number | null;
  lng: number | null;
  level: Level;
}

interface Props {
  data: { news?: unknown[]; earthquakes?: unknown[]; weather_events?: unknown[] };
  onLocate: (lat: number, lng: number, options?: { zoom?: number; alertId?: string }) => void;
}

const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const LEVEL_COLOR: Record<Level, string> = {
  critical: '#FF453A',
  high: '#FF9F43',
  medium: '#FFD60A',
};

const ROTATE_MS = 9000;

const timeAgo = (ts: number) => {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

function quakeItems(raw: unknown[] | undefined, now: number): BannerItem[] {
  const out: BannerItem[] = [];
  for (const q of raw ?? []) {
    const e = rec(q);
    const mag = num(e.magnitude);
    const ts = num(e.time);
    const lat = num(e.lat);
    const lng = num(e.lng);
    if (mag == null || mag < 6 || ts == null || lat == null || lng == null) continue;
    if (now - ts > 48 * 3600_000) continue;
    const place = str(e.place) ?? 'unknown location';
    out.push({
      id: `quake-${str(e.id) ?? `${lat},${lng},${ts}`}`,
      ts, title: `M${mag.toFixed(1)} earthquake — ${place}`,
      sub: [str(e.depth) != null ? `${Math.round(num(e.depth)!)}km deep` : null, timeAgo(ts)]
        .filter(Boolean).join(' · '),
      url: str(e.url), lat, lng,
      level: mag >= 7 ? 'critical' : 'high',
    });
  }
  return out;
}

function warningItems(raw: unknown[] | undefined, now: number): BannerItem[] {
  const out: BannerItem[] = [];
  for (const w of raw ?? []) {
    const a: WarningAlert | null = toWarning(w);
    if (!a || (a.severity !== 'high' && a.severity !== 'medium')) continue;
    if (a.expires != null && a.expires < now) continue;
    if (a.ts && now - a.ts > 72 * 3600_000) continue;
    out.push({
      id: `warn-${a.id}`, ts: a.ts,
      title: `${a.type} — ${a.area ?? a.title}`,
      sub: [a.provider, a.expires ? `expires ${timeAgo(a.expires).replace(' ago', ' left')}` : timeAgo(a.ts)]
        .filter(Boolean).join(' · '),
      url: a.url, lat: a.lat, lng: a.lng,
      level: a.severity === 'high' ? 'critical' : 'high',
    });
  }
  return out;
}

function newsItems(raw: unknown[] | undefined, now: number): BannerItem[] {
  const out: BannerItem[] = [];
  for (const n of raw ?? []) {
    const a = rec(n);
    if (!a.flag) continue;
    const coords = a.coords;
    if (!Array.isArray(coords) || typeof coords[0] !== 'number' || typeof coords[1] !== 'number') continue;
    const title = str(a.title) ?? str(a.headline);
    if (!title) continue;
    const tsRaw = str(a.published) ?? str(a.publishedAt);
    const ts = tsRaw ? Date.parse(tsRaw) : (num(a.ts) ?? num(a.time) ?? 0);
    if (ts && now - ts > 24 * 3600_000) continue;
    out.push({
      id: `news-${str(a.id) ?? title.slice(0, 40)}`,
      ts: ts || now,
      title: title.length > 110 ? title.slice(0, 110) + '…' : title,
      sub: [str(a.source_name) ?? str(a.source), ts ? timeAgo(ts) : null].filter(Boolean).join(' · '),
      url: str(a.link), lat: coords[0], lng: coords[1], level: 'high',
    });
  }
  return out;
}

export default function BreakingNewsBanner({ data, onLocate }: Props) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);

  const items = useMemo(() => {
    const now = Date.now();
    const all = [...quakeItems(data.earthquakes, now), ...warningItems(data.weather_events, now), ...newsItems(data.news, now)];
    const rank: Record<Level, number> = { critical: 0, high: 1, medium: 2 };
    return all.sort((a, b) => rank[a.level] - rank[b.level] || b.ts - a.ts).slice(0, 12);
  }, [data.earthquakes, data.weather_events, data.news]);

  const sig = items.map((i) => i.id).join('|');
  const visible = items.length > 0 && sig !== dismissedSig;

  useEffect(() => { setIndex(0); }, [sig]);
  useEffect(() => {
    if (!visible || paused || items.length < 2) return;
    const t = setInterval(() => setIndex((i) => (i + 1) % items.length), ROTATE_MS);
    return () => clearInterval(t);
  }, [visible, paused, items.length]);

  if (!visible) return null;
  const item = items[index % items.length];
  const color = LEVEL_COLOR[item.level];

  return (
    <div
      className="fixed top-12 md:top-[60px] left-1/2 -translate-x-1/2 z-[450] w-[min(94vw,560px)] pointer-events-auto"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div
        className="relative overflow-hidden rounded-xl backdrop-blur-xl"
        style={{
          background: 'rgba(9,11,15,0.88)',
          border: '1px solid rgba(255,255,255,0.08)',
          boxShadow: `0 8px 32px rgba(0,0,0,0.55), 0 0 0 1px rgba(0,0,0,0.4), 0 1px 0 rgba(255,255,255,0.04) inset`,
        }}
      >
        {/* severity rail */}
        <span
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{ background: `linear-gradient(180deg, ${color}, ${color}55)`, boxShadow: `0 0 12px ${color}66` }}
        />

        <div className="pl-4 pr-2.5 pt-2 pb-2">
          {/* top row: severity chip + actions */}
          <div className="flex items-center justify-between gap-2">
            <span
              className="flex items-center gap-1.5 rounded-md px-1.5 py-[3px] text-[8.5px] font-mono font-bold tracking-[0.2em]"
              style={{ color, background: `${color}1A`, border: `1px solid ${color}40` }}
            >
              <span className="relative flex h-1.5 w-1.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-60" style={{ background: color }} />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5" style={{ background: color }} />
              </span>
              BREAKING
            </span>
            <div className="flex items-center gap-0.5 flex-shrink-0">
              {item.url && (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="rounded-md p-1 text-white/35 hover:text-white/90 hover:bg-white/[0.07] transition-colors"
                  title="Open source"
                >
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                </a>
              )}
              <button
                type="button"
                onClick={() => setDismissedSig(sig)}
                className="rounded-md p-1 text-white/35 hover:text-white/90 hover:bg-white/[0.07] transition-colors"
                title="Dismiss until new breaking items"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* title + meta — one click target flies the map */}
          <button
            type="button"
            onClick={() => item.lat != null && item.lng != null && onLocate(item.lat, item.lng, { zoom: 6 })}
            className="w-full min-w-0 text-left group mt-1"
            title={item.lat != null ? 'Fly to location' : undefined}
          >
            <div className="flex items-baseline gap-1 min-w-0">
              <span className="text-[12px] font-medium leading-snug text-white/90 truncate group-hover:text-white transition-colors">
                {item.title}
              </span>
              {item.lat != null && <ChevronRight className="w-3 h-3 self-center text-white/30 group-hover:text-white/70 transition-colors flex-shrink-0" />}
            </div>
            <div className="text-[9px] font-mono text-white/40 truncate mt-0.5 tracking-wide">{item.sub}</div>
          </button>
        </div>

        {/* footer: pager dots + progress */}
        <div className="relative flex items-center justify-center pb-[5px] pt-[2px]">
          {items.length > 1 && (
            <div className="flex items-center gap-[5px]">
              {items.map((it, i) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={`Item ${i + 1}`}
                  className="rounded-full transition-all duration-300"
                  style={{
                    width: i === index % items.length ? 14 : 4,
                    height: 4,
                    background: i === index % items.length ? color : 'rgba(255,255,255,0.18)',
                  }}
                />
              ))}
            </div>
          )}
          {/* rotation progress — hairline along the bottom edge */}
          <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/[0.04]">
            <span
              key={item.id}
              className="block h-full origin-left"
              style={{
                background: `linear-gradient(90deg, ${color}66, ${color})`,
                animation: paused || items.length < 2 ? 'none' : `banner-progress ${ROTATE_MS}ms linear forwards`,
                transform: paused || items.length < 2 ? 'scaleX(0)' : undefined,
              }}
            />
          </span>
        </div>
      </div>
    </div>
  );
}

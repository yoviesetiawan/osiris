'use client';

import { useEffect, useRef, useState } from 'react';
import { Play, Pause, X, Clock, Radio } from 'lucide-react';

/**
 * TimeScrubber — scrubs point layers through time.
 * `value` is the cutoff in ms; `null` means live (nothing hidden).
 * Collapsed it is a small clock chip; open it is a play/pause + slider bar.
 */
export default function TimeScrubber({ bounds, value, onChange }: {
  bounds: { min: number; max: number } | null;
  value: number | null;
  onChange: (t: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const posRef = useRef(value ?? bounds?.max ?? Date.now());
  posRef.current = value ?? posRef.current;

  useEffect(() => {
    if (!playing || !bounds) return;
    const span = bounds.max - bounds.min;
    const step = Math.max(span / 120, 60_000);
    const iv = setInterval(() => {
      posRef.current = Math.min(posRef.current + step, bounds.max);
      onChange(posRef.current);
      if (posRef.current >= bounds.max) setPlaying(false);
    }, 200);
    return () => clearInterval(iv);
  }, [playing, bounds, onChange]);

  const close = () => { setPlaying(false); onChange(null); setOpen(false); };

  if (!bounds) return null;

  if (!open) {
    return (
      <button
        onClick={() => { setOpen(true); onChange(posRef.current > bounds.max ? bounds.max : posRef.current); }}
        className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-black/80 backdrop-blur-sm border border-white/10 hover:border-[#00E5FF]/50 transition-colors group"
        title="Time playback — scrub the map through time"
      >
        <Clock className="w-3.5 h-3.5 text-[#00E5FF]" />
        <span className="text-[9px] font-mono tracking-widest text-white/70 group-hover:text-white">TIME</span>
      </button>
    );
  }

  const cur = value ?? bounds.max;
  const fmt = (t: number) => {
    const d = new Date(t);
    return d.toUTCString().slice(5, 22).toUpperCase();
  };

  return (
    <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 px-3 py-2 rounded-full bg-black/85 backdrop-blur-sm border border-white/10 shadow-2xl">
      <button
        onClick={() => { if (!playing && cur >= bounds.max) { posRef.current = bounds.min; onChange(bounds.min); } setPlaying(p => !p); }}
        className="w-6 h-6 rounded-full flex items-center justify-center bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 transition-colors"
        title={playing ? 'Pause' : 'Play'}
      >
        {playing ? <Pause className="w-3 h-3 text-[#00E5FF]" /> : <Play className="w-3 h-3 text-[#00E5FF] ml-px" />}
      </button>

      <input
        type="range"
        min={bounds.min}
        max={bounds.max}
        step={Math.max((bounds.max - bounds.min) / 480, 1)}
        value={cur}
        onChange={e => { setPlaying(false); const t = Number(e.target.value); posRef.current = t; onChange(t); }}
        className="w-56 h-1 accent-[#00E5FF] cursor-pointer"
        aria-label="Time position"
      />

      <span className="text-[9px] font-mono tracking-wider text-white/80 whitespace-nowrap w-[110px] text-center">{fmt(cur)}</span>

      <button
        onClick={() => { setPlaying(false); onChange(null); }}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono tracking-widest transition-colors ${value === null ? 'text-[#00FF88] bg-[#00FF88]/10' : 'text-white/40 hover:text-white/80'}`}
        title="Return to live"
      >
        <Radio className="w-2.5 h-2.5" />LIVE
      </button>

      <button onClick={close} className="text-white/40 hover:text-white transition-colors" title="Close time playback">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

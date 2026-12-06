'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Crosshair, X } from 'lucide-react';
import type { AlertHit } from '@/lib/alert-rules';

/* ═══════════════════════════════════════════════════════════════
   OSIRIS — Alert toasts
   A watch rule tripped: a card slides in top-right with what and where.
   Click flies the map to it; the card dismisses itself after a beat.
   ═══════════════════════════════════════════════════════════════ */

const LIFETIME = 9000;
const MAX_VISIBLE = 4;

export default function AlertToasts({ hits, onView, onDismiss }: {
  hits: AlertHit[];
  onView: (hit: AlertHit) => void;
  onDismiss: (key: string) => void;
}) {
  const visible = hits.slice(-MAX_VISIBLE);
  return (
    <div className="fixed top-[92px] right-4 z-[960] flex flex-col gap-2 w-[min(320px,calc(100vw-32px))] pointer-events-none">
      <AnimatePresence initial={false}>
        {visible.map((h) => (
          <ToastCard key={h.key} hit={h} onView={onView} onDismiss={onDismiss} />
        ))}
      </AnimatePresence>
    </div>
  );
}

function ToastCard({ hit, onView, onDismiss }: { hit: AlertHit; onView: (h: AlertHit) => void; onDismiss: (key: string) => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLeaving(true), LIFETIME);
    return () => clearTimeout(t);
  }, []);

  return (
    <motion.button
      layout
      initial={{ opacity: 0, x: 60, scale: 0.96 }}
      animate={{ opacity: leaving ? 0 : 1, x: leaving ? 60 : 0, scale: 1 }}
      exit={{ opacity: 0, x: 60 }}
      transition={{ duration: 0.22 }}
      onAnimationComplete={() => { if (leaving) onDismiss(hit.key); }}
      onClick={() => onView(hit)}
      className="pointer-events-auto text-left w-full rounded-lg border border-[var(--border-primary)] shadow-[0_14px_40px_rgba(0,0,0,0.65)] overflow-hidden"
      style={{ background: 'rgba(12,14,26,0.94)', backdropFilter: 'blur(12px)' }}
    >
      <div className="h-0.5 w-full" style={{ background: 'linear-gradient(90deg, rgba(var(--gold-rgb),0.9), rgba(255,90,80,0.75))' }} />
      <div className="flex items-start gap-2.5 px-3 pt-2.5 pb-2">
        <span className="mt-0.5 w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0 border border-[rgba(255,90,80,0.4)] bg-[rgba(255,90,80,0.08)]">
          <AlertTriangle className="w-3.5 h-3.5 text-[#ff8a70]" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-[9.5px] font-mono tracking-[0.16em] uppercase text-[#ff8a70]">{hit.rule.label}</span>
          <span className="block text-[12.5px] font-medium leading-snug text-[var(--text-heading)] truncate">{hit.name}</span>
          {hit.detail && <span className="block text-[10.5px] text-[var(--text-muted)] truncate">{hit.detail}</span>}
        </span>
        <span className="flex flex-col items-end gap-1 flex-shrink-0">
          <span
            role="button" aria-label="Dismiss"
            onClick={(e) => { e.stopPropagation(); onDismiss(hit.key); }}
            className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-white/[0.07] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </span>
          {hit.lat != null && (
            <span className="flex items-center gap-1 text-[9px] font-mono tracking-[0.14em] text-[var(--gold-primary)]">
              <Crosshair className="w-3 h-3" /> VIEW
            </span>
          )}
        </span>
      </div>
    </motion.button>
  );
}

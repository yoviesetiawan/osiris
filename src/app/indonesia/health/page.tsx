import { ensurePlatformDb } from '@/lib/indonesia/node-driver';
import { endpointHealth } from '@/lib/indonesia/health';

export const dynamic = 'force-dynamic';

/**
 * Validation dashboard — the live connectivity status of every inventoried
 * endpoint: current status, response time, uptime ratio from check history,
 * TLS expiry, and last error. Server-rendered; no client JS.
 */
export default function HealthDashboard() {
  let rows: ReturnType<typeof endpointHealth> = [];
  let error: string | null = null;
  try {
    rows = endpointHealth(ensurePlatformDb());
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

  const statusColor = (s: string) =>
    s === 'ONLINE' ? '#4ade80'
    : s === 'DEGRADED' ? '#facc15'
    : s === 'UNKNOWN' ? '#9ca3af'
    : '#f87171';

  return (
    <main style={{ background: '#0a0a0a', color: '#e5e5e5', minHeight: '100vh', padding: '2rem', fontFamily: 'ui-monospace, monospace' }}>
      <h1 style={{ fontSize: '1.1rem', letterSpacing: '0.15em', marginBottom: '0.5rem' }}>
        CCTV INDONESIA — ENDPOINT VALIDATION
      </h1>
      <p style={{ color: '#9ca3af', fontSize: '0.75rem', marginBottom: '1.5rem' }}>
        {error ? `database unavailable: ${error}` : `${rows.length} endpoints · ${Object.entries(byStatus).map(([k, v]) => `${k} ${v}`).join(' · ') || 'no checks yet'}`}
      </p>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.7rem' }}>
        <thead>
          <tr style={{ textAlign: 'left', color: '#9ca3af', borderBottom: '1px solid #333' }}>
            {['SOURCE', 'STATUS', 'HTTP', 'MS', 'UPTIME', 'TLS', 'CHECKS', 'LAST ERROR / URL'].map(h => (
              <th key={h} style={{ padding: '0.4rem 0.6rem', fontWeight: 400, letterSpacing: '0.1em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.endpointId} style={{ borderBottom: '1px solid #1a1a1a' }}>
              <td style={{ padding: '0.35rem 0.6rem' }}>{r.sourceId}</td>
              <td style={{ padding: '0.35rem 0.6rem', color: statusColor(r.status) }}>{r.status}</td>
              <td style={{ padding: '0.35rem 0.6rem' }}>{r.httpStatus ?? '—'}</td>
              <td style={{ padding: '0.35rem 0.6rem' }}>{r.responseMs ?? '—'}</td>
              <td style={{ padding: '0.35rem 0.6rem' }}>
                {r.uptimeRatio !== null ? `${Math.round(r.uptimeRatio * 100)}%` : '—'}
              </td>
              <td style={{ padding: '0.35rem 0.6rem', color: r.tlsDaysRemaining !== null && r.tlsDaysRemaining < 14 ? '#f87171' : undefined }}>
                {r.tlsDaysRemaining !== null ? `${r.tlsDaysRemaining}d` : '—'}
              </td>
              <td style={{ padding: '0.35rem 0.6rem' }}>{r.checksTotal}</td>
              <td style={{ padding: '0.35rem 0.6rem', color: '#6b7280', maxWidth: '30rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {r.lastError ?? r.url}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}

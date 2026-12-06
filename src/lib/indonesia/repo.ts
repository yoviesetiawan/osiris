/**
 * Read-side repository for the CCTV Indonesia platform database.
 */
import type { PlatformDatabase } from './db';
import type { ProbeResult } from '../indonesia-sources';

export interface SourceRow {
  id: string;
  name: string;
  organization: string | null;
  province: string | null;
  city: string | null;
  official_website: string | null;
  access_class: string;
  access_description: string;
  confidence: string;
  discovered_at: string;
  verification_status: string;
  notes: string | null;
  endpoints: { url: string; kind: string; verified_status: string }[];
}

export function listSources(db: PlatformDatabase): SourceRow[] {
  const rows = db.prepare(`
    SELECT s.id, s.name, s.confidence, s.discovered_at, s.verification_status, s.notes,
           s.official_website,
           ac.id AS access_class, ac.description AS access_description,
           o.name AS organization, p.name AS province, c.name AS city
    FROM cctv_sources s
    JOIN access_classifications ac ON ac.id = s.access_class_id
    LEFT JOIN organizations o ON o.id = s.organization_id
    LEFT JOIN provinces p ON p.id = s.province_id
    LEFT JOIN cities c ON c.id = s.city_id
    ORDER BY s.id
  `).all() as Omit<SourceRow, 'endpoints'>[];
  const epStmt = db.prepare(
    'SELECT url, kind, verified_status FROM api_endpoints WHERE source_id = ? ORDER BY id',
  );
  return rows.map(r => ({
    ...r,
    endpoints: epStmt.all(r.id) as SourceRow['endpoints'],
  }));
}

export interface PlatformStats {
  sources: number;
  byAccess: Record<string, number>;
  verifiedPublicSources: number;
  provincesCovered: string[];
  regions: { provinces: number; cities: number; districts: number };
  endpoints: number;
  organizations: number;
}

export function platformStats(db: PlatformDatabase): PlatformStats {
  const byAccess = Object.fromEntries(
    (db.prepare('SELECT id FROM access_classifications ORDER BY id').all() as { id: string }[])
      .map(r => [r.id, 0]),
  );
  for (const row of db.prepare(
    `SELECT ac.id AS cls, COUNT(*) AS n FROM cctv_sources s
     JOIN access_classifications ac ON ac.id = s.access_class_id GROUP BY ac.id`,
  ).all() as { cls: string; n: number }[]) {
    byAccess[row.cls] = row.n;
  }
  const provincesCovered = (db.prepare(`
    SELECT DISTINCT p.name FROM cctv_sources s
    JOIN provinces p ON p.id = s.province_id
    WHERE s.access_class_id IN ('PUBLIC_VERIFIED','AUTHORIZED_VERIFIED')
    ORDER BY p.name
  `).all() as { name: string }[]).map(r => r.name);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return {
    sources: count('SELECT COUNT(*) AS n FROM cctv_sources'),
    byAccess,
    verifiedPublicSources: (byAccess.PUBLIC_VERIFIED ?? 0) + (byAccess.AUTHORIZED_VERIFIED ?? 0),
    provincesCovered,
    regions: {
      provinces: count('SELECT COUNT(*) AS n FROM provinces'),
      cities: count('SELECT COUNT(*) AS n FROM cities'),
      districts: count('SELECT COUNT(*) AS n FROM districts'),
    },
    endpoints: count('SELECT COUNT(*) AS n FROM api_endpoints'),
    organizations: count('SELECT COUNT(*) AS n FROM organizations'),
  };
}

/**
 * Persist a probe outcome: appends a verification_logs row, marks the
 * source's verification_status, and updates the matching index endpoint.
 * Never called for skipped-policy results — those are not verifications.
 */
export function recordVerification(db: PlatformDatabase, sourceId: string, result: ProbeResult): void {
  if (result.outcome === 'skipped-policy' || result.outcome === 'no-index-url') return;
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO verification_logs (source_id, outcome, http_status, detail)
       VALUES (?, ?, ?, ?)`,
    ).run(sourceId, result.outcome, result.httpStatus ?? null, result.error ?? result.contentType ?? null);
    db.prepare('UPDATE cctv_sources SET verification_status = ?, updated_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id = ?')
      .run(result.outcome, sourceId);
    db.prepare(
      `UPDATE api_endpoints SET verified_status = ?, last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE source_id = ? AND kind = 'index'`,
    ).run(result.outcome, sourceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * CCTV Indonesia platform — runtime-neutral SQLite foundation.
 *
 * The migration helpers in this module accept the small structural database
 * surface shared by Node's `node:sqlite` and Bun's `bun:sqlite`. Runtime
 * specific opening/caching lives in node-driver.ts (Next.js server, tests)
 * and bun-driver.ts (repository CLI tooling), so each module graph only loads
 * the SQLite builtin that runtime actually supports.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const MIGRATIONS_DIR = join(process.cwd(), 'migrations');
export const REGIONS_FILE = join(process.cwd(), 'data', 'indonesia-regions.json');

export interface PlatformStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

export interface PlatformDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): PlatformStatement;
  close(): void;
}

export function defaultDbPath(): string {
  return process.env.OSIRIS_CCTV_DB ?? join(process.cwd(), 'data', 'indonesia-cctv.db');
}

/** Apply every migrations/*.sql not yet recorded in _migrations. */
export function migrateDatabase(db: PlatformDatabase, dir: string = MIGRATIONS_DIR): string[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
  );
  const applied = new Set(
    (db.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map(r => r.name),
  );
  const newlyApplied: string[] = [];
  if (!existsSync(dir)) return newlyApplied;
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
        .run(file, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    newlyApplied.push(file);
  }
  return newlyApplied;
}

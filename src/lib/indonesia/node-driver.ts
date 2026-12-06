/**
 * Node SQLite driver for the Next.js server and vitest. Kept separate from
 * the runtime-neutral migration helpers so Bun-only tooling never parses the
 * `node:sqlite` builtin and Next never parses Bun's builtin.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultDbPath, migrateDatabase, type PlatformDatabase } from './db';

export function openDatabase(path: string = defaultDbPath()): PlatformDatabase {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  return new DatabaseSync(path);
}

let cached: PlatformDatabase | undefined;

/**
 * Process-wide database handle: opens (or reuses) the configured SQLite file
 * and applies pending migrations. Seeding is a separate explicit step — see
 * seed.ts and tools/migrate-indonesia-db.ts — so read paths never pay for it.
 */
export function ensurePlatformDb(path?: string): PlatformDatabase {
  if (!cached) {
    cached = openDatabase(path);
    migrateDatabase(cached);
  }
  return cached;
}

/** Test hook: drop the cached handle so a fresh path can be opened. */
export function resetPlatformDb(): void {
  cached?.close();
  cached = undefined;
}

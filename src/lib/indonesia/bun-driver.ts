/**
 * Bun SQLite driver for repository tooling. This file is intentionally only
 * imported by bun-run scripts; the Next.js server uses node-driver.ts.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultDbPath, type PlatformDatabase } from './db';

export function openDatabase(path: string = defaultDbPath()): PlatformDatabase {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  return new Database(path) as unknown as PlatformDatabase;
}

#!/usr/bin/env bun
/**
 * Build/refresh the CCTV Indonesia platform database.
 *
 *   bun tools/migrate-indonesia-db.ts [--db path] [--verify-report runs/file.json] [--fresh]
 *
 * Applies migrations/*.sql, seeds the emsifa wilayah hierarchy and the
 * access-classified source registry, then prints platform stats. All steps
 * are idempotent — safe to re-run on every deploy.
 *
 * Runs under Bun via bun:sqlite; the same database modules run on the Next.js
 * server through node:sqlite. Requires no native dependency in either runtime.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { openDatabase } from '../src/lib/indonesia/bun-driver';
import { migrateDatabase, defaultDbPath } from '../src/lib/indonesia/db';
import { seedRegions, syncSourceRegistry } from '../src/lib/indonesia/seed';
import { platformStats, recordVerification } from '../src/lib/indonesia/repo';
import type { ProbeResult } from '../src/lib/indonesia-sources';

const args = process.argv.slice(2);
const dbFlag = args.indexOf('--db');
const reportFlag = args.indexOf('--verify-report');
const dbPath = dbFlag >= 0 ? args[dbFlag + 1] : defaultDbPath();
const reportPath = reportFlag >= 0 ? args[reportFlag + 1] : 'runs/indonesia-sources-latest.json';

if (args.includes('--fresh') && dbPath !== ':memory:') {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) rmSync(p);
  }
  console.log(`removed existing database: ${dbPath}`);
}

const db = openDatabase(dbPath);
const applied = migrateDatabase(db);
console.log(applied.length ? `migrations applied: ${applied.join(', ')}` : 'migrations: up to date');

const regions = seedRegions(db);
console.log(`regions: ${regions.provinces} provinces, ${regions.cities} cities, ${regions.districts} districts` +
  (regions.skipped ? ` (${regions.skipped})` : ''));

const sources = syncSourceRegistry(db);
console.log(`sources: ${sources.sources} synced, ${sources.endpoints} endpoints, ${sources.evidence} evidence, ${sources.organizations} organizations`);

if (existsSync(reportPath)) {
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { probes?: ProbeResult[] };
  let recorded = 0;
  for (const p of report.probes ?? []) {
    recordVerification(db, p.id, p);
    recorded++;
  }
  console.log(`verification logs: ${recorded} from ${reportPath}`);
} else {
  console.log(`no probe report at ${reportPath} — verification logs untouched`);
}

const stats = platformStats(db);
console.log('─'.repeat(60));
console.log(`db: ${dbPath}`);
console.log(`sources=${stats.sources} verifiedPublic=${stats.verifiedPublicSources} endpoints=${stats.endpoints} organizations=${stats.organizations}`);
console.log(`regions: ${stats.regions.provinces} provinces / ${stats.regions.cities} cities / ${stats.regions.districts} districts`);
console.log(`byAccess=${JSON.stringify(stats.byAccess)}`);
console.log(`provincesCovered=${stats.provincesCovered.join(', ')}`);
db.close();

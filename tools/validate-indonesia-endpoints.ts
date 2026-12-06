#!/usr/bin/env bun
/**
 * Phase 5 connectivity validation CLI.
 *
 *   bun tools/validate-indonesia-endpoints.ts [--out runs/file.json] [--fast]
 *
 * Validates every policy-testable endpoint (DNS, TLS, HTTP, timing, content
 * type, structure, auth, rate-limit), appends results to the health history,
 * updates current health status, prints the status table, and writes a JSON
 * report. --fast shortens timeouts for smoke runs.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/indonesia/bun-driver';
import { migrateDatabase, defaultDbPath } from '../src/lib/indonesia/db';
import { seedRegions, syncSourceRegistry } from '../src/lib/indonesia/seed';
import { runValidation, endpointHealth } from '../src/lib/indonesia/health';

const args = process.argv.slice(2);
const fast = args.includes('--fast');
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : join('runs', 'indonesia-health-latest.json');

const db = openDatabase(process.env.OSIRIS_CCTV_DB ?? defaultDbPath());
const migrations = migrateDatabase(db);
if (migrations.length) console.log(`migrations applied: ${migrations.join(', ')}`);
seedRegions(db);
syncSourceRegistry(db);

console.log('CCTV Indonesia — connectivity validation (Phase 5)');
console.log('─'.repeat(100));

const summary = await runValidation(db, { timeoutMs: fast ? 5_000 : 12_000 });

for (const r of summary.results.sort((a, b) => a.sourceId.localeCompare(b.sourceId))) {
  const ms = r.responseMs !== undefined ? `${r.responseMs}ms` : '-';
  const tls = r.tls?.daysRemaining !== undefined ? `tls:${r.tls.daysRemaining}d` : 'tls:-';
  console.log(
    `${r.sourceId.padEnd(30)} ${r.status.padEnd(16)} ${String(r.httpStatus ?? '-').padEnd(5)} ` +
      `${ms.padEnd(8)} ${tls.padEnd(9)} att:${r.attempts} ${r.url.slice(0, 44)}`,
  );
}
console.log('─'.repeat(100));
console.log(
  `tested=${summary.tested} skipped-policy=${summary.skippedPolicy} retries=${summary.retries}`,
);
console.log(`byStatus=${JSON.stringify(summary.byStatus)}`);

const health = endpointHealth(db);
const online = health.filter(h => h.status === 'ONLINE').length;
console.log(`current health: ${online}/${health.length} endpoints ONLINE`);

mkdirSync(join(outPath, '..'), { recursive: true });
writeFileSync(
  outPath,
  JSON.stringify({ generatedAt: new Date().toISOString(), summary, health }, null, 2),
);
console.log(`report: ${outPath}`);
db.close();
process.exit(0);

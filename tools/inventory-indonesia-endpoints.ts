#!/usr/bin/env bun
/**
 * Run the Phase 3 endpoint inventory against the CCTV Indonesia platform DB.
 *
 *   bun tools/inventory-indonesia-endpoints.ts [--no-probe] [--out runs/file.json]
 *
 * Migrates + seeds the database, classifies every recorded endpoint, inspects
 * the policy-inspectable ones live (unless --no-probe), writes evidence rows,
 * prints a per-endpoint table and summary, and persists a JSON report.
 * RESTRICTED / EXPOSED_UNVERIFIED / INACTIVE endpoints are classified from
 * stored metadata only — never contacted.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/indonesia/bun-driver';
import { migrateDatabase, defaultDbPath } from '../src/lib/indonesia/db';
import { seedRegions, syncSourceRegistry } from '../src/lib/indonesia/seed';
import { inventoryEndpoints, listEndpointInventory } from '../src/lib/indonesia/endpoints';

const args = process.argv.slice(2);
const noProbe = args.includes('--no-probe');
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : join('runs', 'indonesia-endpoints-latest.json');

const db = openDatabase(process.env.OSIRIS_CCTV_DB ?? defaultDbPath());
const migrations = migrateDatabase(db);
if (migrations.length) console.log(`migrations applied: ${migrations.join(', ')}`);
const regions = seedRegions(db);
if (regions.skipped) console.log(`regions: ${regions.skipped}`);
syncSourceRegistry(db);

console.log('CCTV Indonesia — endpoint inventory (Phase 3)');
console.log('─'.repeat(96));

const summary = await inventoryEndpoints(db, { probe: !noProbe, timeoutMs: 10_000 });

for (const r of summary.results) {
  const status = r.inspected
    ? `HTTP ${r.httpStatus ?? 'err'}`
    : r.skippedPolicy
      ? 'meta-only'
      : 'static';
  console.log(
    `${r.sourceId.padEnd(32)} ${r.protocol.padEnd(10)} ${r.authMethod.padEnd(8)} ` +
      `${r.accessRequirement.padEnd(38)} ${status.padEnd(10)} ${r.url.slice(0, 52)}`,
  );
}
console.log('─'.repeat(96));
console.log(
  `endpoints=${summary.endpoints} inspected=${summary.inspected} ` +
    `skipped-policy=${summary.skippedPolicy} evidence-written=${summary.evidenceWritten}`,
);
console.log(`byProtocol=${JSON.stringify(summary.byProtocol)}`);
console.log(`byAuthMethod=${JSON.stringify(summary.byAuthMethod)}`);
console.log(`byAccessRequirement=${JSON.stringify(summary.byAccessRequirement)}`);

const inventory = listEndpointInventory(db);
const withoutEvidence = inventory.filter(r => r.evidence_count === 0);
if (withoutEvidence.length) {
  console.error(`integrity failure: ${withoutEvidence.length} endpoints lack evidence rows`);
}

mkdirSync(join(outPath, '..'), { recursive: true });
writeFileSync(
  outPath,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      probe: !noProbe,
      summary: { ...summary, results: summary.results },
      inventory,
    },
    null,
    2,
  ),
);
console.log(`report: ${outPath}`);
db.close();

process.exit(withoutEvidence.length ? 1 : 0);

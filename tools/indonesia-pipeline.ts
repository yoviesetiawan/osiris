#!/usr/bin/env bun
/**
 * Phase 4 ingestion pipeline CLI.
 *
 *   bun tools/indonesia-pipeline.ts import <file.json|csv> [--upsert]
 *   bun tools/indonesia-pipeline.ts export [--out runs/indonesia-export.json]
 *   bun tools/indonesia-pipeline.ts quality
 *
 * Import: parse → normalize → validate → dedupe → version → ingest, then
 * print a per-stage summary and write the run report to runs/.
 * Export: write the full dataset (sources + endpoints + evidence/change
 * counts) as an osiris-cctv-export JSON document.
 * Quality: print the data-quality report (missing regions, invalid URLs,
 * duplicates, evidence gaps, freshness, confidence scoring).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/indonesia/bun-driver';
import { migrateDatabase, defaultDbPath } from '../src/lib/indonesia/db';
import { seedRegions } from '../src/lib/indonesia/seed';
import { dataQualityReport, exportDataset, runPipelineFile } from '../src/lib/indonesia/pipeline';

const args = process.argv.slice(2);
const command = args[0];

if (!command || !['import', 'export', 'quality'].includes(command)) {
  console.error('usage: indonesia-pipeline.ts import <file> [--upsert] | export [--out file] | quality');
  process.exit(2);
}

const db = openDatabase(process.env.OSIRIS_CCTV_DB ?? defaultDbPath());
const migrations = migrateDatabase(db);
if (migrations.length) console.log(`migrations applied: ${migrations.join(', ')}`);
seedRegions(db);

if (command === 'import') {
  const file = args[1];
  if (!file) {
    console.error('import requires a file path');
    process.exit(2);
  }
  const upsert = args.includes('--upsert');
  const result = runPipelineFile(db, file, { upsert });
  console.log(`format=${result.format} read=${result.read} normalized=${result.normalized}`);
  console.log(
    `inserted=${result.inserted} updated=${result.updated} skipped=${result.skipped} ` +
      `rejected=${result.rejected} changes-written=${result.changesWritten}`,
  );
  const errors = result.issues.filter(i => i.severity === 'error');
  const warnings = result.issues.filter(i => i.severity === 'warning');
  console.log(`validation: ${errors.length} errors, ${warnings.length} warnings, ${result.issues.length - errors.length - warnings.length} info`);
  for (const issue of result.issues.slice(0, 40)) {
    console.log(`  [${issue.severity}] ${issue.sourceId}.${issue.field}: ${issue.message}`);
  }
  mkdirSync('runs', { recursive: true });
  const reportPath = join('runs', 'indonesia-pipeline-latest.json');
  writeFileSync(reportPath, JSON.stringify({ ranAt: new Date().toISOString(), file, upsert, result }, null, 2));
  console.log(`report: ${reportPath}`);
  db.close();
  process.exit(errors.length ? 1 : 0);
}

if (command === 'export') {
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 ? args[outIdx + 1] : join('runs', `indonesia-export-${Date.now()}.json`);
  const dataset = exportDataset(db);
  mkdirSync(join(outPath, '..'), { recursive: true });
  writeFileSync(outPath, JSON.stringify(dataset, null, 2));
  console.log(`exported ${dataset.sourcesCount} sources -> ${outPath}`);
  db.close();
  process.exit(0);
}

// quality
const report = dataQualityReport(db);
console.log('CCTV Indonesia — data quality report');
console.log('─'.repeat(72));
console.log(`totals: ${JSON.stringify(report.totals)}`);
console.log(`freshness: ${JSON.stringify(report.freshness)}`);
console.log(`confidence: ${JSON.stringify(report.confidence)}`);
console.log(`missing region: ${report.issues.missingRegion.length}`);
console.log(`invalid urls: ${report.issues.invalidUrls.length}`);
console.log(`duplicate endpoint urls across sources: ${report.issues.duplicateUrls.length}`);
for (const dup of report.issues.duplicateUrls.slice(0, 20)) {
  console.log(`  ${dup.url} -> ${dup.sourceIds.join(', ')}`);
}
console.log(`sources without evidence: ${report.issues.noEvidence.length}`);
console.log(`never verified: ${report.issues.neverVerified.length}`);
mkdirSync('runs', { recursive: true });
writeFileSync(join('runs', 'indonesia-quality-latest.json'), JSON.stringify(report, null, 2));
db.close();
process.exit(0);

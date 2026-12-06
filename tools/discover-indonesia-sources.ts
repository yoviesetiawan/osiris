/**
 * CLI: ingest an external research JSON file into the CCTV Indonesia registry.
 *
 * Usage:
 *   tsx tools/discover-indonesia-sources.ts <path-to-research.json> [--upsert] [--date YYYY-MM-DD]
 *
 * Example (legacy inventory):
 *   tsx tools/discover-indonesia-sources.ts \
 *     '../CCTV INDONESIA/src/data/cctv-sources.json'
 */
import { resolve } from 'node:path';
import { ensurePlatformDb, resetPlatformDb } from '../src/lib/indonesia/node-driver';
import { ingestResearchFile } from '../src/lib/indonesia/discovery';

function help(): never {
  console.log('Usage: discover-indonesia-sources.ts <research.json> [--upsert] [--date YYYY-MM-DD]');
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) help();

  const filePath = resolve(args[0]);
  const upsert = args.includes('--upsert');
  const dateFlag = args.indexOf('--date');
  const defaultDiscoveredAt = dateFlag >= 0 ? args[dateFlag + 1] : undefined;

  // Use a fresh handle so CLI runs are deterministic.
  resetPlatformDb();
  const db = ensurePlatformDb();
  const result = ingestResearchFile(db, filePath, { upsert, defaultDiscoveredAt });
  db.close();

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.inserted + result.updated > 0 ? 0 : 0);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

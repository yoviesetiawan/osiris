#!/usr/bin/env bun
/**
 * Verify the Indonesian CCTV source registry and probe every index endpoint
 * the access policy permits.
 *
 *   bun tools/verify-indonesia-sources.ts [--no-probe] [--out runs/file.json]
 *
 * Prints a per-source classification table, writes a JSON report, and exits
 * non-zero when registry integrity checks fail. RESTRICTED / EXPOSED /
 * INACTIVE records are reported as metadata findings only — never probed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  INDONESIA_CCTV_SOURCES,
  probeCctvSource,
  summarizeSources,
  type AccessClass,
  type CctvSourceRecord,
} from '../src/lib/indonesia-sources';

const ACCESS_CLASSES: readonly AccessClass[] = [
  'PUBLIC_VERIFIED', 'AUTHORIZED_VERIFIED', 'RESTRICTED',
  'EXPOSED_UNVERIFIED', 'UNKNOWN', 'INACTIVE',
];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NON_PUBLIC = new Set<AccessClass>(['RESTRICTED', 'EXPOSED_UNVERIFIED', 'INACTIVE']);

function registryErrors(records: readonly CctvSourceRecord[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const r of records) {
    if (ids.has(r.id)) errors.push(`duplicate id: ${r.id}`);
    ids.add(r.id);
    if (!r.name || !r.region) errors.push(`${r.id}: missing name/region`);
    if (!ACCESS_CLASSES.includes(r.access)) errors.push(`${r.id}: bad access class`);
    if (!DATE_RE.test(r.discoveredAt)) errors.push(`${r.id}: bad discoveredAt`);
    if (NON_PUBLIC.has(r.access) && r.indexUrl) errors.push(`${r.id}: non-public record carries indexUrl`);
    if (r.indexUrl && !r.indexUrl.startsWith('https://')) errors.push(`${r.id}: non-https indexUrl`);
  }
  return errors;
}

const args = process.argv.slice(2);
const noProbe = args.includes('--no-probe');
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : join('runs', `indonesia-sources-${Date.now()}.json`);

const errors = registryErrors(INDONESIA_CCTV_SOURCES);
const summary = summarizeSources();

console.log('CCTV Indonesia — source registry verification');
console.log('─'.repeat(78));
for (const s of INDONESIA_CCTV_SOURCES) {
  const probeable = !NON_PUBLIC.has(s.access) && Boolean(s.indexUrl);
  console.log(
    `${s.id.padEnd(34)} ${s.access.padEnd(20)} ${s.region.padEnd(12)} ` +
    `${probeable ? 'probe' : 'meta-only'}  ${s.indexUrl ?? '(no index endpoint)'}`,
  );
}
console.log('─'.repeat(78));
console.log(`total=${summary.total} verifiedPublic=${summary.verifiedPublic} ` +
  `byAccess=${JSON.stringify(summary.byAccess)}`);
console.log(`regions with verified public sources: ${summary.provincesCovered.join(', ')}`);

const results = [];
if (!noProbe) {
  for (const s of INDONESIA_CCTV_SOURCES) {
    const result = await probeCctvSource(s, { timeoutMs: 8_000 });
    results.push(result);
    console.log(`probe ${s.id.padEnd(34)} -> ${result.outcome}${result.httpStatus ? ` (${result.httpStatus})` : ''}`);
  }
}

mkdirSync(join(outPath, '..'), { recursive: true });
writeFileSync(outPath, JSON.stringify({
  generatedAt: new Date().toISOString(),
  summary,
  registryErrors: errors,
  probes: results,
  sources: INDONESIA_CCTV_SOURCES,
}, null, 2));
console.log(`report: ${outPath}`);

if (errors.length) {
  console.error('registry integrity FAILED:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log('registry integrity OK');

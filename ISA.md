---
task: cctv-indonesia-api-discovery
effort: E3
phase: execute
progress: 10
mode: algorithm
project: osiris
started: 2026-12-06
updated: 2026-12-06
---

## Problem
Osiris serves Indonesian CCTV through ad-hoc per-source modules (`bali`, `semarang`, `banyuwangi`, `indonesia.generated`) but has no central registry recording which Indonesian CCTV/API sources exist, how each was discovered, who owns it, what access class applies, or whether it was verified. Coverage claims cannot be audited, and nothing distinguishes a publicly documented index from an exposed-but-unauthorized endpoint.

## Vision
A verifiable, provenance-complete inventory of Indonesian CCTV sources — every record carries source, discovery method, date, region, owner, access class, confidence, and evidence — feeding the existing `/api/cctv` pipeline without ever touching non-public streams or bypassing authentication.

## Out of Scope
- Accessing RESTRICTED or EXPOSED_UNVERIFIED endpoints, streams, or credentials.
- Claiming national coverage; coverage is reported as verified counts per province only.
- New map UI, auth system, or database; the registry is a typed module + CLI report.
- Scraping sources that prohibit it or require credentials we do not hold.

## Principles
- Reachable ≠ authorized. Access class is a property of evidence, not connectivity.
- No fabricated URLs, coordinates, statuses, or camera counts — every field traces to code, docs, or a live probe.
- Non-public findings are metadata only; probing is limited to documented public index endpoints.
- Existing camera pipeline behavior must not regress.

## Constraints
- TypeScript only; bun for scripts; vitest for tests; Next.js 16 conventions (see AGENTS.md — check `node_modules/next/dist/docs/` before touching app code).
- No new runtime dependencies.
- Credentials via env vars only; none needed here.
- Probes: index endpoints only, timeout-bounded, no auth headers, no stream consumption.

## Goal
`src/lib/indonesia-sources.ts` + `tools/verify-indonesia-sources.ts` give a classified, provenance-complete registry of Indonesian CCTV sources with a safe verification probe and an honest coverage summary — verified by unit tests, typecheck, and a real CLI run.

## Criteria
- [ ] ISC-1: `src/lib/indonesia-sources.ts` exports `AccessClass` union with exactly the six directive classes.
- [ ] ISC-2: exports `CctvSourceRecord` interface containing id, name, region, access, discoveryMethod, discoveredAt, confidence.
- [ ] ISC-3: `INDONESIA_CCTV_SOURCES` is a non-empty array of `CctvSourceRecord`.
- [ ] ISC-4: every record has a unique `id` (grep-testable via Set size).
- [ ] ISC-5: every record's `discoveredAt` matches `^\d{4}-\d{2}-\d{2}$`.
- [ ] ISC-6: every record's `confidence` is one of high|medium|low.
- [ ] ISC-7: every record's `region` is a non-empty Indonesian province/city/national string.
- [ ] ISC-8: records with access RESTRICTED or EXPOSED_UNVERIFIED carry no `indexUrl`.
- [ ] ISC-9: records with access PUBLIC_VERIFIED or AUTHORIZED_VERIFIED that have `indexUrl` use https:// scheme only.
- [ ] ISC-10: registry contains a Bali Satu Data record whose indexUrl is `https://balisatudata.baliprov.go.id/api/v1/report-cctv`.
- [ ] ISC-11: registry contains a Banyuwangi record referencing `live.banyuwangikab.go.id`.
- [ ] ISC-12: registry contains a BPJT/Kementerian record referencing `bpjt.pu.go.id`.
- [ ] ISC-13: registry contains an OpenCCTV aggregator record referencing `opencctv.org`.
- [ ] ISC-14: registry contains at least one UNKNOWN or RESTRICTED record documenting gated national portals (no probing).
- [ ] ISC-15: `probeCctvSource` refuses to probe records whose access is RESTRICTED, EXPOSED_UNVERIFIED, or INACTIVE — returns skipped outcome without any fetch call.
- [ ] ISC-16: `probeCctvSource` issues at most one HEAD and one GET fallback per call (fetch call count ≤ 2).
- [ ] ISC-17: `probeCctvSource` uses AbortSignal timeout (default ≤ 10s) on every fetch.
- [ ] ISC-18: `probeCctvSource` never sends Authorization, Cookie, or credential headers.
- [ ] ISC-19: `probeCctvSource` returns a typed result {reachable, httpStatus?, contentType?, outcome} for all paths including thrown fetch errors.
- [ ] ISC-20: `summarizeSources` returns counts by access class plus a provinces-covered list derived only from records, not hardcoded.
- [ ] ISC-21: Anti: no record invents a stream_url or camera coordinate — registry stores index endpoints only.
- [ ] ISC-22: Anti: no file under src/ or tools/ added by this work contains TODO/FIXME/placeholder markers for this feature.
- [ ] ISC-23: `src/lib/indonesia-sources.test.ts` exists and passes under `bunx vitest run`.
- [ ] ISC-24: tests cover registry integrity (unique ids, date format, enum values, indexUrl policy).
- [ ] ISC-25: tests cover probe refusal for non-public classes using an injected fetch spy asserting zero calls.
- [ ] ISC-26: tests cover probe reachable/unreachable/timeout paths with mocked fetch.
- [ ] ISC-27: tests cover summarizeSources counts against a synthetic fixture.
- [ ] ISC-28: `bunx tsc --noEmit` reports no errors in the new files.
- [ ] ISC-29: existing `src/app/api/cctv/indonesia*` tests still pass (no regression).
- [ ] ISC-30: Anti: `fetchIndonesiaCameras` output shape unchanged — registry is additive, not wired into camera payloads yet.
- [ ] ISC-31: `tools/verify-indonesia-sources.ts` runs under `bun` and prints a per-source classification table.
- [ ] ISC-32: the tool writes a JSON report under `runs/` with timestamp and per-source probe outcomes.
- [ ] ISC-33: the tool exits non-zero if registry integrity validation fails.
- [ ] ISC-34: README or docs mention how to run the verification tool (one line, docs/ or README).
- [ ] ISC-35: `git status` shows only intended new/modified files for this feature.
- [ ] ISC-36: coverage summary output distinguishes "verified public sources" from "metadata-only findings" explicitly.

## Test Strategy
| ISC | type | check | threshold | tool |
|-----|------|-------|-----------|------|
| 1-14 | static | registry shape/contents | all pass | vitest + grep |
| 15-19 | unit | probe policy & result | mocked fetch | vitest |
| 20,27 | unit | summary math | exact counts | vitest |
| 23-26 | unit | suite green | 0 failures | bunx vitest run |
| 28 | static | typecheck | 0 errors new files | bunx tsc --noEmit |
| 29 | regression | indonesia tests | 0 failures | bunx vitest run src/app/api/cctv |
| 31-33 | e2e | CLI run | exit 0 + report file | bun tools/verify-indonesia-sources.ts |
| 34-36 | review | docs + git diff | present | Read, git status |

## Features
| name | satisfies | depends_on | parallelizable |
|------|-----------|------------|----------------|
| source-registry | ISC-1..14,21,22 | — | yes |
| safe-probe | ISC-15..19 | source-registry | yes |
| coverage-summary | ISC-20,36 | source-registry | yes |
| unit-tests | ISC-23..27 | all above | yes |
| verify-cli | ISC-31..33 | source-registry, safe-probe | yes |
| docs-note | ISC-34 | verify-cli | yes |

## Decisions
- 2026-12-06: Registry lives in `src/lib/` (shared, testable) rather than `src/app/api/cctv/` because it is intelligence metadata, not a camera feed. Tools import it via relative path under bun.
- 2026-12-06: Probe is HEAD-then-GET on index endpoints only; stream URLs are never stored in the registry, enforcing the reachable≠authorized rule structurally.
- 2026-12-06: Semarang/Badilag records carry no indexUrl where the exact index endpoint was not observed in code — data integrity over completeness.
- 2026-12-06 (Phase 1): Regions sourced from cahyadsn/wilayah `db/wilayah.sql` (Kepmendagri 300.2.2-2138/2025) — 38 provinces, 514 regencies, 7,265 districts. emsifa API rejected: stale at 34 provinces (pre-2022 pemekaran).
- 2026-12-06 (Phase 1): DB = `node:sqlite` DatabaseSync — zero new deps, runs on Node 22.13+/25 (Docker base node:22-alpine, local v25.9.0). `bun:sqlite` rejected for app code (Next runs Node, not bun); bun-run tools execute via `bunx tsx` since bun lacks `node:sqlite`.
- 2026-12-06 (Phase 1): A parallel agent session is concurrently extending `indonesia-sources.ts` (added RESTRICTED mirror + EXPOSED_UNVERIFIED credential-leak records — correct §D handling) and recorded 5 verification_logs. Coordination rule adopted: registry file is shared, DB is shared state; my modules stay additive.
- 2026-12-06 (Phase 1): Fixed evidence-seeding idempotency (WHERE NOT EXISTS) after re-sync duplicated rows; region reseed uses `--reset-regions` to purge mixed emsifa/kemendagri id schemes.

## Changelog
- 2026-12-06: Scaffolded ISA at E3 for the discovery-platform foundation increment.
- 2026-12-06: Phase tracker created at `PHASES.md` — Phase 1 COMPLETE (all acceptance criteria evidenced), Phases 2–10 NOT_STARTED.
- 2026-12-06: Phase 1 foundation implemented: migrations/0001 schema (10 tables), node:sqlite layer, Kemendagri regions pipeline, DB-backed registry sync, /api/indonesia/sources route, 11 platform tests — 31/31 vitest green, tsc clean, live route verified.

## Verification
- Phase 1 audit: project = Next.js 16 + TS, no prior DB/auth (keyless public feeds); intel/ = separate express sidecar. Documented in chat + this ISA.
- Schema: `migrations/0001_indonesia_cctv.sql` — provinces, cities, districts, organizations, cctv_sources, api_endpoints, access_classifications, source_evidence, discovery_logs, verification_logs + _migrations; PKs/FKs/indexes/CHECK enums/timestamps.
- Migration run: `bunx tsx tools/migrate-indonesia-db.ts` → applied; `--reset-regions` rebuilt clean Kemendagri set.
- Geographic: `tools/generate-indonesia-regions.mjs` → `data/indonesia-regions.json` = 38 provinces / 514 cities / 7,265 districts (Kepmendagri 2025); seeded into DB (verified counts).
- Registry: `syncSourceRegistry` upserts all 10 `INDONESIA_CCTV_SOURCES` records with org/region/classification/evidence/discovery-log rows; idempotent (test-proven).
- API: `GET /api/indonesia/sources` live-verified on dev server → `{ok:true,data:{sources,stats}}` with real rows.
- Tests: `bunx vitest run` platform+sources+cctv → 31/31 pass; `bunx tsc --noEmit` clean.
- Earlier increment: `bun tools/verify-indonesia-sources.ts` → exit 0; 4/5 probed endpoints 200; RESTRICTED skipped-policy; report `runs/indonesia-sources-latest.json`.
- Docs: `docs/indonesia-cctv-sources.md` updated with migrate/generate/verify commands.

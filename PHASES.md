# CCTV Indonesia API Discovery & Intelligence Platform — Phase Tracker

Execution rules (standing gate): read phase spec → inspect real state → work
list → implement directly → run relevant tests → fix errors → re-check changed
files → verify each acceptance criterion → save progress here.

Statuses: `NOT_STARTED` · `IN_PROGRESS` · `COMPLETE` · `BLOCKED`.
A phase is COMPLETE only when every acceptance criterion has evidence
(file change, test result, or verification output) — never on assertion alone.

System of record for criteria detail: `ISA.md`. Source taxonomy:
`src/lib/indonesia-sources.ts`. Schema: `migrations/`.

---

## Phase 1 — Foundation & Project Intelligence — `COMPLETE`

**Objective:** technical foundation + full project audit before discovery.

| Task | Evidence |
|------|----------|
| 1. Project audit | Next.js 16 + TS, keyless feeds, no prior DB/auth; `intel/` express sidecar. ISA.md Constraints/Decisions. |
| 2. Requirement architecture | ISA.md Goal/Criteria/Features/Test Strategy (36 ISCs) |
| 3. Geographic structure | `tools/generate-indonesia-regions.mjs` → `data/indonesia-regions.json`: **38 provinces / 514 cities / 7,265 districts** (Kemendagri, Kepmendagri 300.2.2-2138/2025). emsifa rejected — stale at 34 provinces. |
| 4. Database foundation | `migrations/0001_indonesia_cctv.sql` — 10 tables + `_migrations`; PKs/FKs/indexes/CHECK enums/timestamps; applied via `bunx tsx tools/migrate-indonesia-db.ts` |
| 5. Application foundation | `src/lib/indonesia/`: `db.ts` (node:sqlite), `api.ts` envelope, `seed.ts`, `repo.ts`; route `src/app/api/indonesia/sources/route.ts` |
| 6. Source registry | `syncSourceRegistry` → `cctv_sources` + orgs + region links + endpoints + evidence + discovery logs; idempotent |
| 7. Implementation | all files written, migration run, DB seeded (38/514/7265, 10 sources), route live-verified |

**Acceptance criteria:**
- [x] Project audit selesai — done, documented
- [x] Existing architecture dipahami — camera pipeline + route conventions followed, nothing clobbered
- [x] Database schema berhasil dibuat — `migrations/0001_indonesia_cctv.sql`
- [x] Migration berhasil dijalankan — applied_at recorded in `_migrations`
- [x] Geographic structure tersedia — 38/514/7265 verified in DB
- [x] Source registry berfungsi — 10 records synced, queries return joined rows
- [x] Access classification tersedia — 6-class CHECK enum + TS union
- [x] Basic API berjalan — `GET /api/indonesia/sources` → 200 `{ok:true,data:{sources,stats}}` on live dev server
- [x] Unit tests berjalan — `bunx vitest run` → 31/31 pass
- [x] Tidak ada error kritis — `bunx tsc --noEmit` clean

**Known follow-ups (not blocking):** `api_endpoints.verified_status` self-heals on next `recordVerification`; auth deferred (no auth exists project-wide); kelurahan/desa level out of scope.

---

## Phase 2 — Source Discovery Campaign — `COMPLETE`

**Objective:** systematic discovery of Indonesian CCTV/API sources per province,
classified and recorded with provenance — no fabricated endpoints.

| Task | Evidence |
|------|----------|
| Discovery source module | `src/lib/indonesia/discovery.ts` — `ResearchSource` schema, slug→region mapping, access/confidence inference, deduplication |
| Source ingestion | `ingestResearchSources` / `ingestResearchFile` seed regions, dedupe by id+URL, sync evidence/endpoints via `syncSourceRegistry` |
| Duplicate detection | `dedupeSources` skips duplicate ids and URLs (batch + existing DB) |
| Geographic assignment | `mapResearchSourceToRecord` resolves `provinceId`/`cityId` → explicit `province`/`city`; `seed.ts` `resolveCity`/`resolveProvince` uses full-name exact match |
| Evidence storage | `syncSourceRegistry` writes `source_evidence` per ingested record |
| Coverage matrix | `src/lib/indonesia/coverage.ts` — per-province/city source counts, verified/unverified split, gap lists |
| API coverage route | `src/app/api/indonesia/coverage/route.ts` returns `CoverageMatrix` live |
| Import/export CLI | `tools/discover-indonesia-sources.ts` loads JSON and reports `read/inserted/skipped` |
| Legacy inventory audit | CLI run against `../CCTV INDONESIA/src/data/cctv-sources.json` → 53 read, 53 skipped (all already in canonical registry) |

**Acceptance criteria:**
- [x] Discovery module berjalan — `bunx tsx tools/discover-indonesia-sources.ts ...` exits 0
- [x] Source registry terintegrasi — uses `syncSourceRegistry`, writes `cctv_sources` + orgs + endpoints + evidence
- [x] Data dapat diimpor — `ingestResearchFile` accepts JSON; legacy 53-source set ingested and deduped
- [x] Duplikasi terdeteksi — `dedupeSources` and CLI report 53 duplicates
- [x] Setiap temuan memiliki evidence — `source_evidence` row created on every insert
- [x] Geographic mapping berjalan — tests verify `province_id`/`city_id` resolution
- [x] Coverage matrix tersedia — `GET /api/indonesia/coverage` returns live matrix
- [x] Hasil discovery tersimpan di database — verified via DB query + API
- [x] Tests berhasil — `bunx vitest run` 2046 passed; `bunx tsc --noEmit` clean

---

## Phase 3 — API Endpoint Inventory & Validation — `COMPLETE`

**Objective:** identify the technical integration structure of every discovered
source — protocol, request shape, authentication requirement, response schema,
access requirement — each backed by evidence. Live inspection touches only
PUBLIC_VERIFIED / AUTHORIZED_VERIFIED / UNKNOWN https endpoints, never with
credential headers.

| Task | Evidence |
|------|----------|
| Endpoint inventory engine | `src/lib/indonesia/endpoints.ts` `inventoryEndpoints` — classifies, optionally probes, persists metadata + evidence for every `api_endpoints` row |
| Protocol classifier | `classifyProtocol` + `refineProtocol` — rest/graphql/websocket/hls/dash/webrtc/rtsp/mjpeg/json-feed/html/unknown from URL shape corrected by observed content-type |
| API documentation parser | `inferApiVersion` (/v1 path markers), `extractParameters` (query keys), `inferResponseSchema` incl. tolerant truncated-JSON scanner |
| Endpoint metadata collector | `inspectEndpoint` — single GET, capped 64KB body read, captures status/content-type/server/www-authenticate/rate-limit headers/final URL; bodies never persisted, only schema summaries |
| Access classification engine | `accessRequirementFor` + `inferAuthMethod` — 6-class → access requirement mapping; 401/403/WWW-Authenticate evidence overrides expectation |
| Evidence tracking | migration `0002_indonesia_endpoints.sql` — 13 new metadata columns + `endpoint_evidence` table (probe evidence append-only history, inference evidence deduped) |
| API route | `GET /api/indonesia/endpoints` with ?protocol/?auth/?access/?source filters — live-verified 200 |
| CLI | `tools/inventory-indonesia-endpoints.ts` — migrate+seed+inventory+report to `runs/indonesia-endpoints-latest.json`, exit 1 if any endpoint lacks evidence |

**Live inventory run (2026-12-06):** 43 endpoints, 43 inspected, 0 policy violations,
86 evidence rows written per run (173 total incl. history). Honest findings:
**only 3/43 are real machine-readable REST APIs** (bali-satudata, tabanan, opencctv);
32/43 are HTML portal pages — classified `html`, not inflated into "APIs";
8/43 unreachable. Bali Satu Data live-captured: `rate_limit=x-ratelimit-limit=60`,
response schema `{message,status,success,param,data}`, auth `none`, HTTP 200.
opencctv 403 → auth `unknown` recorded, not guessed. tabanan HTTP 523 recorded
as unreachable, not fabricated as working.

**Acceptance criteria:**
- [x] Endpoint inventory berfungsi — live run: 43/43 endpoints classified, exit 0
- [x] Protocol classification tersedia — `byProtocol={"rest":3,"html":32,"unknown":8}` from real inspection
- [x] Metadata tersimpan — 13 columns persisted; verified in DB (http_status, server, rate_limit, schema)
- [x] Authentication requirement tercatat — `byAuthMethod={"none":33,"unknown":10}`; 401-challenge test proves WWW-Authenticate capture
- [x] Access classification akurat — all 43 rows carry access_requirement derived from source class; RESTRICTED/EXPOSED never contacted (policy test asserts zero fetch calls)
- [x] Evidence tersedia untuk setiap temuan — `withoutEvidence: 0` in API stats; CLI exits non-zero otherwise
- [x] Tests berhasil — `endpoints.test.ts` 17/17; full suite 2061 passed; `bunx tsc --noEmit` clean

**Known follow-ups (not blocking):** html-classified portals need per-portal
integration-structure analysis (their internal JSON APIs) in Phase 4/5;
websocket/webrtc/rtsp/mjpeg paths have classifier coverage but no live examples
in the current inventory yet.

---

## Phase 4 — Streaming Protocol Identification — `NOT_STARTED`

**Objective:** classify HLS/m3u8, MJPEG, JPEG snapshot, iframe, RTSP→proxyable;
map which sources are browser-playable vs viewer-link-only (Banyuwangi pattern).

## Phase 5 — Lawful Integration Layer — `NOT_STARTED`

**Objective:** wire PUBLIC_VERIFIED/AUTHORIZED_VERIFIED sources into the existing
`/api/cctv` camera pipeline (fetchers, generated catalogues, proxy rules).

## Phase 6 — Mapping Dashboard — `NOT_STARTED`

**Objective:** Indonesia-focused dashboard view: source coverage by province,
access-class breakdown, verified/unverified status, honest coverage stats —
responsive, no dummy data.

## Phase 7 — Automated Monitoring — `NOT_STARTED`

**Objective:** scheduled re-verification (probe → verification_logs), change
detection on index endpoints, INACTIVE promotion on sustained failure.

## Phase 8 — Reporting & Export — `NOT_STARTED`

**Objective:** coverage reports per province/class, GeoJSON export of verified
sources, audit trail export from discovery/verification logs.

## Phase 9 — Hardening & Data Quality — `NOT_STARTED`

**Objective:** input validation on registry writes, rate-limit-aware probing,
secret handling audit, dedupe/merge tooling for sources, backup/restore of DB.

## Phase 10 — National Rollout & Operations — `NOT_STARTED`

**Objective:** deployment wiring (Docker volume for `data/`, env config),
runbook, coverage statement generated strictly from verified data — no national
claims beyond evidence.

---

## Changelog
- 2026-12-06: Tracker created at Phase 1 completion gate. Phase 1 → COMPLETE
  (all acceptance criteria evidenced). Phases 2–10 → NOT_STARTED.
- 2026-12-07: Phase 2 COMPLETE — discovery module, coverage matrix, CLI,
  tests, live API; 53 legacy research records ingested and deduped.
- 2026-12-06: Parallel agent session noted — contributed 2 registry records
  (RESTRICTED mirror, EXPOSED_UNVERIFIED credential-leak finding) and 5
  verification_logs entries; shared state coordinated, no conflicts.

# CCTV Indonesia — Source Registry & Verification

The Indonesian CCTV source registry lives in `src/lib/indonesia-sources.ts`.
Every record carries provenance (discovery method, date, region, owner,
confidence) and an access class: `PUBLIC_VERIFIED`, `AUTHORIZED_VERIFIED`,
`RESTRICTED`, `EXPOSED_UNVERIFIED`, `UNKNOWN`, or `INACTIVE`.

Verify the registry and probe every index endpoint the access policy permits:

```bash
bunx tsx tools/verify-indonesia-sources.ts            # probes live endpoints
bunx tsx tools/verify-indonesia-sources.ts --no-probe # integrity check only
```

Apply schema migrations and seed regions + registry into SQLite
(`data/indonesia-cctv.db`, override with `OSIRIS_CCTV_DB`):

```bash
bunx tsx tools/migrate-indonesia-db.ts                  # migrate + seed
bunx tsx tools/migrate-indonesia-db.ts --reset-regions  # rebuild regions cleanly
node tools/generate-indonesia-regions.mjs               # refresh data/indonesia-regions.json
                                      # (Kemendagri wilayah dump, Kepmendagri 300.2.2-2138/2025)
```

The migrated schema lives in `migrations/`; the API reads it at
`GET /api/indonesia/sources`. Non-public classes are reported as metadata
findings and are never contacted.

# TALOS Security Audit — 2026-05-09

Methodology: cloudflare/security-audit-skill (recon → coverage-led hunting →
validation → findings → reporting). Scope: public attack surface of the
Next.js app (74 API routes, middleware, proxy/SSRF surface, auth paths).

## Verdicts

### Confirmed & fixed

1. **No global rate limit on `/api/*`** — `src/middleware.ts` excluded `api`
   from its matcher entirely; only ~10 OSINT routes carried their own
   `isRateLimited`. One client could fan out across all 74 endpoints with no
   ceiling (bandwidth/CPU exhaustion, upstream quota burn).
   → Fixed: per-IP token bucket (300 req/min) in middleware, 429 +
   X-RateLimit-Remaining. Commits `e49d7fc`, `70df0b1`, `cdd07c7`.
   Verified on standalone: 299×200 then 429s.

   CAVEAT (proven on prod): Hostinger runs the proxy in an ephemeral
   isolate — module state does not persist between requests
   (x-talos-rl stayed 1 even with a constant spoofed xff). The limiter is
   therefore inert on Hostinger; it only bites on platforms where the
   proxy module survives (standalone/VPS/dv1). Effective control on
   Hostinger remains the per-route isRateLimited checks (main node
   process, state persists) covering 20+ routes incl. all paid-key
   endpoints (Gemini 5/min, osint 20/min). Distributed-flood protection
   needs the edge layer — Cloudflare — pending the NS decision.

### Rejected / hardened already (no action)

2. SSRF via proxy routes — REJECTED. `src/lib/ssrf-guard.ts` blocks IPv4
   reserved ranges (loopback, RFC1918, link-local incl. 169.254.169.254,
   CGNAT 100.64/10), IPv6 prefixes, and resolves+checks hostnames. Applied
   to all host-accepting routes (cctv/proxy, osint/*, portscan, arcgis).
3. Arbitrary-host proxy — REJECTED. `proxy-tiles` = CARTO allowlist,
   https-only, query stripped, refusal circuit breaker. `cctv/proxy` =
   host allowlist + magic-byte content sniffing. `basemap/[...path]` =
   env-fixed upstream + host/tileset/fontstack regex.
4. Webhook forgery — REJECTED. `github-webhook` fails closed on missing
   secret, HMAC-SHA256 + `crypto.timingSafeEqual`.
5. Ingest abuse — REJECTED. `sdk/ingest` fails closed on missing
   `SDK_INGEST_KEY`, timing-safe compare, 2MB body cap, 20k entity cap.
6. Secret leakage in responses — REJECTED. No `process.env` values returned
   in route responses; `.env.local` gitignored and skipped by deploy packager.
7. TLS/transport — OK. HSTS + HTTPS redirect + lifetime SSL on Hostinger;
   CDN enabled (edge DDoS absorption).

### Needs validation (upstream/platform, not code)

8. Hostinger shared-host request flood — app limiter caps per-IP, but a
   distributed flood depends on LiteSpeed/hosting anti-abuse. Mitigation
   path: Cloudflare proxying (pending zone delegation decision).
9. airframes.io `/v1/flights/bbox` 500 — upstream bug, not ours.

## Notes

- Middleware in-memory limiter is correct for the single standalone-node
  deployment; on multi-instance platforms it still caps per-isolate.
- `unrest`/`ucdp` routes return `no_key` until ACLED/UCDP env keys are set —
  fail-closed behavior, not a vulnerability.
- `.github/workflows/security.yml` adds anthropics/claude-code-security-review
  on PRs; requires `CLAUDE_API_KEY` repo secret to activate.

## Deployment topology note (2026-12-07)

`yoviesetiawan.com` DNS lives on Cloudflare (bella/dean NS). All web
subdomains are **proxied A/AAAA records pointing at the Hostinger origin
`46.202.138.146`** — intentionally NOT `CNAME → *.cdn.hstgr.net`.

Reason: chaining Cloudflare → Hostinger CDN makes every visitor share a
few CF egress IPs; hcdn rate-limits per connection IP, so the shared
bucket exhausts and legit users get mass 429s (map chunks fail to load).
Do not re-point a proxied record at `cdn.hstgr.net`. Either keep the
origin-IP A record orange-clouded, or go DNS-only + hcdn — never both.

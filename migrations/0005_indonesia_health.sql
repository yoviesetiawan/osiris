-- CCTV Indonesia platform — Phase 5 connectivity validation.
-- Append-only health-check history per endpoint plus a denormalized current
-- health status on api_endpoints. Statuses are the directive's nine-value
-- enum; a status is always backed by a history row in this table.

CREATE TABLE IF NOT EXISTS endpoint_health_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint_id INTEGER NOT NULL REFERENCES api_endpoints(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN (
    'ONLINE','OFFLINE','DEGRADED','UNAUTHORIZED','FORBIDDEN',
    'RATE_LIMITED','TIMEOUT','INVALID_RESPONSE','UNKNOWN'
  )),
  http_status INTEGER,
  response_ms INTEGER,
  dns_ms INTEGER,
  tls_issuer TEXT,
  tls_valid_to TEXT,
  tls_days_remaining INTEGER,
  content_type TEXT,
  auth_required INTEGER,
  rate_limit TEXT,
  error TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_health_endpoint ON endpoint_health_checks(endpoint_id);
CREATE INDEX IF NOT EXISTS idx_health_time ON endpoint_health_checks(checked_at);

ALTER TABLE api_endpoints ADD COLUMN health_status TEXT NOT NULL DEFAULT 'UNKNOWN';
ALTER TABLE api_endpoints ADD COLUMN health_response_ms INTEGER;

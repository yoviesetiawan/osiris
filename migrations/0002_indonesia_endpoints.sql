-- CCTV Indonesia platform — Phase 3 endpoint inventory extension.
-- Adds technical-integration metadata to api_endpoints (protocol, auth
-- requirement, observed response facts) and a per-endpoint evidence table so
-- every classification carries its proof. SQLite: additive ALTERs only.

ALTER TABLE api_endpoints ADD COLUMN protocol TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE api_endpoints ADD COLUMN method TEXT NOT NULL DEFAULT 'GET';
ALTER TABLE api_endpoints ADD COLUMN content_type TEXT;
ALTER TABLE api_endpoints ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE api_endpoints ADD COLUMN api_version TEXT;
ALTER TABLE api_endpoints ADD COLUMN parameters TEXT;
ALTER TABLE api_endpoints ADD COLUMN response_schema TEXT;
ALTER TABLE api_endpoints ADD COLUMN rate_limit TEXT;
ALTER TABLE api_endpoints ADD COLUMN access_requirement TEXT;
ALTER TABLE api_endpoints ADD COLUMN http_status INTEGER;
ALTER TABLE api_endpoints ADD COLUMN server_header TEXT;
ALTER TABLE api_endpoints ADD COLUMN final_url TEXT;
ALTER TABLE api_endpoints ADD COLUMN classified_at TEXT;

CREATE TABLE IF NOT EXISTS endpoint_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint_id INTEGER NOT NULL REFERENCES api_endpoints(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('documentation','probe','inference','inspection')),
  url TEXT,
  note TEXT,
  detail TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_endpoint_evidence_endpoint ON endpoint_evidence(endpoint_id);

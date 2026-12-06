-- CCTV Indonesia platform — core schema (Phase 1).
-- SQLite. All timestamps are UTC ISO-8601 TEXT. Region ids come from the
-- emsifa/Kemendagri wilayah hierarchy seeded by tools/migrate-indonesia-db.ts.

CREATE TABLE IF NOT EXISTS _migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS access_classifications (
  id TEXT PRIMARY KEY CHECK (id IN (
    'PUBLIC_VERIFIED','AUTHORIZED_VERIFIED','RESTRICTED',
    'EXPOSED_UNVERIFIED','UNKNOWN','INACTIVE'
  )),
  description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO access_classifications (id, description) VALUES
  ('PUBLIC_VERIFIED',    'Official source that provides documented public access.'),
  ('AUTHORIZED_VERIFIED','Access granted through authorization by the system owner.'),
  ('RESTRICTED',         'Internal or non-public source; metadata findings only.'),
  ('EXPOSED_UNVERIFIED', 'Endpoint observed exposed but without evidence of permission to use.'),
  ('UNKNOWN',            'Discovered but not yet verifiable.'),
  ('INACTIVE',           'Source or endpoint no longer available.');

CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  org_type TEXT,
  website TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS provinces (
  id TEXT PRIMARY KEY,               -- wilayah code, e.g. '11'
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS cities (
  id TEXT PRIMARY KEY,               -- wilayah code, e.g. '11.01'
  province_id TEXT NOT NULL REFERENCES provinces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  city_type TEXT NOT NULL CHECK (city_type IN ('kabupaten','kota')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (province_id, name)
);
CREATE INDEX IF NOT EXISTS idx_cities_province ON cities(province_id);

CREATE TABLE IF NOT EXISTS districts (
  id TEXT PRIMARY KEY,               -- wilayah code, e.g. '11.01.01'
  city_id TEXT NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (city_id, name)
);
CREATE INDEX IF NOT EXISTS idx_districts_city ON districts(city_id);

CREATE TABLE IF NOT EXISTS cctv_sources (
  id TEXT PRIMARY KEY,               -- stable slug
  name TEXT NOT NULL,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  province_id TEXT REFERENCES provinces(id) ON DELETE SET NULL,
  city_id TEXT REFERENCES cities(id) ON DELETE SET NULL,
  official_website TEXT,
  api_base_url TEXT,
  access_class_id TEXT NOT NULL REFERENCES access_classifications(id),
  confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  discovered_at TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','reachable','unreachable','skipped-policy','no-index-url')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sources_access ON cctv_sources(access_class_id);
CREATE INDEX IF NOT EXISTS idx_sources_region ON cctv_sources(province_id, city_id);

CREATE TABLE IF NOT EXISTS api_endpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES cctv_sources(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('index','stream','embed','other')),
  verified_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verified_status IN ('unverified','reachable','unreachable','skipped-policy','no-index-url')),
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (source_id, url, kind)
);
CREATE INDEX IF NOT EXISTS idx_endpoints_source ON api_endpoints(source_id);

CREATE TABLE IF NOT EXISTS source_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES cctv_sources(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('documentation','probe','code','manual')),
  url TEXT,
  note TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_evidence_source ON source_evidence(source_id);

CREATE TABLE IF NOT EXISTS discovery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT REFERENCES cctv_sources(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  detail TEXT,
  logged_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_discovery_source ON discovery_logs(source_id);

CREATE TABLE IF NOT EXISTS verification_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES cctv_sources(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL,
  http_status INTEGER,
  detail TEXT,
  checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_verification_source ON verification_logs(source_id);

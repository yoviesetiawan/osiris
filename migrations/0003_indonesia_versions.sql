-- CCTV Indonesia platform — Phase 4 change versioning.
-- Every mutation the ingestion pipeline applies to a source record is logged
-- here: creation events and per-field diffs, so the registry carries a full
-- audit trail of what changed, when, and through which method.

CREATE TABLE IF NOT EXISTS source_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES cctv_sources(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  method TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_source_changes_source ON source_changes(source_id);
CREATE INDEX IF NOT EXISTS idx_source_changes_time ON source_changes(changed_at);

-- CCTV Indonesia platform — multi-format feed engine (Phase 5).
-- Per-feed records: what each discovered camera endpoint actually serves
-- (JPEG snapshot, MJPEG stream, HLS, ...), how it should be refreshed, and
-- its last observed health. Additive only — no existing table is altered.

CREATE TABLE IF NOT EXISTS feed_types (
  id TEXT PRIMARY KEY CHECK (id IN (
    'JPEG_SNAPSHOT','MJPEG','HLS','DASH','MP4','WEBRTC','RTSP','IFRAME','UNKNOWN'
  )),
  description TEXT NOT NULL,
  browser_renderable INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO feed_types (id, description, browser_renderable) VALUES
  ('JPEG_SNAPSHOT','Single JPEG frame served per request; refreshed by re-fetching.',1),
  ('MJPEG',        'multipart/x-mixed-replace continuous JPEG stream.',            1),
  ('HLS',          'HTTP Live Streaming (.m3u8 playlist + segments).',             1),
  ('DASH',         'MPEG-DASH (.mpd manifest).',                                   1),
  ('MP4',          'Single MP4 clip or file download.',                            1),
  ('WEBRTC',       'WebRTC session (WHIP/WHEP or signalling endpoint).',           0),
  ('RTSP',         'Real Time Streaming Protocol — needs an adapter upstream.',    0),
  ('IFRAME',       'Embeddable player page, not a raw media URL.',                 1),
  ('UNKNOWN',      'Feed type could not be determined from available evidence.',   0);

CREATE TABLE IF NOT EXISTS cctv_feeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT REFERENCES cctv_sources(id) ON DELETE SET NULL,
  endpoint_id INTEGER REFERENCES api_endpoints(id) ON DELETE SET NULL,
  name TEXT,
  lat REAL,
  lng REAL,
  feed_type TEXT NOT NULL DEFAULT 'UNKNOWN' REFERENCES feed_types(id),
  feed_url TEXT NOT NULL DEFAULT '',
  snapshot_url TEXT NOT NULL DEFAULT '',
  stream_url TEXT NOT NULL DEFAULT '',
  refresh_interval_ms INTEGER,
  mime_type TEXT,
  authentication_type TEXT NOT NULL DEFAULT 'none'
    CHECK (authentication_type IN ('none','api-key','session','basic','bearer','digest','unknown')),
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','reachable','unreachable','skipped-policy')),
  connection_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (connection_status IN ('unknown','online','offline','stale')),
  last_frame_at TEXT,
  last_checked_at TEXT,
  feed_metadata TEXT,            -- JSON: observed headers, playlist facts, notes
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (feed_url, snapshot_url, stream_url)

);
CREATE INDEX IF NOT EXISTS idx_feeds_type ON cctv_feeds(feed_type);
CREATE INDEX IF NOT EXISTS idx_feeds_source ON cctv_feeds(source_id);
CREATE INDEX IF NOT EXISTS idx_feeds_status ON cctv_feeds(connection_status);
CREATE INDEX IF NOT EXISTS idx_feeds_geo ON cctv_feeds(lat, lng);

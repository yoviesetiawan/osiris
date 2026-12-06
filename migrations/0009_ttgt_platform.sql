-- 0009 — TTGT platform camera APIs, discovered through the official
-- "TTGT Tp Hồ Chí Minh" Android app (com.fts.notis, FPT Technology
-- Solutions, operator: Trung tâm Quản lý GT đường thủy Sài Gòn / HCMC DoT).
--
-- The app does not hardcode its camera API — it resolves url-api-camera
-- from the public tenant-config service icity.paas.ttgt.vn/tenants,
-- which lists all 21 city tenants and their per-city camera API bases:
--
--   ttgt-tphcm / gobus / ttgt-binhphuoc / ttgt-dev -> api.notis.vn/v4/
--   ttgt-danang                                  -> api.danang.ttgt.vn/v4/ (dead)
--   ttgt-binhdinh                                -> ttgt.gialai.gov.vn/api/
--
-- Verified 2026-12-07:
--  * api.notis.vn/v4/cameras?lat=&lng= and /cameras/bybbox?lat1..lng2
--    -> 200 JSON, 707 cameras with authoritative GeoJSON loc, dist, ptz,
--    angle, liveviewUrl. Same 24-hex Mongo _id namespace as the DoT CamId.
--  * api.notis.vn/v4/cameras/{_id}/snapshot -> 200 image/jpeg 512x288.
--  * ttgt.gialai.gov.vn/api/cameras?lat=&lng= -> 200 JSON, 65 cameras
--    (Quy Nhơn / Bình Định / Gia Lai); /api/cameras/{_id}/snapshot ->
--    200 image/jpeg 1280x720. bybbox route not implemented on this host.
--  * api.danang.ttgt.vn — connection timeout (service decommissioned).
--
-- Integration: notis index supplies authoritative positions for the full
-- HCMC fleet (355 -> 710 pinned cams in hcmc-cameras.ts) and acts as the
-- index fallback + third relay upstream; gialai.ts ships the 65-camera
-- Gia Lai region through the same hcmc-stream relay (src=gialai).

INSERT OR IGNORE INTO organizations (name, org_type, website) VALUES
  ('FPT Technology Solutions (TTGT platform)', 'vendor',      'https://fpt.com'),
  ('Gia Lai DoT — TTGT',                        'government',  'https://ttgt.gialai.gov.vn'),
  ('Da Nang DoT — TTGT',                        'government',  'https://danang.ttgt.vn');

INSERT OR IGNORE INTO cctv_upstream_sources
  (id, source_name, source_domain, upstream_domain, feed_type, access_class_id,
   public_documentation, evidence_url, verification_status,
   relationship_confidence, country, last_verified_at, notes) VALUES
  ('hcmc-ttgt-notis-api',
   'TTGT app camera API (api.notis.vn v4)',
   'api.notis.vn', 'api.notis.vn', 'JPEG_SNAPSHOT', 'PUBLIC_VERIFIED',
   NULL,
   'GET /v4/cameras/bybbox -> 707 cams w/ GeoJSON loc; /v4/cameras/{id}/snapshot -> 200 image/jpeg 512x288; no auth; url-api-camera for ttgt-tphcm tenant',
   'reachable', 'high', 'VN', '2026-12-07',
   'Backend of the official TTGT app (com.fts.notis). Public JSON index + per-camera snapshot route in the same _id namespace as the DoT CamId — authoritative position source for the whole published fleet. Integrated: hcmc.ts index fallback + hcmc-stream fallback upstream + offline position table.'),

  ('gialai-ttgt-api',
   'Gia Lai DoT camera API (ttgt.gialai.gov.vn)',
   'ttgt.gialai.gov.vn', 'ttgt.gialai.gov.vn', 'JPEG_SNAPSHOT', 'PUBLIC_VERIFIED',
   NULL,
   'GET /api/cameras?lat=13.77&lng=109.22 -> 65 cams w/ GeoJSON loc; /api/cameras/{id}/snapshot -> 200 image/jpeg 1280x720; no auth',
   'reachable', 'high', 'VN', '2026-12-07',
   'Gia Lai province (merged Bình Định, incl. Quy Nhơn) TTGT deployment — same FPT platform, referenced as url-api-camera for the ttgt-binhdinh tenant. /cameras?lat&lng returns the full published list (no bybbox). Integrated as the gialai region, frames via hcmc-stream?src=gialai.'),

  ('danang-ttgt-api',
   'Da Nang TTGT camera API (api.danang.ttgt.vn)',
   'api.danang.ttgt.vn', 'api.danang.ttgt.vn', 'JPEG_SNAPSHOT', 'INACTIVE',
   NULL,
   'connect timeout 2026-12-07; url-api-camera for ttgt-danang tenant',
   'unreachable', 'high', 'VN', '2026-12-07',
   'Da Nang deployment of the same platform — host does not answer. The city''s own camera.0511.vn portal embeds YouTube webcam livestreams instead (association webcams, not traffic cams).'),

  ('ttgt-icity-config',
   'TTGT multi-city tenant config (icity.paas.ttgt.vn)',
   'icity.paas.ttgt.vn', 'icity.paas.ttgt.vn', 'UNKNOWN', 'PUBLIC_VERIFIED',
   NULL,
   'GET /tenants -> 21 city tenants with url-api-camera, url-api-busmap, map bounds, area-camera featured lists',
   'reachable', 'high', 'VN', '2026-12-07',
   'Public bootstrap config of the FPT TTGT platform — resolves each city''s camera/busmap/search API base. Documents which provinces run the platform: HCMC, Bình Phước, Gia Lai (Bình Định), Da Nang (dead), Can Tho, Hanoi, Bac Giang, Dong Nai, Hai Phong.');

INSERT OR IGNORE INTO cctv_source_orgs (source_id, organization_id, role_id, confidence, evidence_url)
SELECT r.src, o.id, r.role_id, r.confidence, r.evidence_url
FROM organizations o JOIN (
  SELECT 'hcmc-ttgt-notis-api' AS src, 'HCMC DoT — Trung tâm Quản lý Giao thông' AS org, 'CAMERA_OPERATOR' AS role_id, 'high' AS confidence, 'TTGT app published by the DoT traffic-management centre' AS evidence_url
  UNION ALL SELECT 'hcmc-ttgt-notis-api','FPT Technology Solutions (TTGT platform)','VMS_VENDOR','high','com.fts.notis developer identity; paas.ttgt.vn platform hosts'
  UNION ALL SELECT 'hcmc-ttgt-notis-api','FPT Technology Solutions (TTGT platform)','UPSTREAM_PROVIDER','high','api.notis.vn serves index + snapshots'
  UNION ALL SELECT 'gialai-ttgt-api','Gia Lai DoT — TTGT','CAMERA_OPERATOR','high','province DoT operates the cameras'
  UNION ALL SELECT 'gialai-ttgt-api','Gia Lai DoT — TTGT','UPSTREAM_PROVIDER','high','ttgt.gialai.gov.vn/api serves index + snapshots'
  UNION ALL SELECT 'gialai-ttgt-api','FPT Technology Solutions (TTGT platform)','VMS_VENDOR','high','same TTGT app platform'
  UNION ALL SELECT 'danang-ttgt-api','Da Nang DoT — TTGT','CAMERA_OPERATOR','medium','tenant config maps ttgt-danang to api.danang.ttgt.vn'
  UNION ALL SELECT 'ttgt-icity-config','FPT Technology Solutions (TTGT platform)','UPSTREAM_PROVIDER','high','icity-masterdata-service route table'
) r ON o.name = r.org;

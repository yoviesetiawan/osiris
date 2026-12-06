-- 0008 — deep re-investigation of the two "video hosts" in the HCMC DoT
-- index VideoUrl field, plus GiamSat24/UdriveX classification refinement.
--
-- Index evidence (live AjaxPro SearchQuery, 2026-12-06): 804 published rows,
-- 69 carry a VideoUrl. Distribution:
--   camera.thongtingiaothong.vn  /s/{CamId}/index.m3u8            -> 34 cams
--   125.234.114.126:11984        /api/stream.m3u8?src={name}&mp4  -> 33 cams
--   125.234.133.4:1984           /api/stream.m3u8?src=test3       -> 1 row
--   181.1.1.154                  (bare IP, no scheme/path)        -> 1 row
--
-- Findings:
--  * 125.234.133.4 IS camera.thongtingiaothong.vn (VIETTEL-VN, Hanoi). Port
--    1984 dead, but :80/:443 ALIVE — nginx/1.10.3 + a maintained Express app
--    mounted at /api/ (X-Powered-By: Express, CORS *, OPTIONS 204, fresh
--    Let's Encrypt cert issued 2026-11-04). Index's /s/* and
--    /api/stream.m3u8 routes 404 — this is a successor service whose routes
--    are not publicly documented. Its index row was literally "src=test3" —
--    an operator test row left in production.
--  * 125.234.114.126:11984 — connection timeout (decommissioned).
--  * 181.1.1.154 — Apolo Gold Telecom (Argentina), bare IP with no scheme or
--    path in the index: malformed/test data, not real infrastructure.
--  * Official portal plays VideoUrl verbatim in <source type="x-mpegURL">
--    (public/global.js buildCamInfo) — DoT video mode is dead on the
--    operator's own site too.
--  * GiamSat24 = Công ty TNHH Công Nghệ Số Và Phần Mềm MaxConnect (Hanoi,
--    VAT 0105777107, thegioidinhvi.com). Vehicle GPS/fleet SaaS with
--    customer-issued logins; cameras are customer-owned vehicle dashcams —
--    NOT public traffic infrastructure.


-- 1. Legacy video host record: exact URL schemes + confirmed still dead.
UPDATE cctv_upstream_sources SET
  notes = 'Index VideoUrl distribution (2026-12-06): 34 cams -> camera.thongtingiaothong.vn /s/{CamId}/index.m3u8; 33 cams -> 125.234.114.126:11984 /api/stream.m3u8?src={name}&mp4; both schemes now 404/timeout. Portal embeds VideoUrl verbatim as x-mpegURL <source>, so DoT video is dead on its own site too. 181.1.1.154 index entry = bare IP (Apolo Gold AR), malformed test data, not infra.',
  evidence_url = 'live AjaxPro SearchQuery VideoUrl dump; probe /s/{id}/index.m3u8 -> nginx 404; 125.234.114.126:11984 connect timeout',
  verification_status = 'unreachable',
  last_verified_at = '2026-12-06'
WHERE id = 'hcmc-dot-video-legacy';

-- 2. New source: maintained Express API on camera.thongtingiaothong.vn:443.
--    Verified working: GET /api/snapshot/{CamId} -> 200 image/jpeg 512x288,
--    frames change every ~20s, no auth required. 169 cameras in the DoT index
--    advertise this exact URL in their SnapshotUrl field — it IS the
--    operator's intended public snapshot channel (the legacy
--    :8007/Render/CameraHandler.ashx now returns 403).
INSERT OR IGNORE INTO cctv_upstream_sources
  (id, source_name, source_domain, upstream_domain, feed_type, access_class_id,
   public_documentation, evidence_url, verification_status,
   relationship_confidence, country, last_verified_at, notes) VALUES
  ('hcmc-dot-camera-api',
   'SGTVT camera API v2 (Express snapshot)',
   'camera.thongtingiaothong.vn', '125.234.133.4', 'JPEG_SNAPSHOT', 'PUBLIC_VERIFIED',
   NULL,
   'GET /api/snapshot/586e28a0f9fab7001111b0b3 -> 200 image/jpeg 512x288; frame bytes differ after 20s; no auth; SnapshotUrl in DoT index points 169 cameras here',
   'reachable', 'high', 'VN', '2026-12-06',
   'Express API on the same Viettel host that once served HLS at :1984 (index row src=test3). Confirmed public snapshot route /api/snapshot/{CamId} — official SnapshotUrl upstream for 169 index cameras and successor to the now-403 CameraHandler. No video stream route found — snapshot-only, consistent with the still-image design. Integrated as primary upstream of the hcmc-stream relay.');

INSERT OR IGNORE INTO cctv_source_orgs (source_id, organization_id, role_id, confidence, evidence_url)
SELECT 'hcmc-dot-camera-api', o.id, 'UPSTREAM_PROVIDER', 'high',
       'cert CN=camera.thongtingiaothong.vn; host referenced by DoT index VideoUrl'
FROM organizations o WHERE o.name = 'HCMC DoT — Trung tâm Quản lý Giao thông';

-- 3. GiamSat24: identified as MaxConnect fleet/GPS SaaS — customer-owned
--    vehicle dashcams, not public infra. Portal alive but login-gated.
UPDATE organizations SET
  name = 'MaxConnect / GiamSat24', website = 'https://thegioidinhvi.com'
WHERE name = 'GiamSat24';

UPDATE cctv_upstream_sources SET
  access_class_id = 'RESTRICTED',
  notes = 'Công ty TNHH Công Nghệ Số Và Phần Mềm MaxConnect (Hanoi, VAT 0105777107; thegioidinhvi.com). Fleet GPS-tracking SaaS; customers buy trackers/dashcams and get issued logins. Cameras are customer-owned vehicle cameras, NOT public traffic infrastructure. APK endpoints giamsat24.com:30118/camapi + 103.120.242.115:3000/stream all 404/timeout.',
  evidence_url = 'https://giamsat24.com login portal + thegioidinhvi.com LocalBusiness schema (MaxConnect, Hanoi)',
  verification_status = 'unreachable',
  last_verified_at = '2026-12-06'
WHERE id = 'giamsat24-backend';

UPDATE cctv_source_orgs SET confidence = 'high',
  evidence_url = 'giamsat24.com fleet GPS SaaS — customer-issued logins, vehicle dashcams'
WHERE source_id = 'giamsat24-backend' AND role_id = 'CAMERA_OPERATOR';

-- 4. UdriveX: official access path documented.
UPDATE cctv_upstream_sources SET
  notes = 'api.udrivex.com Cloudflare-fronted; every endpoint 403 No permission. Requires runtime-issued X-API-KEY + X-Client-Id + X-Device-Id + App-Version headers; key not in binary/assets (only public.pem). Guest/anonymous mode exists but still needs runtime key exchange. Official access: partner/developer onboarding via UdriveX (Sa Moc Digital) — no public developer docs on udrivex.com.',
  last_verified_at = '2026-12-06'
WHERE id = 'udrivex-api';


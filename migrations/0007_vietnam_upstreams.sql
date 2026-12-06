-- Vietnam upstream source registry (HCMC deep upstream discovery, Phase 2C).
-- Evidence-based findings on independent Ho Chi Minh City / Vietnam traffic
-- camera distribution channels beyond the DoT portal.

INSERT OR IGNORE INTO organizations (name, org_type, website) VALUES
  ('VOV Giao thông (Đài TNVN)',          'broadcaster',   'https://vovgiaothong.vn'),
  ('HCMC DoT — Trung tâm Quản lý Giao thông', 'government', 'https://giaothong.hochiminhcity.gov.vn'),
  ('UdriveX / Sa Moc Digital',           'app-developer', 'https://udrivex.com'),
  ('GiamSat24',                          'telematics',    'https://giamsat24.com'),
  ('Genius Software Ltd',                'app-developer', NULL),
  ('VETC',                               'toll-operator', 'https://vetc.com.vn');

INSERT OR IGNORE INTO cctv_upstream_sources
  (id, source_name, source_domain, upstream_domain, feed_type, access_class_id,
   public_documentation, evidence_url, verification_status, relationship_confidence,
   country, last_verified_at, notes) VALUES

  ('vov-giaothong-live',
   'VOV Giao thông live traffic TV',
   'vovgiaothong.vn', 'play.vovgiaothong.vn', 'HLS', 'PUBLIC_VERIFIED',
   'https://vovgiaothong.vn/video/',
   'live-probe: /live/{gthcm3,gthn3,mekong3,duyenhai2}/playlist.m3u8 -> 200, media playlist advancing, .ts 200 video/MP2T',
   'reachable', 'high', 'VN', '2026-12-06',
   'VOV national broadcaster operates its own traffic-camera network (hundreds of cams in Hanoi + HCMC since the 2014 VOV traffic-map launch with Samsung) and broadcasts camera grids as 24/7 TV channels. Real live video — independent upstream of the DoT index. CDN: 100ycdn.com (session-signed variant URLs; canonical playlist path stable).'),

  ('hcmc-dot-portal',
   'HCMC DoT traffic portal (AjaxPro index + ImageHandler)',
   'giaothong.hochiminhcity.gov.vn', 'giaothong.hochiminhcity.gov.vn', 'JPEG_SNAPSHOT', 'PUBLIC_VERIFIED',
   'https://giaothong.hochiminhcity.gov.vn/Map.aspx',
   'live-probe: AjaxPro SearchQuery -> 680 cams; /render/ImageHandler.ashx?Id= -> image/jpeg ~25s cadence',
   'reachable', 'high', 'VN', '2026-12-06',
   'Official portal of Sở GTVT TP.HCM / Trung tâm Quản lý điều hành giao thông đô thị. Still-image feeds only by design (press Jan 2025: real images every ~18s, no public video). Video hosts camera.thongtingiaothong.vn / 125.234.*:11984 decommissioned. Server rate-limits parallel connections — served via project relay with concurrency cap.'),

  ('hcmc-dot-video-legacy',
   'HCMC DoT legacy video hosts',
   'thongtingiaothong.vn', 'camera.thongtingiaothong.vn', 'HLS', 'INACTIVE',
   NULL,
   'live-probe: camera.thongtingiaothong.vn (125.234.133.4) TCP unreachable; api.thongtingiaothong.vn (210.245.115.165) no response on 80/443/8080',
   'unreachable', 'high', 'VN', '2026-12-06',
   'Index still advertises /s/{id}/index.m3u8 VideoUrl on 57 cams — nginx alive at apex but all stream routes 404; 125.234.114.126:11984, 125.234.133.4:11984 refuse TCP; api subdomain dead. Video layer decommissioned by operator.'),

  ('udrivex-api',
   'UdriveX app API (Sa Moc Digital)',
   'udrivex.com', 'api.udrivex.com', 'HLS', 'RESTRICTED',
   NULL,
   'APK com.freeapp.camtraffic.traffic_cam: /api/hls/list + /api/hls/forward-cameras endpoints; live-probe all endpoints -> 403 No permission',
   'unreachable', 'high', 'VN', '2026-12-06',
   'Aggregator app with own backend serving HLS camera lists (forward-cameras suggests VOV-style aggregation). Requires X-API-KEY issued at runtime + X-Device-Id/X-Client-Id headers; key not statically extractable from Dart AOT. PRIVATE_AUTH_REQUIRED — do not bypass.'),

  ('giamsat24-backend',
   'GiamSat24 backend (camapi + stream relay)',
   'giamsat24.com', 'giamsat24.com:30118', 'UNKNOWN', 'INACTIVE',
   NULL,
   'APK com.giamsat24.app: http://giamsat24.com:30118/camapi + http://103.120.242.115:3000/stream?src=; live-probe all paths 404 / host unreachable',
   'unreachable', 'high', 'VN', '2026-12-06',
   'Fleet-tracking company (IIS/ASP.NET backend on :30118, responds 404 to all camapi paths — API moved or retired). Stream relay host 103.120.242.115:3000 TCP-unreachable.'),

  ('genius-webview',
   'Genius cameragiaothong (WebView wrapper)',
   'giaothong.hochiminhcity.gov.vn', 'giaothong.hochiminhcity.gov.vn', 'JPEG_SNAPSHOT', 'INACTIVE',
   NULL,
   'APK com.genius.cameragiaothong: only referenced feed host is giaothong.hochiminhcity.gov.vn/map.aspx',
   'unverified', 'high', 'VN', '2026-12-06',
   'Thin WebView of the official portal — no independent upstream.'),

  ('vetc-portal',
   'VETC toll operator site',
   'vetc.com.vn', NULL, 'UNKNOWN', 'RESTRICTED',
   NULL,
   'live-probe: vetc.com.vn 200; no public camera section in markup',
   'unverified', 'medium', 'VN', '2026-12-06',
   'VETC operates ETC toll lanes incl. HCMC–Long Thành–Dầu Giây expressway cams but publishes no public viewer (enforcement-only per VEC statements). Access path: partnership request.');

INSERT OR IGNORE INTO cctv_source_orgs (source_id, organization_id, role_id, confidence, evidence_url)
SELECT r.src, o.id, r.role_id, r.confidence, r.evidence_url
FROM (
  SELECT 'vov-giaothong-live' AS src, 'VOV Giao thông (Đài TNVN)' AS org, 'CAMERA_OPERATOR' AS role_id, 'medium' AS confidence, 'VOV 2014 launch: own camera network Hanoi+HCMC' AS evidence_url
  UNION ALL SELECT 'vov-giaothong-live','VOV Giao thông (Đài TNVN)','DISTRIBUTOR','high','vovgiaothong.vn/video public player'
  UNION ALL SELECT 'vov-giaothong-live','VOV Giao thông (Đài TNVN)','UPSTREAM_PROVIDER','high','play.vovgiaothong.vn HLS origin'
  UNION ALL SELECT 'hcmc-dot-portal','HCMC DoT — Trung tâm Quản lý Giao thông','CAMERA_OPERATOR','high','official portal operator'
  UNION ALL SELECT 'hcmc-dot-portal','HCMC DoT — Trung tâm Quản lý Giao thông','UPSTREAM_PROVIDER','high','ImageHandler.ashx origin'
  UNION ALL SELECT 'hcmc-dot-video-legacy','HCMC DoT — Trung tâm Quản lý Giao thông','UPSTREAM_PROVIDER','high','VideoUrl hosts in own index'
  UNION ALL SELECT 'udrivex-api','UdriveX / Sa Moc Digital','DISTRIBUTOR','high','Play Store app publisher'
  UNION ALL SELECT 'udrivex-api','UdriveX / Sa Moc Digital','UPSTREAM_PROVIDER','medium','own HLS endpoints in app'
  UNION ALL SELECT 'giamsat24-backend','GiamSat24','CAMERA_OPERATOR','medium','fleet-tracking cam provider'
  UNION ALL SELECT 'genius-webview','Genius Software Ltd','DISTRIBUTOR','high','Play Store app publisher'
  UNION ALL SELECT 'vetc-portal','VETC','CAMERA_OPERATOR','medium','ETC lane cameras on VEC expressways'
) r
JOIN organizations o ON o.name = r.org;

INSERT OR IGNORE INTO cctv_source_cameras
  (source_id, camera_ref, catalogue_id, location_name, lat, lon, status, evidence) VALUES
  ('vov-giaothong-live','gthcm3','vn-vov-gthcm','VOV GT Ho Chi Minh City channel',10.7769,106.7009,'live','HLS 200 + MPEG-TS segments verified'),
  ('vov-giaothong-live','gthn3','vn-vov-gthn','VOV GT Hanoi channel',21.0285,105.8542,'live','HLS 200 + MPEG-TS segments verified'),
  ('vov-giaothong-live','mekong3','vn-vov-mekong','VOV GT Mekong channel',10.0452,105.7469,'live','HLS 200 + MPEG-TS segments verified'),
  ('vov-giaothong-live','duyenhai2','vn-vov-duyenhai','VOV GT Duyên Hải channel',9.6319,106.4978,'live','HLS 200 + MPEG-TS segments verified');

-- Upstream source relationship registry (Phase 3.5 — cross-country).
-- Tracks the real provenance chain of CCTV feeds: who operates the cameras,
-- who owns the infrastructure, who provides the upstream stream, and who
-- redistributes it. One camera may be associated with several distributors;
-- one organization may hold several roles. Additive only — no existing table
-- is altered.

CREATE TABLE IF NOT EXISTS upstream_source_roles (
  id TEXT PRIMARY KEY CHECK (id IN (
    'CAMERA_OPERATOR','UPSTREAM_PROVIDER','INFRASTRUCTURE_OWNER',
    'NETWORK_PROVIDER','INSTALLER','DISTRIBUTOR','VMS_VENDOR','FUNDER'
  )),
  description TEXT NOT NULL
);

INSERT OR IGNORE INTO upstream_source_roles (id, description) VALUES
  ('CAMERA_OPERATOR',      'Runs the physical cameras day to day.'),
  ('UPSTREAM_PROVIDER',    'Serves the original stream the feed is derived from.'),
  ('INFRASTRUCTURE_OWNER', 'Owns the hosting / last-mile infrastructure.'),
  ('NETWORK_PROVIDER',     'ISP or carrier whose network transports the feed.'),
  ('INSTALLER',            'Deployed the physical camera system.'),
  ('DISTRIBUTOR',          'Republishes or embeds the feed for end users.'),
  ('VMS_VENDOR',           'Supplies the video management system.'),
  ('FUNDER',               'Financed the system without operating it.');

CREATE TABLE IF NOT EXISTS cctv_upstream_sources (
  id TEXT PRIMARY KEY,                -- stable slug
  source_name TEXT NOT NULL,
  source_domain TEXT,                 -- public-facing domain of the source
  upstream_domain TEXT,               -- host serving the original stream, if known
  feed_type TEXT REFERENCES feed_types(id),
  access_class_id TEXT NOT NULL REFERENCES access_classifications(id),
  public_documentation TEXT,          -- URL of public docs / portal, if any
  evidence_url TEXT,                  -- strongest single evidence link
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','reachable','unreachable','skipped-policy','no-index-url')),
  relationship_confidence TEXT NOT NULL CHECK (relationship_confidence IN ('high','medium','low')),
  country TEXT,                       -- ISO-3166 alpha-2 where the cameras are
  last_verified_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_upstream_class ON cctv_upstream_sources(access_class_id);
CREATE INDEX IF NOT EXISTS idx_upstream_domain ON cctv_upstream_sources(upstream_domain);

CREATE TABLE IF NOT EXISTS cctv_source_orgs (
  source_id TEXT NOT NULL REFERENCES cctv_upstream_sources(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES upstream_source_roles(id),
  confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  evidence_url TEXT,
  PRIMARY KEY (source_id, organization_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_source_orgs_org ON cctv_source_orgs(organization_id);

-- Correlation of an upstream source to concrete cameras. camera_ref is either
-- a live catalogue camera id (kh-freshnews-tv, hcmc-5b632...) or an external
-- identifier (IPCamera35, 'EZECOM Makara') for cameras we cannot map into the
-- catalogue yet. Keyed on (source_id, camera_ref) so distributors cannot
-- create duplicate camera records.
CREATE TABLE IF NOT EXISTS cctv_source_cameras (
  source_id TEXT NOT NULL REFERENCES cctv_upstream_sources(id) ON DELETE CASCADE,
  camera_ref TEXT NOT NULL,
  catalogue_id TEXT,                  -- live catalogue id when linked, else NULL
  location_name TEXT,
  lat REAL,
  lon REAL,
  status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('live','inactive','unverified')),
  evidence TEXT,
  PRIMARY KEY (source_id, camera_ref)
);
CREATE INDEX IF NOT EXISTS idx_source_cameras_cat ON cctv_source_cameras(catalogue_id);

-- ---------------------------------------------------------------------------
-- Seed: organizations (INSERT OR IGNORE — never duplicates existing rows)
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO organizations (name, org_type, website) VALUES
  ('Fresh News',                        'media',            'https://freshnews.com.kh'),
  ('EZECOM',                            'isp',              'https://www.ezecom.com.kh'),
  ('CTN (Cambodian Television Network)','broadcaster',      NULL),
  ('Today Communication Co., Ltd',      'isp',              NULL),   -- TCC-KH, hosts 103.118.47.0/24
  ('DPWT / PPCA',                       'government',       NULL),   -- Dept of Public Works & Transport, Phnom Penh Capital Administration
  ('HappySoft',                         'app-developer',    NULL),
  ('JICA',                              'donor-agency',     'https://www.jica.go.jp');

-- ---------------------------------------------------------------------------
-- Seed: verified upstream sources (evidence-based, no speculation)
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO cctv_upstream_sources
  (id, source_name, source_domain, upstream_domain, feed_type, access_class_id,
   public_documentation, evidence_url, verification_status, relationship_confidence,
   country, last_verified_at, notes) VALUES

  ('fn-app-api',
   'Fresh News app API',
   'freshnews.com.kh', 'freshnews.com.kh', 'UNKNOWN', 'RESTRICTED',
   NULL,
   'live-probe: /api/v1/news -> 401 Unauthorized (Invalid API Key)',
   'unreachable', 'high', 'KH', '2026-12-06',
   'Laravel backend; static X-Api-Key compiled into Dart AOT binary; no key-issuing endpoint; register/login at /api/v2/auth2 open but requires verified email. Traffic-cam listing assumed served here.'),

  ('ezecom-legacy-rtmp',
   'EZECOM legacy traffic-cam origin',
   NULL, '119.82.248.12:1940', 'UNKNOWN', 'INACTIVE',
   NULL,
   'wayback: ezecom.com.kh live-traffic page -> rtmp://119.82.248.12:1940/IPCamera35-43',
   'unreachable', 'high', 'KH', '2026-12-06',
   '11 Phnom Penh cams installed 2010 by EZECOM with CTN (Cambodia Daily). Ping 100% loss; ports 1940/1935 refused. Origin decommissioned.'),

  ('fn-wowza-origin',
   'Fresh News Wowza origin (streaming-ios)',
   'freshnewsasia.tv', 'streaming-ios.freshnewsasia.tv:1935', 'HLS', 'PUBLIC_VERIFIED',
   NULL,
   'live-probe: /live/ngrp:myStream_all/playlist.m3u8 -> 200, 4 variants to 1080p, MPEG-TS segments',
   'reachable', 'high', 'KH', '2026-12-06',
   'Hardcoded in published APK; no auth. Only myStream (FN TV) publishing; no traffic-cam application names present on the server.'),

  ('ezecom-streaming-sub',
   'EZECOM streaming subdomain (cert transparency)',
   'ezecom.com.kh', 'streaming.ezecom.com.kh', 'UNKNOWN', 'INACTIVE',
   NULL,
   'crt.sh: streaming.ezecom.com.kh in cert log; DNS fails, HTTPS times out',
   'unreachable', 'medium', 'KH', '2026-12-06',
   '143 EZECOM subdomains enumerated; streaming.* most plausible cam host. DNS dead as of probe.'),

  ('feeds-freshnews-asia',
   'feeds.freshnews.asia (legacy feed host)',
   'freshnews.asia', 'feeds.freshnews.asia', 'UNKNOWN', 'INACTIVE',
   NULL,
   'live-probe: all paths 302 to freshnewsasia.com (dead); *.freshnews.asia DNS fails',
   'unreachable', 'high', 'KH', '2026-12-06',
   'Whole freshnews.asia zone unresolvable — domain lapsed or retired.'),

  ('pp-tcc-jica',
   'Phnom Penh Traffic Control Centre (JICA ITS)',
   NULL, NULL, 'UNKNOWN', 'RESTRICTED',
   'https://openjicareport.jica.go.jp/pdf/12389763_04.pdf',
   'JICA design docs: CCTV on isolated network, access limited to authorized terminals',
   'skipped-policy', 'high', 'KH', '2026-12-06',
   '~26 PTZ CCTV at key intersections + 115 signal controllers + 194 vehicle detectors; TCC on 9th floor Phnom Penh City Hall, operated by DPWT/PPCA since 2019. HikVision cameras + MediaMTX/HLS internally (vendor portfolio). No public viewing channel by design.'),

  ('fn-traffic-cams',
   'Fresh News "Live Traffic Camera" feature (app)',
   'freshnews.com.kh', NULL, 'UNKNOWN', 'RESTRICTED',
   NULL,
   'APK com.happysoft.freshnews: LaunchWebCam symbol present; no cam-listing endpoint found in binary',
   'unverified', 'medium', 'KH', '2026-12-06',
   'Feature likely consumes EZECOM-lineage cams via app API; upstream dead per ezecom-legacy-rtmp. Cameras believed decommissioned — treat as unverified, not confirmed dead.');

-- ---------------------------------------------------------------------------
-- Seed: organization roles per source
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO cctv_source_orgs (source_id, organization_id, role_id, confidence, evidence_url)
SELECT r.src, o.id, r.role_id, r.confidence, r.evidence_url
FROM (
  SELECT 'fn-app-api' AS src, 'Fresh News' AS org, 'DISTRIBUTOR' AS role_id, 'high' AS confidence, NULL AS evidence_url
  UNION ALL SELECT 'fn-app-api','Fresh News','UPSTREAM_PROVIDER','medium',NULL
  UNION ALL SELECT 'fn-app-api','HappySoft','VMS_VENDOR','high','Play Store: com.happysoft.freshnews developer'
  UNION ALL SELECT 'ezecom-legacy-rtmp','EZECOM','CAMERA_OPERATOR','high','Cambodia Daily / paperblog EZECOM coverage 2010-2013'
  UNION ALL SELECT 'ezecom-legacy-rtmp','EZECOM','INFRASTRUCTURE_OWNER','high','rtmp://119.82.248.12:1940 on EZECOM network'
  UNION ALL SELECT 'ezecom-legacy-rtmp','EZECOM','INSTALLER','high','Cambodia Daily: EZECOM installed 11 cams 2010'
  UNION ALL SELECT 'ezecom-legacy-rtmp','CTN (Cambodian Television Network)','DISTRIBUTOR','medium','Cambodia Daily 2010: co-announcement with CTN'
  UNION ALL SELECT 'fn-wowza-origin','Fresh News','UPSTREAM_PROVIDER','high','stream hardcoded in Fresh News APK'
  UNION ALL SELECT 'fn-wowza-origin','Fresh News','DISTRIBUTOR','high',NULL
  UNION ALL SELECT 'fn-wowza-origin','Today Communication Co., Ltd','NETWORK_PROVIDER','high','whois 103.118.47.82 -> netname TCC-KH'
  UNION ALL SELECT 'ezecom-streaming-sub','EZECOM','INFRASTRUCTURE_OWNER','high','crt.sh certificate transparency'
  UNION ALL SELECT 'feeds-freshnews-asia','Fresh News','UPSTREAM_PROVIDER','medium','domain branding'
  UNION ALL SELECT 'pp-tcc-jica','DPWT / PPCA','CAMERA_OPERATOR','high','JICA PCR Feb 2025: TCC under DPWT Public Works Division'
  UNION ALL SELECT 'pp-tcc-jica','DPWT / PPCA','INFRASTRUCTURE_OWNER','high','TCC in Phnom Penh City Hall'
  UNION ALL SELECT 'pp-tcc-jica','JICA','FUNDER','high','JICA grant: $16M traffic management system'
  UNION ALL SELECT 'fn-traffic-cams','Fresh News','DISTRIBUTOR','high','feature inside Fresh News app'
  UNION ALL SELECT 'fn-traffic-cams','EZECOM','CAMERA_OPERATOR','medium','EZECOM cam lineage; operator continuity unverified'
) r
JOIN organizations o ON o.name = r.org;

-- ---------------------------------------------------------------------------
-- Seed: camera correlation
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO cctv_source_cameras
  (source_id, camera_ref, catalogue_id, location_name, lat, lon, status, evidence) VALUES
  -- live catalogue linkage
  ('fn-wowza-origin','myStream','kh-freshnews-tv','Fresh News TV studio feed',11.5564,104.9282,'live','HLS 200 + MPEG-TS segments verified'),
  -- EZECOM legacy camera map (11 sites, wayback-verified names; all origin-dead)
  ('ezecom-legacy-rtmp','IPCamera35',NULL,'Makara Skybridge',11.5668,104.9125,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera36',NULL,'Kbal Thnol',11.5133,104.9061,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera37',NULL,'Riverside / Sisowath Quay',11.5760,104.9238,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera38',NULL,'Monivong Blvd',11.5500,104.9160,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera39',NULL,'Intercon',11.5540,104.8910,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera40',NULL,'Camko roundabout',11.5900,104.8780,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera41',NULL,'Tuol Kork',11.5720,104.8940,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera42',NULL,'Sydney',11.5240,104.8970,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera43',NULL,'Chom Chao',11.5450,104.8530,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera44',NULL,'Steung Meanchey',11.5350,104.8780,'inactive','wayback ezecom live-traffic map'),
  ('ezecom-legacy-rtmp','IPCamera45',NULL,'Olympic Stadium',11.5580,104.9120,'inactive','wayback ezecom live-traffic map');

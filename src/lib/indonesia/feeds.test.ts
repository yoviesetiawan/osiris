import { describe, expect, it } from 'vitest';
import {
  classifyFeed,
  listFeeds,
  recordFeedCheck,
  sniffFeedBody,
  suggestedRefreshInterval,
  upsertFeed,
} from './feeds';
import { migrateDatabase } from './db';
import { openDatabase } from './node-driver';

const enc = (s: string) => new TextEncoder().encode(s);

describe('sniffFeedBody', () => {
  it('detects JPEG magic bytes', () => {
    expect(sniffFeedBody(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('JPEG_SNAPSHOT');
  });
  it('detects an HLS playlist by header', () => {
    expect(sniffFeedBody(enc('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n'))).toBe('HLS');
  });
  it('detects an MJPEG stream by boundary preamble', () => {
    expect(sniffFeedBody(enc('--boundary\r\nContent-Type: image/jpeg\r\nContent-Length: 3412\r\n\r\n'))).toBe('MJPEG');
  });
  it('detects MP4 by ftyp box', () => {
    expect(sniffFeedBody(enc('\0\0\0\x18ftypmp42'))).toBe('MP4');
  });
  it('detects DASH manifests', () => {
    expect(sniffFeedBody(enc('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash">'))).toBe('DASH');
  });
  it('returns null for HTML and JSON bodies', () => {
    expect(sniffFeedBody(enc('<!DOCTYPE html><html>'))).toBeNull();
    expect(sniffFeedBody(enc('{"cameras":[]}'))).toBeNull();
  });
});

describe('classifyFeed', () => {
  it('lets body evidence outrank a misleading URL', () => {
    expect(classifyFeed({
      url: 'https://x.example/cam/snapshot.jpg',
      contentType: 'application/vnd.apple.mpegurl',
      body: enc('#EXTM3U\n#EXTINF:2,\nseg.ts\n'),
    })).toBe('HLS');
  });
  it('lets Content-Type outrank URL shape', () => {
    expect(classifyFeed({
      url: 'https://x.example/stream/feed',
      contentType: 'multipart/x-mixed-replace; boundary=frame',
    })).toBe('MJPEG');
    expect(classifyFeed({
      url: 'https://x.example/cam.cgi',
      contentType: 'image/jpeg',
    })).toBe('JPEG_SNAPSHOT');
  });
  it('falls back to URL shape with no other evidence', () => {
    expect(classifyFeed({ url: 'https://x.example/live/index.m3u8' })).toBe('HLS');
    expect(classifyFeed({ url: 'https://x.example/cam.mjpeg' })).toBe('MJPEG');
    expect(classifyFeed({ url: 'https://x.example/snap.jpg' })).toBe('JPEG_SNAPSHOT');
    expect(classifyFeed({ url: 'rtsp://cam.example:554/stream1' })).toBe('RTSP');
    expect(classifyFeed({ url: 'https://x.example/clip.mp4' })).toBe('MP4');
  });
  it('refuses to call an HTML page a feed', () => {
    expect(classifyFeed({
      url: 'https://x.example/camera.jpg',
      contentType: 'text/html; charset=utf-8',
      body: enc('<html><body>portal</body></html>'),
    })).toBe('UNKNOWN');
  });
  it('returns UNKNOWN with no usable evidence', () => {
    expect(classifyFeed({ url: 'https://x.example/feed' })).toBe('UNKNOWN');
    expect(classifyFeed({})).toBe('UNKNOWN');
  });
});

describe('suggestedRefreshInterval', () => {
  it('refreshes snapshots and never re-points continuous streams', () => {
    expect(suggestedRefreshInterval('JPEG_SNAPSHOT')).toBeGreaterThan(0);
    expect(suggestedRefreshInterval('MJPEG')).toBe(0);
    expect(suggestedRefreshInterval('HLS')).toBe(0);
  });
});

describe('cctv_feeds persistence', () => {
  it('migrates, upserts, records checks, and lists with filters', () => {
    const db = openDatabase(':memory:');
    migrateDatabase(db);

    const id = upsertFeed(db, {
      name: 'Test Cam',
      lat: -8.16,
      lng: 114.43,
      feed_type: 'JPEG_SNAPSHOT',
      feed_url: 'https://cam.example/snap.jpg',
    });
    expect(id).toBeGreaterThan(0);

    let rows = listFeeds(db, { type: 'JPEG_SNAPSHOT' });
    expect(rows).toHaveLength(1);
    expect(rows[0].refresh_interval_ms).toBe(5000);
    expect(rows[0].connection_status).toBe('unknown');

    recordFeedCheck(db, id, {
      reachable: true,
      feedType: 'JPEG_SNAPSHOT',
      mimeType: 'image/jpeg',
      httpStatus: 200,
      lastFrameAt: '2026-12-06T00:00:00Z',
      metadata: { etag: '"abc"' },
    });
    rows = listFeeds(db, { status: 'online' });
    expect(rows).toHaveLength(1);
    expect(rows[0].verification_status).toBe('reachable');
    expect(rows[0].mime_type).toBe('image/jpeg');
    expect(rows[0].last_frame_at).toBe('2026-12-06T00:00:00Z');

    // Upsert same URL: upgrades UNKNOWN type, keeps history fields.
    const again = upsertFeed(db, { feed_url: 'https://cam.example/snap.jpg', feed_type: 'UNKNOWN' });
    expect(again).toBe(id);
    expect(listFeeds(db)).toHaveLength(1);
    expect(listFeeds(db)[0].feed_type).toBe('JPEG_SNAPSHOT');

    recordFeedCheck(db, id, { reachable: false });
    expect(listFeeds(db, { status: 'offline' })).toHaveLength(1);
    db.close();
  });
});

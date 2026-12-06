import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrateDatabase } from './db';
import { openDatabase } from './node-driver';

function freshDb() {
  const db = openDatabase(':memory:');
  migrateDatabase(db, MIGRATIONS_DIR);
  return db;
}

describe('upstream source registry (migration 0006)', () => {
  it('creates the three registry tables plus role lookup', () => {
    const db = freshDb();
    const names = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map(r => r.name),
    );
    for (const t of [
      'upstream_source_roles', 'cctv_upstream_sources',
      'cctv_source_orgs', 'cctv_source_cameras',
    ]) expect(names.has(t), t).toBe(true);
    db.close();
  });

  it('seeds every verified upstream source with an access class', () => {
    const db = freshDb();
    const rows = db.prepare(
      'SELECT id, access_class_id, verification_status FROM cctv_upstream_sources ORDER BY id',
    ).all() as { id: string; access_class_id: string; verification_status: string }[];
    expect(rows.map(r => r.id)).toEqual([
      'danang-ttgt-api', 'ezecom-legacy-rtmp', 'ezecom-streaming-sub',
      'feeds-freshnews-asia', 'fn-app-api', 'fn-traffic-cams', 'fn-wowza-origin',
      'genius-webview', 'gialai-ttgt-api', 'giamsat24-backend',
      'hcmc-dot-camera-api', 'hcmc-dot-portal', 'hcmc-dot-video-legacy',
      'hcmc-ttgt-notis-api', 'pp-tcc-jica', 'ttgt-icity-config',
      'udrivex-api', 'vetc-portal', 'vov-giaothong-live',
    ]);
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    expect(byId['fn-wowza-origin'].access_class_id).toBe('PUBLIC_VERIFIED');
    expect(byId['fn-wowza-origin'].verification_status).toBe('reachable');
    expect(byId['pp-tcc-jica'].access_class_id).toBe('RESTRICTED');
    expect(byId['ezecom-legacy-rtmp'].access_class_id).toBe('INACTIVE');
    expect(byId['vov-giaothong-live'].access_class_id).toBe('PUBLIC_VERIFIED');
    expect(byId['vov-giaothong-live'].verification_status).toBe('reachable');
    expect(byId['udrivex-api'].access_class_id).toBe('RESTRICTED');
    expect(byId['giamsat24-backend'].access_class_id).toBe('RESTRICTED');
    expect(byId['hcmc-dot-camera-api'].access_class_id).toBe('PUBLIC_VERIFIED');
    expect(byId['hcmc-dot-camera-api'].verification_status).toBe('reachable');
    expect(byId['hcmc-ttgt-notis-api'].access_class_id).toBe('PUBLIC_VERIFIED');
    expect(byId['hcmc-ttgt-notis-api'].verification_status).toBe('reachable');
    expect(byId['gialai-ttgt-api'].access_class_id).toBe('PUBLIC_VERIFIED');
    expect(byId['gialai-ttgt-api'].verification_status).toBe('reachable');
    expect(byId['danang-ttgt-api'].access_class_id).toBe('INACTIVE');
    db.close();
  });

  it('links the four VOV live channels to their catalogue cameras', () => {
    const db = freshDb();
    const rows = db.prepare(
      "SELECT catalogue_id, status FROM cctv_source_cameras WHERE source_id='vov-giaothong-live' ORDER BY catalogue_id",
    ).all() as { catalogue_id: string; status: string }[];
    expect(rows.map(r => r.catalogue_id)).toEqual([
      'vn-vov-duyenhai', 'vn-vov-gthcm', 'vn-vov-gthn', 'vn-vov-mekong',
    ]);
    expect(rows.every(r => r.status === 'live')).toBe(true);
    db.close();
  });

  it('links organizations to sources with roles — one org can hold several roles', () => {
    const db = freshDb();
    const rows = db.prepare(`
      SELECT o.name, r.id AS role_id FROM cctv_source_orgs so
      JOIN organizations o ON o.id = so.organization_id
      JOIN upstream_source_roles r ON r.id = so.role_id
      WHERE so.source_id = 'ezecom-legacy-rtmp' ORDER BY r.id
    `).all() as { name: string; role_id: string }[];
    const ezecomRoles = rows.filter(r => r.name === 'EZECOM').map(r => r.role_id);
    expect(ezecomRoles).toEqual(['CAMERA_OPERATOR', 'INFRASTRUCTURE_OWNER', 'INSTALLER']);
    expect(rows.some(r => r.name === 'CTN (Cambodian Television Network)')).toBe(true);
    db.close();
  });

  it('correlates the live Wowza origin to the catalogue camera', () => {
    const db = freshDb();
    const row = db.prepare(
      "SELECT catalogue_id, status FROM cctv_source_cameras WHERE source_id='fn-wowza-origin'",
    ).get() as { catalogue_id: string; status: string };
    expect(row.catalogue_id).toBe('kh-freshnews-tv');
    expect(row.status).toBe('live');
    db.close();
  });

  it('keeps the 11 EZECOM legacy cameras as inactive, uncatalogued refs', () => {
    const db = freshDb();
    const rows = db.prepare(
      "SELECT camera_ref, catalogue_id, status FROM cctv_source_cameras WHERE source_id='ezecom-legacy-rtmp' ORDER BY camera_ref",
    ).all() as { camera_ref: string; catalogue_id: string | null; status: string }[];
    expect(rows).toHaveLength(11);
    expect(rows.every(r => r.status === 'inactive' && r.catalogue_id === null)).toBe(true);
    db.close();
  });
});

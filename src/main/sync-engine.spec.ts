// BE-043 (Phase BE-D1): test logic nền sync — idmap, LWW, echo-skip,
// push-gate (chặn khi chưa có lot), worker bỏ qua khi offline.
// DB test dùng `node:sqlite` built-in (DatabaseSync, cast về AppDb) thay vì
// better-sqlite3 — native binding của repo build cho Node khác, không load được
// dưới system node (quy ước spec repo: không đụng better-sqlite3 trực tiếp).
// API dùng chung (prepare/get/run/all/exec) tương thích cho mọi câu lệnh ở đây.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppDb } from './db';

// `node:sqlite` qua createRequire runtime — vitest 2.1.9/vite-node externalize
// sai `import ... from 'node:sqlite'` ("Failed to load url sqlite"), trong khi
// require runtime resolve thẳng builtin của Node. Types giữ qua typeof import.
// (Dùng package.json làm mốc resolve thay vì import.meta.url — tsconfig là
// CommonJS nên import.meta không compile được.)
const requireNode = createRequire(path.join(process.cwd(), 'package.json'));
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
import { loadParkingSettings } from './app-config';
import { deviceShortId, getOrCreateDeviceId } from './sync-device';
import {
  deriveZoneCode,
  extractDevTag,
  findLocalId,
  getLastPull,
  getPendingCount,
  isEchoRecord,
  pbSpotStatusToLocal,
  pbVehicleToLocalAllowed,
  pbZoneStatusToLocal,
  resolveLww,
  saveIdmap,
  setLastPull,
  upsertPulledSpot,
  upsertPulledZone,
} from './sync-engine';
import { canPush, runSyncOnce } from './sync-worker';
import { requirePbParkingLot } from './pb-client';

const ROOT = path.join(__dirname, '..', '..');

function memDb(): AppDb {
  // Gán `.name` giả trong tmpdir trống để app-config (load/save theo dir của
  // DB) hermetic — không đọc/ghi nhầm D:/DA/app-config.json của máy dev.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be043-mem-'));
  const db = new DatabaseSync(':memory:') as unknown as AppDb;
  (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
  const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
  execSql('PRAGMA foreign_keys = ON');
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
  return db;
}

function fakeFileDb(): { db: AppDb; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be043-'));
  const db = { name: path.join(dir, 'parking.db') } as unknown as AppDb;
  return { db, dir };
}

const DEV_A = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const DEV_B = 'bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb';

describe('migration-015 sync foundation', () => {
  it('tạo đủ 3 bảng + index, chạy lại N lần không lỗi (idempotent)', () => {
    const db = memDb();
    const sql = fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8');
    db.exec(sql); // lần 2
    for (const t of ['sync_outbox', 'sync_state', 'sync_idmap']) {
      const row = db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
        .get(t) as { name: string } | undefined;
      expect(row?.name).toBe(t);
    }
    const idx = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_outbox_pending'`)
      .get() as { name: string } | undefined;
    expect(idx?.name).toBe('idx_outbox_pending');
  });

  it('CHECK entity/op chặn giá trị lạ', () => {
    const db = memDb();
    expect(() =>
      db.prepare(`INSERT INTO sync_outbox (entity, entity_id, op) VALUES ('bogus', 1, 'upsert')`).run(),
    ).toThrow();
    expect(() =>
      db.prepare(`INSERT INTO sync_outbox (entity, entity_id, op) VALUES ('zones', 1, 'bogus')`).run(),
    ).toThrow();
  });
});

describe('device_id (1 lần/máy, lưu app_config)', () => {
  it('sinh UUID 1 lần, gọi lại giữ nguyên, load lại giữ nguyên', () => {
    const { db } = fakeFileDb();
    const a = getOrCreateDeviceId(db);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(getOrCreateDeviceId(db)).toBe(a);
    expect(loadParkingSettings(db).device_id).toBe(a);
    expect(deviceShortId(a)).toHaveLength(8);
  });
});

describe('LWW + device (pb-sync-plan §2.3)', () => {
  it('mới hơn (>60s) thắng', () => {
    expect(resolveLww('2026-12-05 10:00:00', '2026-12-05 10:05:00', DEV_A)).toBe('remote');
    expect(resolveLww('2026-12-05 10:05:00', '2026-12-05 10:00:00', DEV_A)).toBe('local');
  });
  it('chênh < 60s → server thắng kể cả local mới hơn', () => {
    expect(resolveLww('2026-12-05 10:00:30', '2026-12-05 10:00:00', DEV_A)).toBe('remote');
    expect(resolveLww('2026-12-05 10:00:00', '2026-12-05 10:00:30', DEV_A)).toBe('remote');
  });
  it('timestamp bằng nhau → device nhỏ thắng', () => {
    const t = '2026-12-05 10:00:00';
    expect(resolveLww(t, t, DEV_B, 'aaaaaaaa')).toBe('remote');
    expect(resolveLww(t, t, DEV_A, 'bbbbbbbb')).toBe('local');
  });
  it('giờ hỏng 1 bên → bên còn lại thắng', () => {
    expect(resolveLww('not-a-time', '2026-12-05 10:00:00', DEV_A)).toBe('remote');
    expect(resolveLww('2026-12-05 10:00:00', 'not-a-time', DEV_A)).toBe('local');
  });
  it('echo-skip: note chứa tag của chính máy → true', () => {
    expect(isEchoRecord(`ghi chú [DEV:${deviceShortId(DEV_A)}]`, DEV_A)).toBe(true);
    expect(isEchoRecord('ghi chú thường', DEV_A)).toBe(false);
    expect(isEchoRecord(`[DEV:${deviceShortId(DEV_B)}]`, DEV_A)).toBe(false);
    expect(extractDevTag('[DEV:ABCDEF12] rest')).toBe('abcdef12');
  });
});

describe('idmap + state + outbox store', () => {
  it('save/find/ghi đè idmap', () => {
    const db = memDb();
    expect(findLocalId(db, 'zones', 'pbc_x')).toBeNull();
    saveIdmap(db, 'zones', 3, 'pbc_x');
    expect(findLocalId(db, 'zones', 'pbc_x')).toBe(3);
    saveIdmap(db, 'zones', 5, 'pbc_x');
    expect(findLocalId(db, 'zones', 'pbc_x')).toBe(5);
  });
  it('last_pull null → set → get', () => {
    const db = memDb();
    expect(getLastPull(db, 'zones')).toBeNull();
    setLastPull(db, 'zones', '2026-12-05 10:00:00.000Z');
    expect(getLastPull(db, 'zones')).toBe('2026-12-05 10:00:00.000Z');
  });
  it('pending count chỉ đếm synced_at NULL', () => {
    const db = memDb();
    expect(getPendingCount(db)).toBe(0);
    db.prepare(`INSERT INTO sync_outbox (entity, entity_id, op) VALUES ('zones', 1, 'upsert')`).run();
    db.prepare(
      `INSERT INTO sync_outbox (entity, entity_id, op, synced_at) VALUES ('spots', 2, 'upsert', '2026-12-05 10:00:00')`,
    ).run();
    expect(getPendingCount(db)).toBe(1);
  });
});

describe('mapping server → local (§1.1 parity pb-client)', () => {
  it('zone status/vehicle/spot status', () => {
    expect(pbZoneStatusToLocal('active')).toBe(1);
    expect(pbZoneStatusToLocal('inactive')).toBe(0);
    expect(pbZoneStatusToLocal('bogus')).toBe(0);
    expect(pbVehicleToLocalAllowed('car')).toBe('car');
    expect(pbVehicleToLocalAllowed('motorbike')).toBe('motorbike');
    expect(pbVehicleToLocalAllowed('e_bike')).toBe('both');
    expect(pbSpotStatusToLocal('empty')).toBe('available');
    expect(pbSpotStatusToLocal('occupied')).toBe('occupied');
    expect(deriveZoneCode('pbc_abc123XYZ').length).toBeLessThanOrEqual(10);
  });
});

describe('upsert pull zones', () => {
  it('insert mới + giữ idempotent (cùng localId, giá local giữ)', () => {
    const db = memDb();
    const r1 = upsertPulledZone(
      db,
      { id: 'pbc_z1', name: 'Khu Mới', capacity: 50, status: 'active', vehicle_type: 'car', updated: '2026-12-05 10:00:00.000Z' },
      DEV_A,
    );
    expect(r1.action).toBe('inserted');
    expect(r1.localId).not.toBeNull();
    const row = db.prepare(`SELECT * FROM parking_zones WHERE id=?`).get(r1.localId) as {
      name: string;
      price_per_hour: number;
    };
    expect(row.name).toBe('Khu Mới');
    expect(row.price_per_hour).toBe(0); // giá local-only, không đè
    // Lần 2 cùng snapshot → remote thắng (<60s) → updated, cùng localId
    const r2 = upsertPulledZone(
      db,
      { id: 'pbc_z1', name: 'Khu Mới', capacity: 50, status: 'active', vehicle_type: 'car', updated: '2026-12-05 10:00:00.000Z' },
      DEV_A,
    );
    expect(r2.localId).toBe(r1.localId);
  });
  it('local mới hơn hẳn (>60s) → skipped-lww, giữ tên local', () => {
    const db = memDb();
    const r1 = upsertPulledZone(
      db,
      { id: 'pbc_z2', name: 'Tên server', capacity: 10, status: 'active', vehicle_type: 'car', updated: '2020-01-01 00:00:00.000Z' },
      DEV_A,
    );
    db.prepare(`UPDATE parking_zones SET name=?, updated_at='2026-12-05 10:00:00' WHERE id=?`).run(
      'Tên quầy sửa',
      r1.localId,
    );
    const r2 = upsertPulledZone(
      db,
      { id: 'pbc_z2', name: 'Tên server', capacity: 10, status: 'active', vehicle_type: 'car', updated: '2020-01-01 00:00:00.000Z' },
      DEV_A,
    );
    expect(r2.action).toBe('skipped-lww');
    const row = db.prepare(`SELECT name FROM parking_zones WHERE id=?`).get(r1.localId) as { name: string };
    expect(row.name).toBe('Tên quầy sửa');
  });
  it('echo của chính máy → skipped-echo', () => {
    const db = memDb();
    const r = upsertPulledZone(
      db,
      { id: 'pbc_z3', name: 'X', capacity: 5, status: 'active', vehicle_type: 'car', note: `[DEV:${deviceShortId(DEV_A)}]` },
      DEV_A,
    );
    expect(r.action).toBe('skipped-echo');
    expect(r.localId).toBeNull();
  });
  it('remote id rỗng → skipped-invalid', () => {
    const db = memDb();
    expect(upsertPulledZone(db, { id: '' }, DEV_A).action).toBe('skipped-invalid');
  });
});

describe('upsert pull spots', () => {
  it('zone cha chưa map → skipped-no-parent; map xong → inserted', () => {
    const db = memDb();
    const s1 = upsertPulledSpot(db, { id: 'pbc_s1', zone: 'pbc_z9', code: 'A-01', status: 'empty' }, DEV_A);
    expect(s1.action).toBe('skipped-no-parent');
    upsertPulledZone(db, { id: 'pbc_z9', name: 'Khu Z9', capacity: 10, status: 'active', vehicle_type: 'car' }, DEV_A);
    const s2 = upsertPulledSpot(
      db,
      { id: 'pbc_s1', zone: 'pbc_z9', code: 'A-01', status: 'empty', updated: '2026-12-05 10:00:00.000Z' },
      DEV_A,
    );
    expect(s2.action).toBe('inserted');
    const row = db.prepare(`SELECT spot_number, status FROM parking_spots WHERE id=?`).get(s2.localId) as {
      spot_number: string;
      status: string;
    };
    expect(row.spot_number).toBe('A-01');
    expect(row.status).toBe('available'); // empty → available
  });
  it('chỗ còn xe parked → giữ occupied (updated-derived, ngoại lệ §2.3)', () => {
    const db = memDb();
    const z = upsertPulledZone(db, { id: 'pbc_z8', name: 'Khu Z8', capacity: 10, status: 'active', vehicle_type: 'car' }, DEV_A);
    const s = upsertPulledSpot(db, { id: 'pbc_s8', zone: 'pbc_z8', code: 'B-01', status: 'empty' }, DEV_A);
    const veh = db
      .prepare(`INSERT INTO vehicles (license_plate, vehicle_type) VALUES ('99A-11111', 'car')`)
      .run();
    db.prepare(
      `INSERT INTO parking_sessions (ticket_code, vehicle_id, spot_id, zone_id, status, hourly_rate_applied, daily_rate_applied)
       VALUES ('T-20261205-0001', ?, ?, ?, 'parked', 5000, 50000)`,
    ).run(Number(veh.lastInsertRowid), s.localId, z.localId);
    db.prepare(`UPDATE parking_spots SET status='occupied' WHERE id=?`).run(s.localId);
    const r = upsertPulledSpot(
      db,
      { id: 'pbc_s8', zone: 'pbc_z8', code: 'B-01', status: 'empty', updated: '2027-01-01 00:00:00.000Z' },
      DEV_A,
    );
    expect(r.action).toBe('updated-derived');
    const row = db.prepare(`SELECT status FROM parking_spots WHERE id=?`).get(s.localId) as { status: string };
    expect(row.status).toBe('occupied');
  });
});

describe('push gate + worker skip (BE-D1)', () => {
  it('chưa cấu hình lot → requirePbParkingLot chặn, canPush=false', () => {
    const { db } = fakeFileDb(); // app-config.json mới → pb_parking_lot null
    expect(() => requirePbParkingLot(db)).toThrow(/parking_lot/);
    expect(canPush(db)).toBe(false);
  });
  it('worker bỏ qua khi offline (không gọi pull)', async () => {
    const db = memDb();
    let pulled = false;
    const r = await runSyncOnce(db, {
      getStatus: async () => ({
        online: false,
        mode: 'local-first',
        pb_url: 'https://x.test',
        latency_ms: null,
        parking_lot: null,
      }),
      listCollection: async () => {
        pulled = true;
        return [];
      },
    });
    expect(r.ran).toBe(false);
    expect(r.reason).toBe('offline');
    expect(pulled).toBe(false);
  });
  it('worker bỏ qua khi chưa cấu hình lot (online nhưng no-lot)', async () => {
    const db = memDb();
    // memDb :memory: → configPathForDb rơi về cwd, pb_parking_lot null → no-lot
    const r = await runSyncOnce(db, {
      getStatus: async () => ({
        online: true,
        mode: 'local-first',
        pb_url: 'https://x.test',
        latency_ms: 5,
        parking_lot: null,
      }),
      listCollection: async () => [],
    });
    expect(r.ran).toBe(false);
    expect(r.reason).toBe('no-lot');
  });
  it('online + đủ lot → pull zones/spots, cập nhật last_pull + log', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be043-e2e-'));
    const fileDb = new DatabaseSync(path.join(dir, 'parking.db')) as unknown as AppDb;
    // node:sqlite không có `.name` như better-sqlite3 — gán tay để sync-logger
    // (đọc dirname từ `.name`, pattern fakeDb quen thuộc của repo) tìm đúng dir.
    (fileDb as unknown as { name: string }).name = path.join(dir, 'parking.db');
    const execSql = (s: string): void =>
      (fileDb as unknown as { exec: (q: string) => void }).exec(s);
    execSql('PRAGMA foreign_keys = ON');
    execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
    execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
    const db = fileDb;
    const { saveParkingSettings } = await import('./app-config');
    saveParkingSettings(db, { pb_url: 'https://x.test', pb_parking_lot: 'pbc_lot1' });
    expect(canPush(db)).toBe(true);

    const r = await runSyncOnce(db, {
      getStatus: async () => ({
        online: true,
        mode: 'local-first',
        pb_url: 'https://x.test',
        latency_ms: 5,
        parking_lot: 'pbc_lot1',
      }),
      listCollection: async (_d, collection) => {
        if (collection === 'zones') {
          return [
            {
              id: 'pbc_ez1',
              name: 'Khu E2E',
              capacity: 20,
              status: 'active',
              vehicle_type: 'car',
              updated: '2026-12-05 09:00:00.000Z',
            },
          ];
        }
        return [
          {
            id: 'pbc_es1',
            zone: 'pbc_ez1',
            code: 'E-01',
            status: 'occupied',
            updated: '2026-12-05 09:01:00.000Z',
          },
        ];
      },
    });
    expect(r.ran).toBe(true);
    expect(r.reason).toBe('ok');
    expect(r.pulled).toEqual({ zones: 1, spots: 1, reservations: 0 });
    expect(r.pending).toBe(0);
    expect(getLastPull(db, 'zones')).toBe('2026-12-05 09:00:00.000Z');
    expect(getLastPull(db, 'spots')).toBe('2026-12-05 09:01:00.000Z');
    const zoneRow = db.prepare(`SELECT name FROM parking_zones WHERE code LIKE 'PB%'`).get() as {
      name: string;
    };
    expect(zoneRow.name).toBe('Khu E2E');
    // Log file cạnh DB, chỉ entity+id+status (không payload nhạy cảm)
    const logPath = path.join(dir, `sync-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}${String(new Date().getDate()).padStart(2, '0')}.log`);
    const log = fs.readFileSync(logPath, 'utf8');
    expect(log).toContain('entity=zones id=pbc_ez1 status=inserted');
    expect(log).toContain('entity=spots id=pbc_es1 status=inserted');
    expect(log).not.toContain('Khu E2E');
    db.close();
  });
});

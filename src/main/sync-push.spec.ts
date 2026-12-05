// BE-044 (Phase BE-D2): test worker push outbox — idempotency, không mất row khi
// lỗi, 403 → permanent, thứ tự zones→spots, customer inline cho vehicle/pass,
// delete idmap, và cap lỗi/phiên.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppDb } from './db';
import type { MonthlyPass, ParkingSpot, ParkingZone, Vehicle } from '../shared/types';
import {
  enqueuePassUpsert,
  enqueueSpotDelete,
  enqueueSpotUpsert,
  enqueueVehicleUpsert,
  enqueueZoneDelete,
  enqueueZoneUpsert,
  findRemoteId,
  getPendingOutbox,
  isPermanentOutboxError,
} from './sync-outbox';
import { saveIdmap } from './sync-engine';
import { MAX_OUTBOX_ATTEMPTS_PER_SESSION, pushOutboxOnce, resetPushSessionState, type PushDeps } from './sync-push';

const requireNode = createRequire(path.join(process.cwd(), 'package.json'));
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
const ROOT = path.join(__dirname, '..', '..');

const DEV_A = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const LOT = 'pbc_lot1';

function memDb(): AppDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be044-push-'));
  const db = new DatabaseSync(':memory:') as unknown as AppDb;
  (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
  const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
  execSql('PRAGMA foreign_keys = ON');
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
  return db;
}

function insertZone(db: AppDb): ParkingZone {
  const r = db
    .prepare(
      `INSERT INTO parking_zones (code, name, vehicle_type_allowed, capacity, price_per_hour, price_per_day, is_active)
       VALUES ('A', 'Khu A', 'both', 50, 5000, 50000, 1)`,
    )
    .run();
  return db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(r.lastInsertRowid) as ParkingZone;
}

function insertSpot(db: AppDb, zoneId: number): ParkingSpot {
  const r = db.prepare(`INSERT INTO parking_spots (zone_id, spot_number, status) VALUES (?, 'A-01', 'available')`).run(zoneId);
  return db.prepare(`SELECT * FROM parking_spots WHERE id = ?`).get(r.lastInsertRowid) as ParkingSpot;
}

function insertVehicle(db: AppDb): Vehicle {
  const r = db
    .prepare(`INSERT INTO vehicles (license_plate, vehicle_type, owner_name, owner_phone) VALUES ('51A-12345', 'car', 'A', '0901234567')`)
    .run();
  return db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(r.lastInsertRowid) as Vehicle;
}

function insertPass(db: AppDb, vehicleId: number): MonthlyPass {
  const r = db
    .prepare(
      `INSERT INTO monthly_passes
         (pass_code, vehicle_id, zone_id, customer_name, customer_phone, start_date, end_date, price, status)
       VALUES (?, ?, NULL, 'Khách', '0901234567', '2026-01-01', '2026-02-01', 300000, 'pending')`,
    )
    .run(`MT-${Math.random().toString(36).slice(2, 8)}`, vehicleId);
  return db.prepare(`SELECT * FROM monthly_passes WHERE id = ?`).get(r.lastInsertRowid) as MonthlyPass;
}

interface Call {
  op: 'create' | 'update' | 'delete';
  entity: string;
  id?: string;
}

function makeDeps(opts: { throwOnce?: unknown; throwAlways?: unknown } = {}): { deps: PushDeps; calls: Call[] } {
  const calls: Call[] = [];
  let created = 0;
  let onceLeft = opts.throwOnce === undefined ? 0 : 1;
  const deps: PushDeps = {
    create: async (entity) => {
      calls.push({ op: 'create', entity });
      if (onceLeft > 0) {
        onceLeft -= 1;
        throw opts.throwOnce;
      }
      if (opts.throwAlways !== undefined) throw opts.throwAlways;
      created += 1;
      return { id: `pbc_${entity}_${created}` };
    },
    update: async (entity, remoteId) => {
      calls.push({ op: 'update', entity, id: remoteId });
    },
    delete: async (entity, remoteId) => {
      calls.push({ op: 'delete', entity, id: remoteId });
    },
  };
  return { deps, calls };
}

function outboxRows(db: AppDb): Array<{ id: number; synced_at: string | null; attempts: number; last_error: string | null }> {
  return db.prepare(`SELECT id, synced_at, attempts, last_error FROM sync_outbox ORDER BY id`).all() as Array<{
    id: number;
    synced_at: string | null;
    attempts: number;
    last_error: string | null;
  }>;
}

beforeEach(() => {
  resetPushSessionState();
});

describe('idempotency (§2.2)', () => {
  it('retry sau khi đã push → update, KHÔNG tạo record trùng', async () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);

    const { deps, calls } = makeDeps();
    const r1 = await pushOutboxOnce(db, LOT, deps);
    expect(r1.pushed).toBe(1);
    expect(findRemoteId(db, 'zones', z.id)).toBe('pbc_zones_1');
    expect(outboxRows(db)[0].synced_at).not.toBeNull();

    // Sửa zone lần nữa → enqueue upsert mới; push lại phải PATCH record cũ.
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const r2 = await pushOutboxOnce(db, LOT, deps);
    expect(r2.pushed).toBe(1);
    expect(calls.filter((c) => c.op === 'create')).toHaveLength(1); // vẫn chỉ 1 create
    expect(calls.filter((c) => c.op === 'update')).toHaveLength(1);
    expect(calls.find((c) => c.op === 'update')?.id).toBe('pbc_zones_1');
  });
});

describe('lỗi không mất row', () => {
  it('push fail → giữ row pending + attempts++, lần sau thành công', async () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);

    const netErr = Object.assign(new Error('fetch failed'), { status: undefined });
    const fail = makeDeps({ throwAlways: netErr });
    const r1 = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r1.failed).toBe(1);
    expect(r1.pushed).toBe(0);
    const row1 = outboxRows(db)[0];
    expect(row1.synced_at).toBeNull(); // không mất row
    expect(row1.attempts).toBe(1);
    expect(row1.last_error).toBeTruthy();
    expect(findRemoteId(db, 'zones', z.id)).toBeNull();

    // Server hồi phục → push lại thành công, ghi idmap + synced_at.
    const ok = makeDeps();
    const r2 = await pushOutboxOnce(db, LOT, ok.deps);
    expect(r2.pushed).toBe(1);
    expect(findRemoteId(db, 'zones', z.id)).toBe('pbc_zones_1');
    expect(outboxRows(db)[0].synced_at).not.toBeNull();
  });
});

describe('403 → đánh dấu vĩnh viễn, không retry storm', () => {
  it('403 → [PERMANENT], batch sau bỏ qua không gọi lại', async () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);

    const forbidden = Object.assign(new Error('forbidden'), { status: 403 });
    const fail = makeDeps({ throwAlways: forbidden });
    const r1 = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r1.permanent).toBe(1);
    const row = outboxRows(db)[0];
    expect(isPermanentOutboxError(row.last_error)).toBe(true);
    expect(row.synced_at).toBeNull();

    // Batch sau: row permanent bị lọc khỏi danh sách pending → không gọi create nữa.
    const r2 = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r2.permanent).toBe(0);
    expect(r2.pushed).toBe(0);
    expect(fail.calls.filter((c) => c.op === 'create')).toHaveLength(1); // chỉ lần đầu
  });
});

describe('thứ tự + defer dependency (§2.4)', () => {
  it('zones trước spots', async () => {
    const db = memDb();
    const z = insertZone(db);
    const s = insertSpot(db, z.id);
    enqueueSpotUpsert(db, s, LOT, DEV_A);
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const { deps, calls } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(2);
    const creates = calls.filter((c) => c.op === 'create').map((c) => c.entity);
    expect(creates).toEqual(['zones', 'spots']);
  });

  it('spot khi zone chưa push → deferred, batch sau push được', async () => {
    const db = memDb();
    const z = insertZone(db);
    const s = insertSpot(db, z.id);
    enqueueSpotUpsert(db, s, LOT, DEV_A); // chỉ spot, zone chưa enqueue

    const { deps } = makeDeps();
    const r1 = await pushOutboxOnce(db, LOT, deps);
    expect(r1.skipped).toBe(1);
    expect(r1.pushed).toBe(0);
    expect(getPendingOutbox(db)).toHaveLength(1);

    // Enqueue zone rồi push lại → zone tạo trước, spot map được → push.
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const r2 = await pushOutboxOnce(db, LOT, deps);
    expect(r2.pushed).toBe(2);
    expect(getPendingOutbox(db)).toHaveLength(0);
  });
});

describe('customer inline cho vehicle + pass', () => {
  it('tạo customer cho vehicle (key dương) và pass (key âm), idmap đủ', async () => {
    const db = memDb();
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id);
    enqueueVehicleUpsert(db, v, LOT, DEV_A);
    enqueuePassUpsert(db, pass, LOT, DEV_A);

    const { deps, calls } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(2);
    // customer vehicle (key = vehicle.id) + customer pass (key = -pass.id)
    expect(findRemoteId(db, 'customers', v.id)).not.toBeNull();
    expect(findRemoteId(db, 'customers', -pass.id)).not.toBeNull();
    expect(findRemoteId(db, 'vehicles', v.id)).not.toBeNull();
    expect(findRemoteId(db, 'passes', pass.id)).not.toBeNull();
    // customers tạo trước vehicles/passes
    const creates = calls.filter((c) => c.op === 'create').map((c) => c.entity);
    expect(creates.indexOf('customers')).toBeLessThan(creates.indexOf('vehicles'));
    expect(creates.indexOf('customers')).toBeLessThan(creates.indexOf('passes'));
  });

  it('pass không hook (xe đã có sẵn) vẫn ensure vehicle trước', async () => {
    const db = memDb();
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id);
    enqueuePassUpsert(db, pass, LOT, DEV_A); // chỉ pass
    const { deps } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(1);
    expect(findRemoteId(db, 'vehicles', v.id)).not.toBeNull(); // ensureVehicleRemote
    expect(findRemoteId(db, 'passes', pass.id)).not.toBeNull();
  });
});

describe('delete', () => {
  it('xoá record remote theo idmap rồi gỡ idmap + synced', async () => {
    const db = memDb();
    const z = insertZone(db);
    saveIdmap(db, 'zones', z.id, 'pbc_zold');
    enqueueZoneDelete(db, z.id, DEV_A);
    const { deps, calls } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(1);
    expect(calls.find((c) => c.op === 'delete')?.id).toBe('pbc_zold');
    expect(findRemoteId(db, 'zones', z.id)).toBeNull();
    expect(outboxRows(db)[0].synced_at).not.toBeNull();
  });

  it('delete chưa từng push (no idmap) → noop, không gọi delete, đánh synced', async () => {
    const db = memDb();
    const s = insertSpot(db, insertZone(db).id);
    enqueueSpotDelete(db, s.id, DEV_A);
    const { deps, calls } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(0);
    expect(calls.filter((c) => c.op === 'delete')).toHaveLength(0);
    expect(outboxRows(db)[0].synced_at).not.toBeNull(); // noop cũng đóng row
  });
});

describe('cap lỗi/phiên', () => {
  it(`lỗi ≥ ${MAX_OUTBOX_ATTEMPTS_PER_SESSION} lần/phiên → batch sau bỏ qua`, async () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const netErr = Object.assign(new Error('timeout'));
    const fail = makeDeps({ throwAlways: netErr });

    // 5 lần đầu vẫn thử (mỗi lần failed=1).
    for (let i = 0; i < MAX_OUTBOX_ATTEMPTS_PER_SESSION; i++) {
      const r = await pushOutboxOnce(db, LOT, fail.deps);
      expect(r.failed).toBe(1);
    }
    // Lần thứ 6: đã chạm cap → skipped, KHÔNG gọi create lần nữa.
    const r6 = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r6.skipped).toBe(1);
    expect(r6.failed).toBe(0);
    expect(fail.calls.filter((c) => c.op === 'create')).toHaveLength(MAX_OUTBOX_ATTEMPTS_PER_SESSION);
  });
});

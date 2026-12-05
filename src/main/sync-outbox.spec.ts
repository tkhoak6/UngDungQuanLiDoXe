// BE-044 (Phase BE-D2): test outbox enqueue + payload mapping cho reference data.
// DB test dùng `node:sqlite` built-in (DatabaseSync, cast về AppDb) — native
// better-sqlite3 của repo không load dưới system node (quy ước sync-engine.spec).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppDb } from './db';
import type { MonthlyPass, ParkingSpot, ParkingZone, Vehicle } from '../shared/types';
import {
  buildPassNote,
  buildPassPayload,
  buildSpotPayload,
  buildVehiclePayload,
  buildZonePayload,
  enqueuePassUpsert,
  enqueueSpotDelete,
  enqueueSpotUpsert,
  enqueueVehicleIfNeeded,
  enqueueVehicleUpsert,
  enqueueZoneDelete,
  enqueueZoneUpsert,
  findRemoteId,
  getPendingOutbox,
  isPermanentOutboxError,
  markOutboxError,
  markOutboxSynced,
  monthsBetween,
  passTypeToPb,
  removeIdmap,
  zoneVehicleTypeToPb,
} from './sync-outbox';
import { saveIdmap } from './sync-engine';
import { deviceShortId } from './sync-device';

const requireNode = createRequire(path.join(process.cwd(), 'package.json'));
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
const ROOT = path.join(__dirname, '..', '..');

const DEV_A = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const LOT = 'pbc_lot1';

function memDb(): AppDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be044-outbox-'));
  const db = new DatabaseSync(':memory:') as unknown as AppDb;
  (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
  const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
  execSql('PRAGMA foreign_keys = ON');
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
  return db;
}

function insertZone(db: AppDb, over: Partial<{ code: string; allowed: string; active: number }> = {}): ParkingZone {
  const r = db
    .prepare(
      `INSERT INTO parking_zones (code, name, vehicle_type_allowed, capacity, price_per_hour, price_per_day, is_active)
       VALUES (?, ?, ?, 50, 5000, 50000, ?)`,
    )
    .run(over.code ?? 'A', 'Khu A', over.allowed ?? 'both', over.active ?? 1);
  return db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(r.lastInsertRowid) as ParkingZone;
}

function insertSpot(db: AppDb, zoneId: number, status = 'available'): ParkingSpot {
  const r = db
    .prepare(`INSERT INTO parking_spots (zone_id, spot_number, status) VALUES (?, ?, ?)`)
    .run(zoneId, 'A-01', status);
  return db.prepare(`SELECT * FROM parking_spots WHERE id = ?`).get(r.lastInsertRowid) as ParkingSpot;
}

function insertVehicle(db: AppDb): Vehicle {
  const r = db
    .prepare(`INSERT INTO vehicles (license_plate, vehicle_type, owner_name, owner_phone) VALUES (?, ?, ?, ?)`)
    .run('51A-12345', 'car', '  Nguyễn Văn A ', '0901234567');
  return db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(r.lastInsertRowid) as Vehicle;
}

function insertPass(db: AppDb, vehicleId: number, status = 'pending', cancelReason: string | null = null): MonthlyPass {
  const r = db
    .prepare(
      `INSERT INTO monthly_passes
         (pass_code, vehicle_id, zone_id, customer_name, customer_phone, start_date, end_date, price, status, cancel_reason)
       VALUES (?, ?, NULL, ?, ?, '2026-01-01', '2026-02-01', 300000, ?, ?)`,
    )
    .run(`MT-${Math.random().toString(36).slice(2, 8)}`, vehicleId, 'Khách', '0901234567', status, cancelReason);
  return db.prepare(`SELECT * FROM monthly_passes WHERE id = ?`).get(r.lastInsertRowid) as MonthlyPass;
}

function outboxRows(db: AppDb): Array<{ entity: string; entity_id: number; op: string; payload: string }> {
  return db
    .prepare(`SELECT entity, entity_id, op, payload FROM sync_outbox ORDER BY id`)
    .all() as Array<{ entity: string; entity_id: number; op: string; payload: string }>;
}

describe('enum + kỳ hạn helpers (§2.5)', () => {
  it('zone vehicle_type_allowed → server vehicle_type', () => {
    expect(zoneVehicleTypeToPb('car')).toBe('car');
    expect(zoneVehicleTypeToPb('motorbike')).toBe('motorbike');
    expect(zoneVehicleTypeToPb('both')).toBe('motorbike'); // both → chọn 1 + cờ BOTH
  });
  it('monthsBetween + passType', () => {
    expect(monthsBetween('2026-01-01', '2026-02-01')).toBe(1);
    expect(monthsBetween('2026-01-01', '2026-04-01')).toBe(3);
    expect(monthsBetween('2026-01-01', '2027-01-01')).toBe(12);
    expect(passTypeToPb('2026-01-01', '2026-02-01')).toBe('monthly');
    expect(passTypeToPb('2026-01-01', '2026-04-01')).toBe('quarterly');
    expect(passTypeToPb('2026-01-01', '2027-01-01')).toBe('yearly');
  });
});

describe('payload builders', () => {
  it('buildZonePayload: both → motorbike + floor_label có cờ BOTH', () => {
    const db = memDb();
    const z = insertZone(db, { code: 'B', allowed: 'both' });
    const p = buildZonePayload(z, LOT);
    expect(p.vehicle_type).toBe('motorbike');
    expect(p.floor_label).toBe('B|BOTH');
    expect(p.parking_lot).toBe(LOT);
    expect(p.status).toBe('active');
  });
  it('buildZonePayload: car giữ code thuần, inactive → status inactive', () => {
    const db = memDb();
    const z = insertZone(db, { code: 'C', allowed: 'car', active: 0 });
    const p = buildZonePayload(z, LOT);
    expect(p.vehicle_type).toBe('car');
    expect(p.floor_label).toBe('C');
    expect(p.status).toBe('inactive');
  });
  it('buildSpotPayload: code=spot_number, status map, note [DEV]', () => {
    const db = memDb();
    const z = insertZone(db);
    const s = insertSpot(db, z.id, 'available');
    const p = buildSpotPayload(s, z, LOT, deviceShortId(DEV_A));
    expect(p.code).toBe('A-01');
    expect(p.zone_local_id).toBe(z.id);
    expect(p.status).toBe('empty'); // available → empty
    expect(p.note).toBe(`[DEV:${deviceShortId(DEV_A)}]`);
  });
  it('buildVehiclePayload: owner trim + vehicle_type', () => {
    const db = memDb();
    const v = insertVehicle(db);
    const p = buildVehiclePayload(v, LOT);
    expect(p.license_plate).toBe('51A-12345');
    expect(p.vehicle_type).toBe('car');
    expect(p.customer_name).toBe('Nguyễn Văn A'); // trim
    expect(p.customer_phone).toBe('0901234567');
  });
  it('buildPassPayload: pending → unpaid, note [LOCAL], customer_key âm', () => {
    const db = memDb();
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id, 'pending');
    const p = buildPassPayload(pass, v, LOT, deviceShortId(DEV_A));
    expect(p.status).toBe('pending');
    expect(p.payment_status).toBe('unpaid');
    expect(p.customer_key).toBe(-pass.id); // âm — không đụng key customer của vehicle
    expect(p.pass_type).toBe('monthly');
    expect(p.note.startsWith(`[LOCAL:${pass.pass_code}]`)).toBe(true);
    expect(p.note).toContain(`[DEV:${deviceShortId(DEV_A)}]`);
  });
  it('buildPassPayload: suspended → paid + status giữ nguyên', () => {
    const db = memDb();
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id, 'suspended');
    const p = buildPassPayload(pass, v, LOT, null);
    expect(p.status).toBe('suspended');
    expect(p.payment_status).toBe('paid');
  });
  it('buildPassNote: có lý do hủy → [CANCEL:...]', () => {
    const note = buildPassNote({ pass_code: 'MT-1', cancel_reason: 'khách yêu cầu' }, 'deadbeef');
    expect(note).toContain('[LOCAL:MT-1]');
    expect(note).toContain('[CANCEL:khách yêu cầu]');
    expect(note).toContain('[DEV:deadbeef]');
  });
});

describe('enqueue: đúng 1 row mỗi thao tác ghi', () => {
  it('zone upsert/delete, spot upsert/delete, vehicle, pass', () => {
    const db = memDb();
    const z = insertZone(db);
    const s = insertSpot(db, z.id);
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id);

    enqueueZoneUpsert(db, z, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(1);
    enqueueSpotUpsert(db, s, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(2);
    enqueueVehicleUpsert(db, v, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(3);
    enqueuePassUpsert(db, pass, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(4);
    enqueueSpotDelete(db, s.id, DEV_A);
    enqueueZoneDelete(db, z.id, DEV_A);
    expect(outboxRows(db)).toHaveLength(6);

    const rows = outboxRows(db);
    expect(rows[0]).toMatchObject({ entity: 'zones', entity_id: z.id, op: 'upsert' });
    expect(rows[1]).toMatchObject({ entity: 'spots', entity_id: s.id, op: 'upsert' });
    expect(rows[2]).toMatchObject({ entity: 'vehicles', entity_id: v.id, op: 'upsert' });
    expect(rows[3]).toMatchObject({ entity: 'passes', entity_id: pass.id, op: 'upsert' });
    expect(rows[4]).toMatchObject({ entity: 'spots', entity_id: s.id, op: 'delete' });
    expect(rows[5]).toMatchObject({ entity: 'zones', entity_id: z.id, op: 'delete' });
  });

  it('payload JSON map đúng shape server (zone both)', () => {
    const db = memDb();
    const z = insertZone(db, { allowed: 'both' });
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const payload = JSON.parse(outboxRows(db)[0].payload) as Record<string, unknown>;
    expect(payload).toMatchObject({
      parking_lot: LOT,
      name: 'Khu A',
      vehicle_type: 'motorbike',
      status: 'active',
      floor_label: 'A|BOTH',
    });
  });

  it('enqueueVehicleIfNeeded: chỉ 1 row khi pending, 0 khi đã có idmap', () => {
    const db = memDb();
    const v = insertVehicle(db);
    enqueueVehicleIfNeeded(db, v, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(1);
    // Gọi lại khi row còn pending → không thêm (tránh spam).
    enqueueVehicleIfNeeded(db, v, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(1);
    // Đã push (có idmap) → không enqueue nữa.
    db.prepare(`UPDATE sync_outbox SET synced_at = datetime('now')`).run();
    saveIdmap(db, 'vehicles', v.id, 'pbc_veh1');
    enqueueVehicleIfNeeded(db, v, LOT, DEV_A);
    expect(outboxRows(db)).toHaveLength(1);
  });
});

describe('outbox store helpers', () => {
  it('getPendingOutbox bỏ row đã sync; markOutboxSynced', () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const [row] = getPendingOutbox(db);
    expect(row.synced_at).toBeNull();
    markOutboxSynced(db, row.id);
    expect(getPendingOutbox(db)).toHaveLength(0);
  });
  it('markOutboxError permanent → prefix [PERMANENT], attempts++', () => {
    const db = memDb();
    const z = insertZone(db);
    enqueueZoneUpsert(db, z, LOT, DEV_A);
    const [row] = getPendingOutbox(db);
    markOutboxError(db, row.id, 'HTTP 403', true);
    const after = db.prepare(`SELECT attempts, last_error FROM sync_outbox WHERE id = ?`).get(row.id) as {
      attempts: number;
      last_error: string;
    };
    expect(after.attempts).toBe(1);
    expect(isPermanentOutboxError(after.last_error)).toBe(true);
    expect(after.last_error.startsWith('[PERMANENT]')).toBe(true);
  });
  it('findRemoteId + removeIdmap', () => {
    const db = memDb();
    expect(findRemoteId(db, 'zones', 1)).toBeNull();
    saveIdmap(db, 'zones', 1, 'pbc_z1');
    expect(findRemoteId(db, 'zones', 1)).toBe('pbc_z1');
    removeIdmap(db, 'zones', 1);
    expect(findRemoteId(db, 'zones', 1)).toBeNull();
  });
});

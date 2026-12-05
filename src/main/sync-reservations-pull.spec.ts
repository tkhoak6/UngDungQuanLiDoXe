// BE-046 (Phase D3.5): PULL `reservations` từ mobile về desktop.
// - Worker pull (filter lot + updated) → upsert local qua sync_idmap + LWW §2.3.
// - Chống trùng: local đã có cùng biển + khung giờ chồng lấn (cùng zone) →
//   skipped-duplicate, giữ bản local (không tạo bản sao).
// - Xe chưa có local → tạo vehicle tối thiểu; user không khớp → user shell
//   dùng chung `mobile-sync` (không squat SĐT).
// - Row pull về phải dùng được NGAY ở luồng check-in hiện tại — verify bằng
//   test logic mô phỏng đúng guards của `sessions:check-in` (plate/phone/date/
//   expires/zone/spot).
// DB test dùng `node:sqlite` built-in (quy ước repo — xem sync-d3.spec.ts).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppDb } from './db';
import type { ParkingSpot, ParkingZone, Reservation, Vehicle } from '../shared/types';
import { deviceShortId } from './sync-device';
import {
  findLocalId,
  getLastPull,
  normalizePullDateTime,
  pbReservationStatusToLocalPull,
  PULL_RESERVATION_FALLBACK_USER,
  saveIdmap,
  splitReservationWindow,
  upsertPulledReservation,
  type PbReservationRecord,
} from './sync-engine';
import { runSyncOnce } from './sync-worker';

const requireNode = createRequire(path.join(process.cwd(), 'package.json'));
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
const ROOT = path.join(__dirname, '..', '..');

const DEV_A = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const LOT = 'pbc_lot1';
const ZONE_REMOTE = 'pbc_zone_1';
const SPOT_REMOTE = 'pbc_spot_1';

function memDb(): AppDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be046-respull-'));
  const db = new DatabaseSync(':memory:') as unknown as AppDb;
  (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
  const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
  execSql('PRAGMA foreign_keys = ON');
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
  return db;
}

function insertZone(db: AppDb, code = 'A'): ParkingZone {
  const r = db
    .prepare(
      `INSERT INTO parking_zones (code, name, vehicle_type_allowed, capacity, price_per_hour, price_per_day, is_active)
       VALUES (?, 'Khu A', 'both', 50, 5000, 50000, 1)`,
    )
    .run(code);
  return db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(r.lastInsertRowid) as ParkingZone;
}

function insertSpot(db: AppDb, zoneId: number, no = 'A-01'): ParkingSpot {
  const r = db
    .prepare(`INSERT INTO parking_spots (zone_id, spot_number, status) VALUES (?, ?, 'available')`)
    .run(zoneId, no);
  return db.prepare(`SELECT * FROM parking_spots WHERE id = ?`).get(r.lastInsertRowid) as ParkingSpot;
}

function insertCustomerUser(db: AppDb, phone: string): number {
  const r = db
    .prepare(`INSERT INTO users (username, password_hash, full_name, phone, role_id) VALUES (?, 'x', 'Khách', ?, 4)`)
    .run(phone, phone);
  return Number(r.lastInsertRowid);
}

/** Map zone/spot local ↔ remote để pull reservations đủ FK cha. */
function mapZoneSpot(db: AppDb, zoneId: number, spotId: number): void {
  saveIdmap(db, 'zones', zoneId, ZONE_REMOTE);
  saveIdmap(db, 'spots', spotId, SPOT_REMOTE);
}

let remoteSeq = 0;
function remoteRes(over: Partial<PbReservationRecord> = {}): PbReservationRecord {
  remoteSeq += 1;
  return {
    id: `pbc_res_${remoteSeq}`,
    reserved_from: '2026-06-15 08:00:00',
    reserved_to: '2026-06-15 10:00:00',
    status: 'pending',
    vehicle_type: 'motorbike',
    license_plate: '51A-12345',
    guest_name: 'Nguyen Van A',
    guest_phone: '0901234567',
    zone: ZONE_REMOTE,
    spot: SPOT_REMOTE,
    note: '',
    updated: '2026-12-05 10:00:00.000Z',
    ...over,
  };
}

/** Cửa sổ giờ neo theo GIỜ THẬT (tránh flake qua nửa đêm: qua đêm khi cần). */
function liveWindow(): { from: string; to: string } {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const fmt = (d: Date): { day: string; hm: string } => ({
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    hm: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  });
  const today = fmt(new Date()).day;
  const s = fmt(new Date(Date.now() + 30 * 60000));
  const e = fmt(new Date(Date.now() + 90 * 60000));
  // Start vẫn trong hôm nay → khung thường; tràn ngày → khung qua đêm neo hôm nay.
  if (s.day === today) return { from: `${s.day} ${s.hm}:00`, to: `${e.day} ${e.hm}:00` };
  return { from: `${today} ${fmt(new Date()).hm}:00`, to: `${e.day} ${e.hm}:00` };
}

function todayLocal(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nowLocal(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${todayLocal()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const normPhone = (p: string | null | undefined): string => (p ?? '').trim().replace(/[\s.\-()]/g, '');

/**
 * Mô phỏng đúng guards của `sessions:check-in` khi dùng mã giữ chỗ
 * (ipc-handlers.ts): plate/phone/date/expires/zone/spot. Ném lỗi Việt khi
 * không đủ điều kiện — test assert KHÔNG ném = "dùng được ngay".
 */
function assertCheckInUsable(
  db: AppDb,
  code: string,
  input: { plate: string; phone: string; zoneId: number },
): void {
  const r = db.prepare(`SELECT * FROM reservations WHERE code = ?`).get(code) as
    | Reservation
    | undefined;
  if (!r) throw new Error('Mã đặt chỗ không tồn tại');
  if (r.status === 'expired') throw new Error(`Mã ${r.code} đã hết hiệu lực`);
  if (r.status !== 'pending') throw new Error(`Mã ${r.code} không còn hiệu lực`);
  const plate = input.plate.trim().toUpperCase().replace(/\s+/g, '');
  if (r.license_plate.replace(/\s+/g, '') !== plate) {
    throw new Error(`Mã ${r.code} giữ cho biển số ${r.license_plate}`);
  }
  const resPhone = normPhone(r.customer_phone);
  if (resPhone) {
    const veh = db.prepare(`SELECT owner_phone FROM vehicles WHERE license_plate = ?`).get(plate) as
      | { owner_phone: string }
      | undefined;
    const ownerPhone = normPhone(veh?.owner_phone ?? input.phone);
    if (!ownerPhone) throw new Error(`Mã ${r.code} yêu cầu nhập đúng SĐT đã đặt`);
    if (ownerPhone !== resPhone) throw new Error(`Mã ${r.code} không thuộc xe này`);
  }
  const today = todayLocal();
  const endDate = r.end_time > r.start_time ? r.date : nextDay(r.date);
  if (today !== r.date && today !== endDate) throw new Error(`Mã ${r.code} không hiệu lực hôm nay`);
  if (nowLocal() > r.expires_at) throw new Error(`Mã ${r.code} đã hết hiệu lực`);
  if (r.zone_id !== input.zoneId) throw new Error(`Mã ${r.code} giữ chỗ ở khu khác`);
  if (r.spot_id !== null) {
    const spot = db.prepare(`SELECT status FROM parking_spots WHERE id = ?`).get(r.spot_id) as
      | { status: string }
      | undefined;
    if (!spot || spot.status !== 'reserved') throw new Error('Chỗ giữ không còn được giữ');
  } else {
    const free = db
      .prepare(`SELECT 1 FROM parking_spots WHERE zone_id = ? AND status = 'available' LIMIT 1`)
      .get(r.zone_id);
    if (!free) throw new Error('Khu vực đã đầy');
  }
}

function nextDay(dateYYYYMMDD: string): string {
  const dt = new Date(`${dateYYYYMMDD}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- mapping ---

describe('status server → local (pull, confirmed→pending để check-in ngay)', () => {
  it('pending/confirmed → pending; checked_in → completed; cancelled/no_show giữ', () => {
    expect(pbReservationStatusToLocalPull('pending')).toBe('pending');
    expect(pbReservationStatusToLocalPull('confirmed')).toBe('pending');
    expect(pbReservationStatusToLocalPull('checked_in')).toBe('completed');
    expect(pbReservationStatusToLocalPull('cancelled')).toBe('cancelled');
    expect(pbReservationStatusToLocalPull('no_show')).toBe('expired');
    expect(pbReservationStatusToLocalPull('bogus')).toBeNull();
    expect(pbReservationStatusToLocalPull(null)).toBeNull();
  });

  it('normalizePullDateTime chấp nhận cả PB ISO lẫn wall local', () => {
    expect(normalizePullDateTime('2026-06-15 08:00:00.000Z')).toBe('2026-06-15 08:00:00');
    expect(normalizePullDateTime('2026-06-15T08:00:00.000Z')).toBe('2026-06-15 08:00:00');
    expect(normalizePullDateTime('2026-06-15 08:00:00')).toBe('2026-06-15 08:00:00');
    expect(normalizePullDateTime('not-a-date')).toBeNull();
    expect(normalizePullDateTime(null)).toBeNull();
  });

  it('splitReservationWindow: qua đêm OK, duration lạ từ chối (tránh vỡ CHECK)', () => {
    const over = splitReservationWindow('2026-06-15 22:00:00', '2026-06-16 02:00:00');
    expect(over).toMatchObject({ date: '2026-06-15', start: '22:00', end: '02:00' });
    expect(over?.expiresAt).toBe('2026-06-16 02:20:00');
    // 8 tiếng → vượt CHECK 4h local → invalid (mobile ghi trực tiếp PB có thể lệch).
    expect(splitReservationWindow('2026-06-15 08:00:00', '2026-06-15 16:00:00')).toBeNull();
    // start == end → CHECK local cấm.
    expect(splitReservationWindow('2026-06-15 08:00:00', '2026-06-15 08:00:00')).toBeNull();
    // to <= from cùng ngày → invalid.
    expect(splitReservationWindow('2026-06-15 10:00:00', '2026-06-15 08:00:00')).toBeNull();
  });
});

// ------------------------------------------------------- insert + check-in ---

describe('insert mới → dùng được ngay ở check-in', () => {
  it('tạo đủ user shell + vehicle tối thiểu + giữ ô + mã R-…, guards check-in qua hết', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const w = liveWindow();
    const rec = remoteRes({ reserved_from: w.from, reserved_to: w.to });
    const r = upsertPulledReservation(db, rec, DEV_A);
    expect(r.action).toBe('inserted');
    expect(r.localId).not.toBeNull();

    const row = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(r.localId) as Reservation;
    expect(row.status).toBe('pending');
    expect(row.code).toMatch(/^R-\d{8}-\d{4}$/);
    expect(row.license_plate).toBe('51A-12345');
    expect(row.customer_phone).toBe('0901234567');
    expect(row.zone_id).toBe(z.id);
    expect(row.spot_id).toBe(spot.id);
    expect(row.date).toBe(w.from.slice(0, 10));

    // Vehicle tối thiểu: biển + SĐT snapshot (đối soát M2 qua ngay).
    const veh = db.prepare(`SELECT * FROM vehicles WHERE license_plate = ?`).get('51A-12345') as Vehicle;
    expect(veh.owner_phone).toBe('0901234567');
    expect(row.vehicle_id).toBe(veh.id);

    // User shell dùng chung, KHÔNG squat SĐT (phone NULL).
    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(row.user_id) as {
      username: string;
      phone: string | null;
      is_active: number;
    };
    expect(user.username).toBe(PULL_RESERVATION_FALLBACK_USER);
    expect(user.phone).toBeNull();
    expect(user.is_active).toBe(0);

    // Ô đã giữ → reserved.
    expect((db.prepare(`SELECT status FROM parking_spots WHERE id = ?`).get(spot.id) as { status: string }).status).toBe(
      'reserved',
    );

    // Idempotent: pull lại cùng record không tạo bản sao (cùng localId).
    const rAgain = upsertPulledReservation(db, rec, DEV_A);
    expect(rAgain.localId).toBe(r.localId);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c).toBe(1);
    expect(findLocalId(db, 'reservations', rec.id)).toBe(r.localId);

    // Guards check-in hiện tại qua hết (giờ thật).
    assertCheckInUsable(db, row.code, { plate: '51a-12345', phone: '090 123 4567', zoneId: z.id });
  });

  it('idempotent: pull lại cùng record → cùng localId, không tạo bản sao', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const rec = remoteRes();
    const r1 = upsertPulledReservation(db, rec, DEV_A);
    const r2 = upsertPulledReservation(db, rec, DEV_A);
    expect(r1.action).toBe('inserted');
    expect(r2.localId).toBe(r1.localId);
    const c = (db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c;
    expect(c).toBe(1);
  });

  it('user local trùng SĐT → link user đó (không dùng shell)', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const uid = insertCustomerUser(db, '0901234567');
    const r = upsertPulledReservation(db, remoteRes(), DEV_A);
    expect(r.action).toBe('inserted');
    const row = db.prepare(`SELECT user_id FROM reservations WHERE id = ?`).get(r.localId) as { user_id: number };
    expect(row.user_id).toBe(uid);
  });

  it('xe đã có local → tái dùng (không tạo mới)', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    db.prepare(`INSERT INTO vehicles (license_plate, vehicle_type, owner_name, owner_phone) VALUES ('51A-12345', 'car', 'A', '0909999999')`).run();
    const before = (db.prepare(`SELECT COUNT(*) AS c FROM vehicles`).get() as { c: number }).c;
    const r = upsertPulledReservation(db, remoteRes(), DEV_A);
    expect(r.action).toBe('inserted');
    expect((db.prepare(`SELECT COUNT(*) AS c FROM vehicles`).get() as { c: number }).c).toBe(before);
  });

  it('confirmed từ mobile → pending local, check-in được ngay', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const w = liveWindow();
    const r = upsertPulledReservation(
      db,
      remoteRes({ status: 'confirmed', reserved_from: w.from, reserved_to: w.to }),
      DEV_A,
    );
    expect(r.action).toBe('inserted');
    const row = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(r.localId) as Reservation;
    expect(row.status).toBe('pending');
    assertCheckInUsable(db, row.code, { plate: '51A-12345', phone: '0901234567', zoneId: z.id });
  });
});

// ------------------------------------------------------------- chống trùng ---

describe('chống trùng plate + khung giờ chồng lấn', () => {
  function seedLocalPending(db: AppDb, zoneId: number, userId: number, vehicleId: number): Reservation {
    const r = db
      .prepare(
        `INSERT INTO reservations
          (code, user_id, vehicle_id, license_plate, customer_phone, zone_id, spot_id,
           date, start_time, end_time, status, expires_at)
         VALUES ('R-20260615-0001', ?, ?, '51A-12345', '0901234567', ?, NULL,
           '2026-06-15', '08:00', '10:00', 'pending', '2026-06-15 10:20:00')`,
      )
      .run(userId, vehicleId, zoneId);
    return db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(r.lastInsertRowid) as Reservation;
  }

  it('khung chồng lấn (09:00–11:00 vs 08:00–10:00) → skipped-duplicate, giữ bản local', () => {
    const db = memDb();
    const z = insertZone(db);
    insertSpot(db, z.id);
    mapZoneSpot(db, z.id, 999); // spot remote chưa map → zone-only, vẫn detect trùng
    const uid = insertCustomerUser(db, '0901111111');
    const v = db
      .prepare(`INSERT INTO vehicles (license_plate, vehicle_type) VALUES ('51A-12345', 'motorbike')`)
      .run();
    const local = seedLocalPending(db, z.id, uid, Number(v.lastInsertRowid));

    const r = upsertPulledReservation(
      db,
      remoteRes({ reserved_from: '2026-06-15 09:00:00', reserved_to: '2026-06-15 11:00:00', spot: null }),
      DEV_A,
    );
    expect(r.action).toBe('skipped-duplicate');
    expect(r.localId).toBe(local.id);
    // Không tạo bản sao, bản local nguyên vẹn, remote KHÔNG chiếm idmap.
    expect((db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c).toBe(1);
    expect((db.prepare(`SELECT status FROM reservations WHERE id = ?`).get(local.id) as { status: string }).status).toBe(
      'pending',
    );
  });

  it('khung tiếp giáp (10:00–12:00 vs 08:00–10:00) → KHÔNG trùng, insert mới', () => {
    const db = memDb();
    const z = insertZone(db);
    insertSpot(db, z.id);
    mapZoneSpot(db, z.id, 999);
    const uid = insertCustomerUser(db, '0901111111');
    const v = db
      .prepare(`INSERT INTO vehicles (license_plate, vehicle_type) VALUES ('51A-12345', 'motorbike')`)
      .run();
    seedLocalPending(db, z.id, uid, Number(v.lastInsertRowid));

    const r = upsertPulledReservation(
      db,
      remoteRes({ reserved_from: '2026-06-15 10:00:00', reserved_to: '2026-06-15 12:00:00', spot: null }),
      DEV_A,
    );
    expect(r.action).toBe('inserted');
  });

  it('cùng khung nhưng khác zone → insert mới (không false-positive)', () => {
    const db = memDb();
    const z1 = insertZone(db, 'A');
    const z2 = insertZone(db, 'B');
    const s1 = insertSpot(db, z1.id);
    mapZoneSpot(db, z1.id, s1.id);
    saveIdmap(db, 'zones', z2.id, 'pbc_zone_2');
    const uid = insertCustomerUser(db, '0901111111');
    const v = db
      .prepare(`INSERT INTO vehicles (license_plate, vehicle_type) VALUES ('51A-12345', 'motorbike')`)
      .run();
    seedLocalPending(db, z1.id, uid, Number(v.lastInsertRowid));

    const r = upsertPulledReservation(db, remoteRes({ zone: 'pbc_zone_2', spot: null }), DEV_A);
    expect(r.action).toBe('inserted');
  });

  it('local đã cancelled → không chặn (chỉ pending/active mới giữ chỗ)', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const uid = insertCustomerUser(db, '0901111111');
    const v = db
      .prepare(`INSERT INTO vehicles (license_plate, vehicle_type) VALUES ('51A-12345', 'motorbike')`)
      .run();
    const local = seedLocalPending(db, z.id, uid, Number(v.lastInsertRowid));
    db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(local.id);

    const r = upsertPulledReservation(db, remoteRes(), DEV_A);
    expect(r.action).toBe('inserted');
  });
});

// ---------------------------------------------------------------- LWW ---

describe('LWW + echo + terminal', () => {
  it('echo của chính máy → skipped-echo', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const r = upsertPulledReservation(
      db,
      remoteRes({ note: `[LOCAL:R-20260615-0001] [DEV:${deviceShortId(DEV_A)}]` }),
      DEV_A,
    );
    expect(r.action).toBe('skipped-echo');
    expect((db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c).toBe(0);
  });

  it('local mới hơn hẳn → skipped-lww, giữ tên/SĐT local', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const rec = remoteRes({ updated: '2020-01-01 00:00:00.000Z' });
    const r1 = upsertPulledReservation(db, rec, DEV_A);
    expect(r1.action).toBe('inserted');
    db.prepare(`UPDATE reservations SET customer_phone = ?, updated_at = '2026-12-05 10:00:00' WHERE id = ?`).run(
      '0909999999',
      r1.localId,
    );
    const r2 = upsertPulledReservation(db, rec, DEV_A);
    expect(r2.action).toBe('skipped-lww');
    expect(
      (db.prepare(`SELECT customer_phone FROM reservations WHERE id = ?`).get(r1.localId) as { customer_phone: string })
        .customer_phone,
    ).toBe('0909999999');
  });

  it('remote mới hơn (mobile hủy) → updated cancelled + nhả ô giữ', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const rec = remoteRes({ updated: '2026-12-05 10:00:00.000Z' });
    const r1 = upsertPulledReservation(db, rec, DEV_A);
    expect(r1.action).toBe('inserted');
    expect((db.prepare(`SELECT status FROM parking_spots WHERE id = ?`).get(spot.id) as { status: string }).status).toBe(
      'reserved',
    );

    const r2 = upsertPulledReservation(
      db,
      { ...rec, status: 'cancelled', updated: '2026-12-06 10:00:00.000Z' },
      DEV_A,
    );
    expect(r2.action).toBe('updated');
    expect(r2.localId).toBe(r1.localId);
    expect(
      (db.prepare(`SELECT status FROM reservations WHERE id = ?`).get(r1.localId) as { status: string }).status,
    ).toBe('cancelled');
    expect((db.prepare(`SELECT status FROM parking_spots WHERE id = ?`).get(spot.id) as { status: string }).status).toBe(
      'available',
    );
  });

  it('local completed (xe đã vào bãi) → remote mới hơn cũng KHÔNG ghi đè', () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    const rec = remoteRes({ updated: '2026-12-05 10:00:00.000Z' });
    const r1 = upsertPulledReservation(db, rec, DEV_A);
    db.prepare(`UPDATE reservations SET status = 'completed' WHERE id = ?`).run(r1.localId);
    const r2 = upsertPulledReservation(
      db,
      { ...rec, status: 'cancelled', updated: '2027-01-01 00:00:00.000Z' },
      DEV_A,
    );
    expect(r2.action).toBe('skipped-lww');
    expect(
      (db.prepare(`SELECT status FROM reservations WHERE id = ?`).get(r1.localId) as { status: string }).status,
    ).toBe('completed');
  });
});

// ---------------------------------------------------------------- invalid ---

describe('record lạ → skipped-invalid (không throw, không vỡ worker)', () => {
  function setup(): AppDb {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    mapZoneSpot(db, z.id, spot.id);
    return db;
  }

  it.each([
    ['thiếu biển số', { license_plate: '' }],
    ['khung giờ đảo (to <= from)', { reserved_from: '2026-06-15 10:00:00', reserved_to: '2026-06-15 08:00:00' }],
    ['status lạ', { status: 'flying' }],
    ['remote id rỗng', { id: '' }],
    ['thiếu reserved_to', { reserved_to: null }],
  ])('%s', (_label, over) => {
    const db = setup();
    const r = upsertPulledReservation(db, remoteRes(over as Partial<PbReservationRecord>), DEV_A);
    expect(r.action).toBe('skipped-invalid');
    expect((db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c).toBe(0);
  });

  it('zone cha chưa map → skipped-no-parent (retry batch sau)', () => {
    const db = memDb(); // không mapZoneSpot
    insertZone(db);
    const r = upsertPulledReservation(db, remoteRes(), DEV_A);
    expect(r.action).toBe('skipped-no-parent');
    expect((db.prepare(`SELECT COUNT(*) AS c FROM reservations`).get() as { c: number }).c).toBe(0);
  });

  it('spot chưa map → vẫn insert zone-only (NULL), check-in auto-pick được', () => {
    const db = memDb();
    const z = insertZone(db);
    const free = insertSpot(db, z.id, 'B-99'); // ô trống cho auto-pick
    saveIdmap(db, 'zones', z.id, ZONE_REMOTE); // chỉ map zone, không map spot
    const w = liveWindow();
    const r = upsertPulledReservation(
      db,
      remoteRes({ reserved_from: w.from, reserved_to: w.to, spot: 'pbc_spot_unknown' }),
      DEV_A,
    );
    expect(r.action).toBe('inserted');
    const row = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(r.localId) as Reservation;
    expect(row.spot_id).toBeNull();
    assertCheckInUsable(db, row.code, { plate: '51A-12345', phone: '0901234567', zoneId: z.id });
    expect(free.spot_number).toBe('B-99');
  });
});

// ---------------------------------------------------------------- worker ---

describe('worker pull reservations (filter lot + updated)', () => {
  it('online + đủ lot → pull zones/spots/reservations, last_pull + dùng check-in được', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be046-e2e-'));
    const db = new DatabaseSync(path.join(dir, 'parking.db')) as unknown as AppDb;
    (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
    const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
    execSql('PRAGMA foreign_keys = ON');
    execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
    execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
    const { saveParkingSettings } = await import('./app-config');
    saveParkingSettings(db, { pb_url: 'https://x.test', pb_parking_lot: LOT });

    const w = liveWindow();
    const resItem = {
      id: 'pbc_res_w1',
      parking_lot: LOT,
      reserved_from: w.from,
      reserved_to: w.to,
      status: 'pending',
      vehicle_type: 'motorbike',
      license_plate: '51B-99999',
      guest_name: 'Khach Mobile',
      guest_phone: '0902222222',
      zone: 'pbc_wz1',
      spot: 'pbc_ws1',
      note: '',
      updated: '2026-12-05 09:02:00.000Z',
    };
    const r = await runSyncOnce(db, {
      getStatus: async () => ({
        online: true,
        mode: 'local-first',
        pb_url: 'https://x.test',
        latency_ms: 5,
        parking_lot: LOT,
      }),
      listCollection: async (_d, collection, filter) => {
        expect(filter).toContain(LOT); // mọi entity đều filter theo lot
        if (collection === 'zones') {
          return [{ id: 'pbc_wz1', name: 'Khu Mobile', capacity: 20, status: 'active', vehicle_type: 'both', updated: '2026-12-05 09:00:00.000Z' }];
        }
        if (collection === 'parking_spots') {
          return [{ id: 'pbc_ws1', zone: 'pbc_wz1', code: 'M-01', status: 'empty', updated: '2026-12-05 09:01:00.000Z' }];
        }
        return [resItem];
      },
    });
    expect(r.ran).toBe(true);
    expect(r.reason).toBe('ok');
    expect(r.pulled).toEqual({ zones: 1, spots: 1, reservations: 1 });
    expect(getLastPull(db, 'reservations')).toBe('2026-12-05 09:02:00.000Z');

    const row = db.prepare(`SELECT * FROM reservations WHERE license_plate = ?`).get('51B-99999') as Reservation;
    expect(row.status).toBe('pending');
    const zoneId = (db.prepare(`SELECT local_id FROM sync_idmap WHERE entity = 'zones' AND remote_id = 'pbc_wz1'`).get() as { local_id: number }).local_id;
    assertCheckInUsable(db, row.code, { plate: '51b-99999', phone: '0902222222', zoneId });
    (db as unknown as { close: () => void }).close();
  });
});

// BE-045 (Phase BE-D3): test hook outbox cho transaction write-paths + push
// sessions/payments/reservations/refunds. Tập trung vào các điểm TIỀN/rủi ro:
//  - Coalescing: nhiều lần ghi cùng 1 row (check-in → check-out) = 1 row outbox.
//  - Idempotency: session retry → PATCH không tạo trùng; payment/refund append-only
//    dedup bằng `find` (chống trùng thu phí khi mất response).
//  - Safety gate tiền: 403 / lệch số tiền / 3 lỗi liên tiếp → khoá push payments.
//  - Mapping: session status/payment_status, reservation status + khung giờ.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppDb } from './db';
import type {
  MonthlyPass,
  ParkingSession,
  ParkingSpot,
  ParkingZone,
  PassRefund,
  Payment,
  Reservation,
  ReservationStatus,
  Vehicle,
} from '../shared/types';
import {
  enqueuePaymentUpsert,
  enqueueRefundUpsert,
  enqueueReservationUpsert,
  enqueueSessionUpsert,
  findRemoteId,
  getPendingOutbox,
  isPermanentOutboxError,
  type PaymentPayload,
  type ReservationPayload,
  type SessionPayload,
} from './sync-outbox';
import { saveIdmap } from './sync-engine';
import {
  getPaymentBlockState,
  isPaymentBlocked,
  PUSH_ENTITY_ORDER,
  pushOutboxOnce,
  resetPushSessionState,
  type FoundRecord,
  type PushDeps,
  type PushEntity,
} from './sync-push';

const requireNode = createRequire(path.join(process.cwd(), 'package.json'));
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
const ROOT = path.join(__dirname, '..', '..');

const DEV_A = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
const LOT = 'pbc_lot1';

function memDb(): AppDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be045-d3-'));
  const db = new DatabaseSync(':memory:') as unknown as AppDb;
  (db as unknown as { name: string }).name = path.join(dir, 'parking.db');
  const execSql = (s: string): void => (db as unknown as { exec: (q: string) => void }).exec(s);
  execSql('PRAGMA foreign_keys = ON');
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'schema.sql'), 'utf8'));
  execSql(fs.readFileSync(path.join(ROOT, 'specs', 'migration-015-sync-foundation.sql'), 'utf8'));
  return db;
}

// ---------------------------------------------------------------- fixtures ---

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
       VALUES (?, ?, NULL, 'Khách', '0901234567', '2026-01-01', '2026-02-01', 300000, 'active')`,
    )
    .run(`MT-${Math.random().toString(36).slice(2, 8)}`, vehicleId);
  return db.prepare(`SELECT * FROM monthly_passes WHERE id = ?`).get(r.lastInsertRowid) as MonthlyPass;
}

function insertCustomerUser(db: AppDb): number {
  const r = db
    .prepare(`INSERT INTO users (username, password_hash, full_name, role_id) VALUES (?, 'x', 'Khách', 4)`)
    .run(`u_${Math.random().toString(36).slice(2, 10)}`);
  return Number(r.lastInsertRowid);
}

interface SessionOpts {
  vehicleId: number;
  zoneId: number;
  spotId?: number | null;
  status?: 'parked' | 'completed' | 'cancelled';
  totalFee?: number | null;
  discount?: number;
  discountReason?: string | null;
}

function insertSession(db: AppDb, o: SessionOpts): ParkingSession {
  const status = o.status ?? 'parked';
  const checkOut = status === 'parked' ? null : '2026-01-01 10:00:00';
  const r = db
    .prepare(
      `INSERT INTO parking_sessions
         (ticket_code, vehicle_id, spot_id, zone_id, check_in_at, check_out_at, status,
          hourly_rate_applied, daily_rate_applied, total_fee, discount_amount, discount_reason)
       VALUES (?, ?, ?, ?, '2026-01-01 08:00:00', ?, ?, 5000, 50000, ?, ?, ?)`,
    )
    .run(
      `T-${Math.random().toString(36).slice(2, 10)}`,
      o.vehicleId,
      o.spotId ?? null,
      o.zoneId,
      checkOut,
      status,
      o.totalFee ?? null,
      o.discount ?? 0,
      o.discountReason ?? null,
    );
  return db.prepare(`SELECT * FROM parking_sessions WHERE id = ?`).get(r.lastInsertRowid) as ParkingSession;
}

function insertPayment(
  db: AppDb,
  o: { sessionId?: number | null; passId?: number | null; amount: number; method?: string },
): Payment {
  const r = db
    .prepare(`INSERT INTO payments (session_id, monthly_pass_id, amount, payment_method) VALUES (?, ?, ?, ?)`)
    .run(o.sessionId ?? null, o.passId ?? null, o.amount, o.method ?? 'cash');
  return db.prepare(`SELECT * FROM payments WHERE id = ?`).get(r.lastInsertRowid) as Payment;
}

interface ReservationOpts {
  userId: number;
  zoneId: number;
  spotId?: number | null;
  status?: ReservationStatus;
  date?: string;
  start?: string;
  end?: string;
  expiresAt?: string;
}

function insertReservation(db: AppDb, o: ReservationOpts): Reservation {
  const date = o.date ?? '2026-01-01';
  const start = o.start ?? '08:00';
  const end = o.end ?? '10:00';
  const code = `R-${date.replace(/-/g, '')}-${String(Math.floor(1000 + Math.random() * 9000))}`;
  const r = db
    .prepare(
      `INSERT INTO reservations
         (code, user_id, vehicle_id, license_plate, customer_phone, zone_id, spot_id,
          date, start_time, end_time, status, expires_at)
       VALUES (?, ?, NULL, '51A-12345', '0901234567', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(code, o.userId, o.zoneId, o.spotId ?? null, date, start, end, o.status ?? 'pending', o.expiresAt ?? `${date} 10:20:00`);
  return db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(r.lastInsertRowid) as Reservation;
}

function insertRefund(db: AppDb, passId: number, amount = 300000): PassRefund {
  const r = db
    .prepare(`INSERT INTO payments (monthly_pass_id, amount) VALUES (?, ?)`)
    .run(passId, amount); // payment gốc của vé — cần cho refund resolve
  void r;
  const rr = db
    .prepare(`INSERT INTO pass_refunds (monthly_pass_id, amount, payment_method, reason) VALUES (?, ?, 'cash', 'Hủy vé')`)
    .run(passId, amount);
  return db.prepare(`SELECT * FROM pass_refunds WHERE id = ?`).get(rr.lastInsertRowid) as PassRefund;
}

// ---------------------------------------------------------------- deps ------

interface Call {
  op: 'create' | 'update' | 'delete';
  entity: string;
  id?: string;
  body?: Record<string, unknown>;
}

function makeDeps(opts: {
  find?: (entity: PushEntity, filter: string) => Promise<FoundRecord | null>;
  create?: (entity: PushEntity, body: Record<string, unknown>) => Promise<{ id: string }>;
  authUserId?: string | null;
} = {}): { deps: PushDeps; calls: Call[] } {
  const calls: Call[] = [];
  let created = 0;
  const deps: PushDeps = {
    create: async (entity, body) => {
      calls.push({ op: 'create', entity, body });
      if (opts.create) return opts.create(entity, body);
      created += 1;
      return { id: `pbc_${entity}_${created}` };
    },
    update: async (entity, remoteId, body) => {
      calls.push({ op: 'update', entity, id: remoteId, body });
    },
    delete: async (entity, remoteId) => {
      calls.push({ op: 'delete', entity, id: remoteId });
    },
    find: opts.find ?? (async () => null),
    authUserId: opts.authUserId ?? null,
  };
  return { deps, calls };
}

function pendingPayload<T>(db: AppDb): T {
  const rows = getPendingOutbox(db);
  expect(rows).toHaveLength(1);
  return JSON.parse(rows[0].payload || '{}') as T;
}

function createsOf(calls: Call[], entity: string): Call[] {
  return calls.filter((c) => c.op === 'create' && c.entity === entity);
}

beforeEach(() => {
  resetPushSessionState();
});

// ---------------------------------------------------------------- tests -----

describe('enqueue + coalescing (1 row/write)', () => {
  it('check-in rồi check-out cùng session trước khi push → vẫn 1 row, payload mới nhất', () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'parked' });

    enqueueSessionUpsert(db, s, LOT, DEV_A);
    expect(getPendingOutbox(db)).toHaveLength(1);

    db.prepare(
      `UPDATE parking_sessions SET status = 'completed', total_fee = 30000, check_out_at = '2026-01-01 10:00:00' WHERE id = ?`,
    ).run(s.id);
    const closed = db.prepare(`SELECT * FROM parking_sessions WHERE id = ?`).get(s.id) as ParkingSession;
    enqueueSessionUpsert(db, closed, LOT, DEV_A, { paymentMethod: 'cash' });

    // Coalescing: vẫn đúng 1 row pending (không tạo row thứ 2 có thể push lệch thứ tự).
    const payload = pendingPayload<SessionPayload>(db);
    expect(payload.status).toBe('completed');
    expect(payload.fee_amount).toBe(30000);
    expect(payload.payment_status).toBe('paid');
    expect(payload.payment_method).toBe('cash');
  });
});

describe('session push (§2.4)', () => {
  it('create lần đầu, check-out sau → PATCH theo idmap, không tạo trùng', async () => {
    const db = memDb();
    const z = insertZone(db);
    const spot = insertSpot(db, z.id);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, spotId: spot.id, status: 'parked' });

    enqueueSessionUpsert(db, s, LOT, DEV_A);
    const { deps, calls } = makeDeps();
    const r1 = await pushOutboxOnce(db, LOT, deps);
    expect(r1.pushed).toBe(1);
    expect(findRemoteId(db, 'sessions', s.id)).not.toBeNull();
    expect(createsOf(calls, 'sessions')).toHaveLength(1);
    // vehicle tạo inline trước khi push session.
    expect(createsOf(calls, 'vehicles')).toHaveLength(1);

    db.prepare(
      `UPDATE parking_sessions SET status = 'completed', total_fee = 30000, check_out_at = '2026-01-01 10:00:00' WHERE id = ?`,
    ).run(s.id);
    const closed = db.prepare(`SELECT * FROM parking_sessions WHERE id = ?`).get(s.id) as ParkingSession;
    enqueueSessionUpsert(db, closed, LOT, DEV_A, { paymentMethod: 'transfer' });

    const r2 = await pushOutboxOnce(db, LOT, deps);
    expect(r2.pushed).toBe(1);
    // Không tạo session lần 2, chỉ PATCH.
    expect(createsOf(calls, 'sessions')).toHaveLength(1);
    const updates = calls.filter((c) => c.op === 'update' && c.entity === 'sessions');
    expect(updates).toHaveLength(1);
    expect(updates[0].body?.status).toBe('completed');
    expect(updates[0].body?.payment_method).toBe('bank_transfer');
  });

  it('session payload: parked→parking/unpaid; completed→paid + gross/discount', () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);

    const parked = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'parked' });
    enqueueSessionUpsert(db, parked, LOT, DEV_A);
    const p1 = pendingPayload<SessionPayload>(db);
    expect(p1.status).toBe('parking');
    expect(p1.payment_status).toBe('unpaid');
    expect(p1.fee_amount).toBe(0);

    // reset outbox cho case 2
    db.prepare(`DELETE FROM sync_outbox`).run();
    const closed = insertSession(db, {
      vehicleId: v.id,
      zoneId: z.id,
      status: 'completed',
      totalFee: 30000,
      discount: 5000,
      discountReason: 'khách quen',
    });
    enqueueSessionUpsert(db, closed, LOT, DEV_A);
    const p2 = pendingPayload<SessionPayload>(db);
    expect(p2.status).toBe('completed');
    expect(p2.payment_status).toBe('paid');
    expect(p2.fee_amount).toBe(30000);
    expect(p2.gross_fee).toBe(35000);
    expect(p2.discount_amount).toBe(5000);
    expect(p2.note).toContain('[GIAM:khách quen]');
  });
});

describe('payment dedup + append-only (money-safe)', () => {
  it('mất response lần trước (find thấy record sẵn) → KHÔNG tạo trùng, map idmap', async () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'completed', totalFee: 30000 });
    const pay = insertPayment(db, { sessionId: s.id, amount: 30000 });
    saveIdmap(db, 'sessions', s.id, 'pbc_sess_1');
    enqueuePaymentUpsert(db, pay, LOT, DEV_A);

    const { deps, calls } = makeDeps({
      find: async (entity) => (entity === 'payments' ? { id: 'pbc_pay_srv', amount: 30000 } : null),
    });
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(1);
    expect(createsOf(calls, 'payments')).toHaveLength(0); // không tạo trùng
    expect(findRemoteId(db, 'payments', pay.id)).toBe('pbc_pay_srv');
  });

  it('đã có idmap → noop (append-only, không PATCH/không create)', async () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'completed', totalFee: 30000 });
    const pay = insertPayment(db, { sessionId: s.id, amount: 30000 });
    saveIdmap(db, 'sessions', s.id, 'pbc_sess_1');
    saveIdmap(db, 'payments', pay.id, 'pbc_pay_1');
    enqueuePaymentUpsert(db, pay, LOT, DEV_A);

    const { deps, calls } = makeDeps();
    await pushOutboxOnce(db, LOT, deps);
    expect(createsOf(calls, 'payments')).toHaveLength(0);
    expect(calls.filter((c) => c.op === 'update' && c.entity === 'payments')).toHaveLength(0);
    expect(getPendingOutbox(db)).toHaveLength(0); // noop vẫn đóng row
  });

  it('payment payload map method (card → bank_transfer + note "card")', () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'completed', totalFee: 30000 });
    const pay = insertPayment(db, { sessionId: s.id, amount: 30000, method: 'card' });
    enqueuePaymentUpsert(db, pay, LOT, DEV_A);
    const p = pendingPayload<PaymentPayload>(db);
    expect(p.method).toBe('bank_transfer');
    expect(p.note).toContain('card');
    expect(p.tag).toBe(`[PAY:aaaaaaaa:${pay.id}]`);
    expect(p.gross_amount).toBe(30000);
  });
});

describe('safety gate tiền', () => {
  function seedMappedPayment(db: AppDb): Payment {
    const z = insertZone(db);
    const v = insertVehicle(db);
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'completed', totalFee: 30000 });
    const pay = insertPayment(db, { sessionId: s.id, amount: 30000 });
    saveIdmap(db, 'sessions', s.id, 'pbc_sess_1');
    enqueuePaymentUpsert(db, pay, LOT, DEV_A);
    return pay;
  }

  it('3 lỗi liên tiếp → khoá push payments; batch sau skip; reset mở lại', async () => {
    const db = memDb();
    seedMappedPayment(db);
    const netErr = Object.assign(new Error('fetch failed'));
    const fail = makeDeps({
      create: async () => {
        throw netErr;
      },
    });

    for (let i = 0; i < 3; i++) {
      const r = await pushOutboxOnce(db, LOT, fail.deps);
      expect(r.failed).toBe(1);
    }
    expect(isPaymentBlocked()).toBe(true);
    expect(getPaymentBlockState().reason).toBeTruthy();

    // Đã khoá → batch sau bỏ qua, KHÔNG gọi create nữa.
    const before = createsOf(fail.calls, 'payments').length;
    const r4 = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r4.skipped).toBe(1);
    expect(r4.failed).toBe(0);
    expect(createsOf(fail.calls, 'payments').length).toBe(before);

    resetPushSessionState();
    expect(isPaymentBlocked()).toBe(false);
  });

  it('lệch số tiền server → khoá ngay + deferred (không tạo)', async () => {
    const db = memDb();
    const pay = seedMappedPayment(db);
    const { deps, calls } = makeDeps({
      find: async (entity) => (entity === 'payments' ? { id: 'pbc_pay_srv', amount: pay.amount + 1 } : null),
    });
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.skipped).toBe(1);
    expect(isPaymentBlocked()).toBe(true);
    expect(getPaymentBlockState().reason).toContain('Lệch');
    expect(createsOf(calls, 'payments')).toHaveLength(0);
  });

  it('403 khi push payment → permanent + khoá payments', async () => {
    const db = memDb();
    seedMappedPayment(db);
    const forbidden = Object.assign(new Error('forbidden'), { status: 403 });
    const fail = makeDeps({
      create: async () => {
        throw forbidden;
      },
    });
    const r = await pushOutboxOnce(db, LOT, fail.deps);
    expect(r.permanent).toBe(1);
    const row = getPendingOutbox(db)[0];
    expect(isPermanentOutboxError(row.last_error)).toBe(true);
    expect(isPaymentBlocked()).toBe(true);
  });
});

describe('reservation push (§2.4/§2.5)', () => {
  it('map status + khung giờ (qua đêm cộng ngày)', () => {
    const db = memDb();
    const z = insertZone(db);
    const uid = insertCustomerUser(db);

    const pending = insertReservation(db, { userId: uid, zoneId: z.id, status: 'pending' });
    enqueueReservationUpsert(db, pending, LOT, DEV_A);
    const p1 = pendingPayload<ReservationPayload>(db);
    expect(p1.status).toBe('pending');
    expect(p1.reserved_from).toBe('2026-01-01 08:00:00');
    expect(p1.reserved_to).toBe('2026-01-01 10:00:00');
    expect(p1.tag).toBe(`[LOCAL:${pending.code}]`);

    db.prepare(`DELETE FROM sync_outbox`).run();
    const overnight = insertReservation(db, { userId: uid, zoneId: z.id, start: '22:00', end: '02:00' });
    enqueueReservationUpsert(db, overnight, LOT, DEV_A);
    const p2 = pendingPayload<ReservationPayload>(db);
    expect(p2.reserved_from).toBe('2026-01-01 22:00:00');
    expect(p2.reserved_to).toBe('2026-01-02 02:00:00');

    db.prepare(`DELETE FROM sync_outbox`).run();
    const cancelled = insertReservation(db, { userId: uid, zoneId: z.id, status: 'cancelled' });
    enqueueReservationUpsert(db, cancelled, LOT, DEV_A);
    expect(pendingPayload<ReservationPayload>(db).status).toBe('cancelled');

    db.prepare(`DELETE FROM sync_outbox`).run();
    const expired = insertReservation(db, { userId: uid, zoneId: z.id, status: 'expired' });
    enqueueReservationUpsert(db, expired, LOT, DEV_A);
    expect(pendingPayload<ReservationPayload>(db).status).toBe('no_show');
  });

  it('reservations được push TRƯỚC sessions', async () => {
    const db = memDb();
    const z = insertZone(db);
    const v = insertVehicle(db);
    const uid = insertCustomerUser(db);
    const res = insertReservation(db, { userId: uid, zoneId: z.id });
    const s = insertSession(db, { vehicleId: v.id, zoneId: z.id, status: 'parked' });
    enqueueSessionUpsert(db, s, LOT, DEV_A);
    enqueueReservationUpsert(db, res, LOT, DEV_A);

    const { deps, calls } = makeDeps();
    const r = await pushOutboxOnce(db, LOT, deps);
    expect(r.pushed).toBe(2);
    const order = calls.filter((c) => c.op === 'create').map((c) => c.entity);
    expect(order.indexOf('reservations')).toBeLessThan(order.indexOf('sessions'));
    // Thứ tự hằng số cũng phản ánh điều này (payments trước pass_refunds).
    expect(PUSH_ENTITY_ORDER.indexOf('reservations')).toBeLessThan(PUSH_ENTITY_ORDER.indexOf('sessions'));
    expect(PUSH_ENTITY_ORDER.indexOf('payments')).toBeLessThan(PUSH_ENTITY_ORDER.indexOf('pass_refunds'));
  });
});

describe('refund push (append-only, cần dependency)', () => {
  it('thiếu pass/payment map hoặc chưa auth → deferred; đủ → create + requested_by', async () => {
    const db = memDb();
    const v = insertVehicle(db);
    const pass = insertPass(db, v.id);
    const refund = insertRefund(db, pass.id);
    enqueueRefundUpsert(db, refund, LOT, DEV_A);

    // 1) Chưa auth + chưa map → deferred.
    const d1 = makeDeps();
    const r1 = await pushOutboxOnce(db, LOT, d1.deps);
    expect(r1.skipped).toBe(1);
    expect(createsOf(d1.calls, 'pass_refunds')).toHaveLength(0);

    // 2) Map pass + payment gốc + auth → create.
    const pay = db
      .prepare(`SELECT * FROM payments WHERE monthly_pass_id = ? ORDER BY id DESC LIMIT 1`)
      .get(pass.id) as Payment;
    saveIdmap(db, 'passes', pass.id, 'pbc_pass_1');
    saveIdmap(db, 'payments', pay.id, 'pbc_pay_1');

    const d2 = makeDeps({ authUserId: 'pbc_user_42' });
    const r2 = await pushOutboxOnce(db, LOT, d2.deps);
    expect(r2.pushed).toBe(1);
    const created = createsOf(d2.calls, 'pass_refunds');
    expect(created).toHaveLength(1);
    expect(created[0].body?.payment).toBe('pbc_pay_1');
    expect(created[0].body?.monthly_pass).toBe('pbc_pass_1');
    expect(created[0].body?.requested_by).toBe('pbc_user_42');
    expect(created[0].body?.status).toBe('completed');
    expect(findRemoteId(db, 'pass_refunds', refund.id)).not.toBeNull();
  });
});

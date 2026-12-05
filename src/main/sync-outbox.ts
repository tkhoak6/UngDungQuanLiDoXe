// Outbox helpers + payload builders (BE-044 Phase BE-D2, pb-sync-plan.md §2.2/§2.4/§2.5).
// - Write path nghiệp vụ enqueue 1 row `sync_outbox` TRONG CÙNG transaction local
//   (gọi các hàm `enqueue*` bên dưới) → worker push sau (xem `sync-push.ts`).
// - Payload map đúng shape server (dùng map enum sẵn ở `pb-client.ts`):
//   pass_code → `note` prefix `[LOCAL:<code>]` (+ `[CANCEL:<lý do>]` + `[DEV:xxxxxxxx]`),
//   owner_* → relation `customers`, enum vehicle_type đúng.
// - Điểm map đặc biệt (§2.5):
//   * `both`: D1 idmap là 1:1 (PK entity+local_id) nên BE-D2 chọn phương án plan
//     cho phép "chọn 1 + ghi chú": push 1 row server `vehicle_type='motorbike'`
//     (đa số bãi hỗn hợp) + đánh dấu `floor_label='<code>|BOTH'` để đối soát về sau.
//     Tách 2 rows cần idmap 1-n (schema D1 chưa có) — ghi rõ ở backend-summary.
//   * `pass_refunds` KHÔNG push ở D2 (out-of-scope → D3 `refunds`); hành vi hủy vé
//     vẫn enqueue `passes` upsert (status/cancel_reason) nên vẫn đồng bộ vé.
// - KHÔNG log/không trả payload ra ngoài IPC; file này thuần + test được.
import type { AppDb } from './db';
import type {
  MonthlyPass,
  ParkingSession,
  ParkingSpot,
  ParkingZone,
  PassRefund,
  Payment,
  Reservation,
  Vehicle,
  ZoneVehicleAllowed,
} from '../shared/types';
import {
  localPaymentMethodToPb,
  localRefundMethodToPb,
  localReservationStatusToPb,
  localSessionStatusToPb,
  localSpotStatusToPb,
} from './pb-client';
import { deviceShortId } from './sync-device';

/** Entity hợp lệ theo CHECK của `sync_outbox` (migration-015). */
export type OutboxEntity =
  | 'users'
  | 'zones'
  | 'spots'
  | 'vehicles'
  | 'customers'
  | 'passes'
  | 'pass_refunds'
  | 'sessions'
  | 'payments'
  | 'reservations'
  | 'shifts'
  | 'attendance';

export type OutboxOp = 'upsert' | 'delete';

/** Prefix đánh dấu lỗi vĩnh viễn (403) — worker bỏ qua mãi, không retry storm. */
export const PERMANENT_OUTBOX_PREFIX = '[PERMANENT]';

export interface OutboxRow {
  id: number;
  entity: OutboxEntity;
  entity_id: number;
  op: OutboxOp;
  payload: string;
  device_id: string;
  created_at: string;
  synced_at: string | null;
  attempts: number;
  last_error: string | null;
}

// ---------------------------------------------------------------- enum map ---

/**
 * Local zone `vehicle_type_allowed` → server `vehicle_type` (đơn).
 * `both` → 'motorbike' (đa số bãi hỗn hợp) + cờ `|BOTH` trên floor_label.
 * `car`/`motorbike` giữ nguyên (enum server có đủ).
 */
export function zoneVehicleTypeToPb(allowed: ZoneVehicleAllowed): 'car' | 'motorbike' {
  return allowed === 'car' ? 'car' : 'motorbike';
}

/** Số tháng giữa 2 mốc ngày `YYYY-MM-DD` (≥1; dùng cho pass_type). */
export function monthsBetween(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  if (![sy, sm, sd, ey, em, ed].every((n) => Number.isFinite(n))) return 1;
  let months = (ey - sy) * 12 + (em - sm);
  if (ed < sd) months -= 1;
  return Math.max(1, months);
}

/** pass_type server enum: monthly/quarterly/yearly (suy từ độ dài kỳ hạn). */
export function passTypeToPb(startDate: string, endDate: string): 'monthly' | 'quarterly' | 'yearly' {
  const m = monthsBetween(startDate, endDate);
  if (m <= 1) return 'monthly';
  if (m <= 3) return 'quarterly';
  return 'yearly';
}

/**
 * Ghi chú vé tháng theo §2.5: `[LOCAL:<pass_code>]` luôn có; thêm `[CANCEL:<lý do>]`
 * khi hủy/từ chối; thêm `[DEV:xxxxxxxx]` để echo-skip khi pull về.
 */
export function buildPassNote(
  pass: Pick<MonthlyPass, 'pass_code' | 'cancel_reason'>,
  deviceShort: string | null,
): string {
  const parts: string[] = [`[LOCAL:${pass.pass_code}]`];
  const reason = (pass.cancel_reason ?? '').trim();
  if (reason) parts.push(`[CANCEL:${reason}]`);
  if (deviceShort) parts.push(`[DEV:${deviceShort}]`);
  return parts.join(' ');
}

// ---------------------------------------------------------------- payloads ---

export interface ZonePayload {
  parking_lot: string | null;
  name: string;
  vehicle_type: 'car' | 'motorbike';
  capacity: number;
  status: 'active' | 'inactive';
  floor_label: string;
  sort_order: number;
}

export function buildZonePayload(zone: ParkingZone, lot: string | null): ZonePayload {
  const both = zone.vehicle_type_allowed === 'both';
  return {
    parking_lot: lot,
    name: zone.name,
    vehicle_type: zoneVehicleTypeToPb(zone.vehicle_type_allowed),
    capacity: zone.capacity,
    status: zone.is_active === 1 ? 'active' : 'inactive',
    // Zone server không có `code` (§1 #3): giữ code local trong floor_label (≤10 + cờ BOTH).
    floor_label: both ? `${zone.code}|BOTH` : zone.code,
    sort_order: 0,
  };
}

export interface SpotPayload {
  parking_lot: string | null;
  zone_local_id: number;
  code: string;
  vehicle_type: 'car' | 'motorbike';
  status: string;
  note: string;
}

export function buildSpotPayload(
  spot: ParkingSpot,
  zone: ParkingZone | undefined,
  lot: string | null,
  deviceShort: string | null,
): SpotPayload {
  return {
    parking_lot: lot,
    zone_local_id: spot.zone_id,
    code: spot.spot_number,
    vehicle_type: zone ? zoneVehicleTypeToPb(zone.vehicle_type_allowed) : 'motorbike',
    status: localSpotStatusToPb(spot.status),
    note: deviceShort ? `[DEV:${deviceShort}]` : '',
  };
}

export interface VehiclePayload {
  parking_lot: string | null;
  license_plate: string;
  vehicle_type: Vehicle['vehicle_type'];
  status: 'active';
  customer_name: string;
  customer_phone: string;
}

export function buildVehiclePayload(vehicle: Vehicle, lot: string | null): VehiclePayload {
  return {
    parking_lot: lot,
    license_plate: vehicle.license_plate,
    vehicle_type: vehicle.vehicle_type,
    status: 'active',
    // Worker tạo/link `customers` từ 2 field này rồi bỏ trước khi POST vehicles.
    customer_name: (vehicle.owner_name ?? '').trim(),
    customer_phone: (vehicle.owner_phone ?? '').trim(),
  };
}

export interface PassPayload {
  parking_lot: string | null;
  vehicle_local_id: number;
  /** Khoá idmap customers: âm để không đụng key customer của vehicle (dương). */
  customer_key: number;
  customer_name: string;
  customer_phone: string;
  license_plate: string;
  vehicle_type: Vehicle['vehicle_type'];
  price: number;
  start_date: string;
  end_date: string;
  status: MonthlyPass['status'];
  payment_status: 'paid' | 'unpaid' | 'partial';
  pass_type: 'monthly' | 'quarterly' | 'yearly';
  note: string;
}

export function buildPassPayload(
  pass: MonthlyPass,
  vehicle: Vehicle | undefined,
  lot: string | null,
  deviceShort: string | null,
): PassPayload {
  return {
    parking_lot: lot,
    vehicle_local_id: pass.vehicle_id,
    customer_key: -pass.id,
    customer_name: (pass.customer_name ?? '').trim(),
    customer_phone: (pass.customer_phone ?? '').trim(),
    license_plate: vehicle?.license_plate ?? '',
    vehicle_type: vehicle?.vehicle_type ?? 'motorbike',
    price: pass.price,
    start_date: pass.start_date,
    end_date: pass.end_date,
    status: pass.status, // pending/active/expired/cancelled/suspended — 1-1 (BE-040 đã có pending)
    // Vé pending (chờ thu) = unpaid; còn lại coi như đã thu ở quầy.
    payment_status: pass.status === 'pending' ? 'unpaid' : 'paid',
    pass_type: passTypeToPb(pass.start_date, pass.end_date),
    note: buildPassNote(pass, deviceShort),
  };
}

// ---------------------------------------------------------------- enqueue ---

export interface EnqueueInput {
  entity: OutboxEntity;
  entityId: number;
  op: OutboxOp;
  payload: unknown;
  deviceId: string;
}

/** INSERT 1 row outbox — PHẢI gọi trong transaction của write local.
 *  Coalescing (D3): nếu đã có row upsert CHƯA đẩy cho cùng (entity, entity_id) →
 *  cập nhật payload row đó thay vì thêm row mới. Tránh 2 sự kiện cùng row (VD
 *  check-in `parked` rồi check-out `completed` trước khi worker chạy) tạo 2 row
 *  có thể push lệch thứ tự khi retry → server nhận trạng thái cũ. `delete` không coalesce. */
export function enqueueOutbox(db: AppDb, input: EnqueueInput): void {
  const payload = JSON.stringify(input.payload ?? {});
  if (input.op === 'upsert') {
    const pending = db
      .prepare(
        `SELECT id FROM sync_outbox
         WHERE entity = ? AND entity_id = ? AND op = 'upsert' AND synced_at IS NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .get(input.entity, input.entityId) as { id: number } | undefined;
    if (pending) {
      db.prepare(`UPDATE sync_outbox SET payload = ?, device_id = ? WHERE id = ?`).run(
        payload,
        input.deviceId ?? '',
        pending.id,
      );
      return;
    }
  }
  db.prepare(
    `INSERT INTO sync_outbox (entity, entity_id, op, payload, device_id)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(input.entity, input.entityId, input.op, payload, input.deviceId ?? '');
}

function shortOf(deviceId: string): string | null {
  return deviceId ? deviceShortId(deviceId) : null;
}

export function enqueueZoneUpsert(db: AppDb, zone: ParkingZone, lot: string | null, deviceId: string): void {
  enqueueOutbox(db, {
    entity: 'zones',
    entityId: zone.id,
    op: 'upsert',
    payload: buildZonePayload(zone, lot),
    deviceId,
  });
}

export function enqueueZoneDelete(db: AppDb, zoneId: number, deviceId: string): void {
  enqueueOutbox(db, { entity: 'zones', entityId: zoneId, op: 'delete', payload: {}, deviceId });
}

export function enqueueSpotUpsert(
  db: AppDb,
  spot: ParkingSpot,
  lot: string | null,
  deviceId: string,
): void {
  const zone = db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(spot.zone_id) as
    | ParkingZone
    | undefined;
  enqueueOutbox(db, {
    entity: 'spots',
    entityId: spot.id,
    op: 'upsert',
    payload: buildSpotPayload(spot, zone, lot, shortOf(deviceId)),
    deviceId,
  });
}

export function enqueueSpotDelete(db: AppDb, spotId: number, deviceId: string): void {
  enqueueOutbox(db, { entity: 'spots', entityId: spotId, op: 'delete', payload: {}, deviceId });
}

export function enqueueVehicleUpsert(
  db: AppDb,
  vehicle: Vehicle,
  lot: string | null,
  deviceId: string,
): void {
  enqueueOutbox(db, {
    entity: 'vehicles',
    entityId: vehicle.id,
    op: 'upsert',
    payload: buildVehiclePayload(vehicle, lot),
    deviceId,
  });
}

/**
 * Enqueue vehicle upsert nếu chưa từng push (không có idmap) và chưa có row
 * pending — tránh spam outbox khi bán vé/gia hạn cho xe đã đồng bộ.
 */
export function enqueueVehicleIfNeeded(
  db: AppDb,
  vehicle: Vehicle,
  lot: string | null,
  deviceId: string,
): void {
  const mapped = db
    .prepare(`SELECT 1 FROM sync_idmap WHERE entity = 'vehicles' AND local_id = ?`)
    .get(vehicle.id);
  if (mapped) return;
  const pending = db
    .prepare(
      `SELECT 1 FROM sync_outbox WHERE entity = 'vehicles' AND entity_id = ? AND synced_at IS NULL LIMIT 1`,
    )
    .get(vehicle.id);
  if (pending) return;
  enqueueVehicleUpsert(db, vehicle, lot, deviceId);
}

export function enqueuePassUpsert(
  db: AppDb,
  pass: MonthlyPass,
  lot: string | null,
  deviceId: string,
): void {
  const vehicle = db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(pass.vehicle_id) as
    | Vehicle
    | undefined;
  enqueueOutbox(db, {
    entity: 'passes',
    entityId: pass.id,
    op: 'upsert',
    payload: buildPassPayload(pass, vehicle, lot, shortOf(deviceId)),
    deviceId,
  });
}

// ------------------------------------------------- D3: transaction payloads ---
// sessions / payments / reservations / refunds (BE-045 Phase BE-D3).
// Payload giữ **id local** của cha (vehicle/zone/spot/pass/session/reservation);
// worker push resolve `remote_id` qua `sync_idmap` (thứ tự §2.4). Lưu snapshot
// đã map shape server để worker không phải đọc lại bảng nghiệp vụ.

/** Escape giá trị cho filter PocketBase (chỉ trong dấu nháy kép). */
export function escapePbFilterValue(v: string): string {
  return (v ?? '').replace(/"/g, '\\"');
}

/** Tag idempotency cho payments (dedup trước create — chống trùng khi mất response). */
export function paymentTag(deviceShort: string | null, localId: number): string {
  return `[PAY:${deviceShort ?? 'local'}:${localId}]`;
}

/** Tag idempotency cho refunds (cùng mục đích). */
export function refundTag(deviceShort: string | null, localId: number): string {
  return `[REF:${deviceShort ?? 'local'}:${localId}]`;
}

/** Tag đối soát reservation (`code` local — server không có cột code, §2.5#3). */
export function reservationTag(code: string): string {
  return `[LOCAL:${code}]`;
}

/** Ngày `YYYY-MM-DD` + n ngày (UTC — thuần số học lịch, không đụng ĐHT). */
export function addDaysToDate(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  if (![y, m, d].every((x) => Number.isFinite(x))) return date;
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

/**
 * Khung datetime reservation (§2.5#4): `reserved_from = date + start_time`,
 * `reserved_to = date + end_time` (+1 ngày khi `end <= start` — qua đêm).
 * Server dùng datetime đầy đủ; local giữ wall-clock rời (không đổi nghiệp vụ).
 */
export function reservationWindow(date: string, start: string, end: string): { from: string; to: string } {
  const from = `${date} ${start}:00`;
  const endDate = end > start ? date : addDaysToDate(date, 1);
  const to = `${endDate} ${end}:00`;
  return { from, to };
}

export interface SessionPayload {
  parking_lot: string | null;
  vehicle_local_id: number;
  zone_local_id: number;
  spot_local_id: number | null;
  pass_local_id: number | null;
  reservation_local_id: number | null;
  ticket_code: string;
  check_in_at: string;
  check_out_at: string | null;
  status: string; // mapped server ('parking'/'completed'/'cancelled')
  fee_amount: number;
  gross_fee: number;
  discount_amount: number;
  payment_method: string | null; // mapped PB method hoặc null
  payment_status: 'unpaid' | 'paid' | 'free';
  license_plate: string;
  vehicle_type: Vehicle['vehicle_type'];
  fee_breakdown: string; // JSON snapshot giá áp dụng
  note: string;
}

export function buildSessionPayload(
  session: ParkingSession,
  vehicle: Vehicle | undefined,
  lot: string | null,
  deviceShort: string | null,
  paymentMethod: string | null,
): SessionPayload {
  const fee = session.total_fee ?? 0;
  // Đang đỗ → chưa thu; đã đóng: miễn phí khi total_fee = 0 (vé tháng), ngược lại đã thu.
  const paymentStatus: SessionPayload['payment_status'] =
    session.status === 'parked' ? 'unpaid' : fee === 0 ? 'free' : 'paid';
  const noteParts: string[] = [];
  const reason = (session.discount_reason ?? '').trim();
  if (reason) noteParts.push(`[GIAM:${reason}]`);
  if (deviceShort) noteParts.push(`[DEV:${deviceShort}]`);
  return {
    parking_lot: lot,
    vehicle_local_id: session.vehicle_id,
    zone_local_id: session.zone_id,
    spot_local_id: session.spot_id,
    pass_local_id: session.monthly_pass_id,
    reservation_local_id: null,
    ticket_code: session.ticket_code,
    check_in_at: session.check_in_at,
    check_out_at: session.check_out_at,
    status: localSessionStatusToPb(session.status),
    fee_amount: fee,
    gross_fee: fee + session.discount_amount,
    discount_amount: session.discount_amount,
    payment_method: paymentMethod,
    payment_status: paymentStatus,
    license_plate: vehicle?.license_plate ?? '',
    vehicle_type: vehicle?.vehicle_type ?? 'motorbike',
    fee_breakdown: JSON.stringify({
      hourly_rate_applied: session.hourly_rate_applied,
      daily_rate_applied: session.daily_rate_applied,
    }),
    note: noteParts.join(' '),
  };
}

/**
 * Enqueue session upsert trong cùng transaction. `paymentMethod` lấy từ payment
 * (khi check-out) để điền `payment_method` server; check-in truyền null.
 * `reservationLocalId` (khi check-in bằng mã) để worker link `reservation` server.
 */
export function enqueueSessionUpsert(
  db: AppDb,
  session: ParkingSession,
  lot: string | null,
  deviceId: string,
  opts: { paymentMethod?: string | null; reservationLocalId?: number | null } = {},
): void {
  const vehicle = db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(session.vehicle_id) as
    | Vehicle
    | undefined;
  const method = opts.paymentMethod ? localPaymentMethodToPb(opts.paymentMethod).method : null;
  const payload = buildSessionPayload(session, vehicle, lot, shortOf(deviceId), method);
  payload.reservation_local_id = opts.reservationLocalId ?? null;
  enqueueOutbox(db, {
    entity: 'sessions',
    entityId: session.id,
    op: 'upsert',
    payload,
    deviceId,
  });
}

export interface PaymentPayload {
  parking_lot: string | null;
  session_local_id: number | null;
  pass_local_id: number | null;
  amount: number;
  method: string; // mapped PB method ('cash'/'bank_transfer'/'momo'...)
  status: 'paid';
  paid_at: string;
  note: string; // kèm [ĐƯA/THỐI], suffix 'card', và tag [PAY:...]
  gross_amount: number;
  discount_amount: number;
  tag: string; // dedup trước create
}

export function buildPaymentPayload(
  payment: Payment,
  lot: string | null,
  deviceShort: string | null,
  totals: { gross: number; discount: number },
): PaymentPayload {
  const map = localPaymentMethodToPb(payment.payment_method);
  const tag = paymentTag(deviceShort, payment.id);
  const parts: string[] = [];
  const base = (payment.note ?? '').trim();
  if (base) parts.push(base);
  if (payment.tendered_amount !== null && payment.change_amount !== null) {
    parts.push(`[ĐƯA:${payment.tendered_amount} THỐI:${payment.change_amount}]`);
  }
  if (map.noteSuffix) parts.push(map.noteSuffix);
  parts.push(tag);
  return {
    parking_lot: lot,
    session_local_id: payment.session_id,
    pass_local_id: payment.monthly_pass_id,
    amount: payment.amount,
    method: map.method,
    status: 'paid',
    paid_at: payment.paid_at,
    note: parts.join(' '),
    gross_amount: totals.gross,
    discount_amount: totals.discount,
    tag,
  };
}

/** Enqueue payment upsert trong cùng transaction. Payment local append-only →
 *  worker chỉ tạo 1 lần (không PATCH). Gross/discount suy từ session khi có. */
export function enqueuePaymentUpsert(db: AppDb, payment: Payment, lot: string | null, deviceId: string): void {
  let gross = payment.amount;
  let discount = 0;
  if (payment.session_id !== null) {
    const session = db
      .prepare(`SELECT total_fee, discount_amount FROM parking_sessions WHERE id = ?`)
      .get(payment.session_id) as { total_fee: number | null; discount_amount: number } | undefined;
    if (session) {
      gross = (session.total_fee ?? payment.amount) + session.discount_amount;
      discount = session.discount_amount;
    }
  }
  enqueueOutbox(db, {
    entity: 'payments',
    entityId: payment.id,
    op: 'upsert',
    payload: buildPaymentPayload(payment, lot, shortOf(deviceId), { gross, discount }),
    deviceId,
  });
}

export interface ReservationPayload {
  parking_lot: string | null;
  user_local_id: number;
  vehicle_local_id: number | null;
  license_plate: string;
  customer_phone: string;
  zone_local_id: number;
  spot_local_id: number | null;
  vehicle_type: Vehicle['vehicle_type'];
  reserved_from: string;
  reserved_to: string;
  status: string; // mapped PB status
  note: string; // kèm tag [LOCAL:<code>] + [DEV]
  tag: string; // dedup trước create
}

export function buildReservationPayload(
  reservation: Reservation,
  zone: ParkingZone | undefined,
  vehicle: Vehicle | undefined,
  lot: string | null,
  deviceShort: string | null,
): ReservationPayload {
  const vtype: Vehicle['vehicle_type'] =
    vehicle?.vehicle_type ??
    (zone?.vehicle_type_allowed === 'car'
      ? 'car'
      : zone?.vehicle_type_allowed === 'motorbike'
        ? 'motorbike'
        : 'motorbike');
  const { from, to } = reservationWindow(reservation.date, reservation.start_time, reservation.end_time);
  const tag = reservationTag(reservation.code);
  const noteParts = [tag];
  if (deviceShort) noteParts.push(`[DEV:${deviceShort}]`);
  return {
    parking_lot: lot,
    user_local_id: reservation.user_id,
    vehicle_local_id: reservation.vehicle_id,
    license_plate: reservation.license_plate,
    customer_phone: reservation.customer_phone,
    zone_local_id: reservation.zone_id,
    spot_local_id: reservation.spot_id,
    vehicle_type: vtype,
    reserved_from: from,
    reserved_to: to,
    status: localReservationStatusToPb(reservation.status),
    note: noteParts.join(' '),
    tag,
  };
}

export function enqueueReservationUpsert(
  db: AppDb,
  reservation: Reservation,
  lot: string | null,
  deviceId: string,
): void {
  const zone = db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(reservation.zone_id) as
    | ParkingZone
    | undefined;
  const vehicle =
    reservation.vehicle_id !== null
      ? (db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(reservation.vehicle_id) as Vehicle | undefined)
      : undefined;
  enqueueOutbox(db, {
    entity: 'reservations',
    entityId: reservation.id,
    op: 'upsert',
    payload: buildReservationPayload(reservation, zone, vehicle, lot, shortOf(deviceId)),
    deviceId,
  });
}

export interface RefundPayload {
  parking_lot: string | null;
  pass_local_id: number;
  amount: number;
  method: 'cash' | 'bank_transfer' | 'original_method';
  reason: string;
  refunded_at: string;
  status: 'completed';
  note: string; // kèm tag [REF:...] + [DEV]
  tag: string;
}

export function buildRefundPayload(
  refund: PassRefund,
  lot: string | null,
  deviceShort: string | null,
): RefundPayload {
  const tag = refundTag(deviceShort, refund.id);
  const noteParts = [tag];
  if (deviceShort) noteParts.push(`[DEV:${deviceShort}]`);
  return {
    parking_lot: lot,
    pass_local_id: refund.monthly_pass_id,
    amount: refund.amount,
    method: localRefundMethodToPb(refund.payment_method),
    reason: refund.reason ?? '',
    refunded_at: refund.refunded_at,
    status: 'completed',
    note: noteParts.join(' '),
    tag,
  };
}

export function enqueueRefundUpsert(db: AppDb, refund: PassRefund, lot: string | null, deviceId: string): void {
  enqueueOutbox(db, {
    entity: 'pass_refunds',
    entityId: refund.id,
    op: 'upsert',
    payload: buildRefundPayload(refund, lot, shortOf(deviceId)),
    deviceId,
  });
}

// ---------------------------------------------------------------- store -----

/** Row outbox chưa đẩy, `id` ASC (worker tự sắp theo §2.4 sau đó). */
export function getPendingOutbox(db: AppDb, limit = 200): OutboxRow[] {
  return db
    .prepare(
      `SELECT id, entity, entity_id, op, payload, device_id, created_at, synced_at, attempts, last_error
       FROM sync_outbox WHERE synced_at IS NULL ORDER BY id ASC LIMIT ?`,
    )
    .all(limit) as OutboxRow[];
}

export function markOutboxSynced(db: AppDb, id: number): void {
  db.prepare(`UPDATE sync_outbox SET synced_at = datetime('now'), last_error = NULL WHERE id = ?`).run(id);
}

/** Tăng attempts + lưu last_error (rút gọn, KHÔNG payload). `permanent` → prefix 403. */
export function markOutboxError(db: AppDb, id: number, lastError: string, permanent: boolean): void {
  const msg = permanent
    ? `${PERMANENT_OUTBOX_PREFIX} ${lastError}`.slice(0, 300)
    : lastError.slice(0, 300);
  db.prepare(`UPDATE sync_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?`).run(msg, id);
}

export function isPermanentOutboxError(lastError: string | null | undefined): boolean {
  return typeof lastError === 'string' && lastError.startsWith(PERMANENT_OUTBOX_PREFIX);
}

/** remote_id đã map cho (entity, local_id) — null = chưa push lần nào. */
export function findRemoteId(db: AppDb, entity: string, localId: number): string | null {
  const row = db
    .prepare(`SELECT remote_id FROM sync_idmap WHERE entity = ? AND local_id = ?`)
    .get(entity, localId) as { remote_id: string } | undefined;
  return row?.remote_id ?? null;
}

export function removeIdmap(db: AppDb, entity: string, localId: number): void {
  db.prepare(`DELETE FROM sync_idmap WHERE entity = ? AND local_id = ?`).run(entity, localId);
}

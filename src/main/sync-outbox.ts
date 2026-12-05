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
import type { MonthlyPass, ParkingSpot, ParkingZone, Vehicle, ZoneVehicleAllowed } from '../shared/types';
import { localSpotStatusToPb } from './pb-client';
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

/** INSERT 1 row outbox — PHẢI gọi trong transaction của write local. */
export function enqueueOutbox(db: AppDb, input: EnqueueInput): void {
  db.prepare(
    `INSERT INTO sync_outbox (entity, entity_id, op, payload, device_id)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(input.entity, input.entityId, input.op, JSON.stringify(input.payload ?? {}), input.deviceId ?? '');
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

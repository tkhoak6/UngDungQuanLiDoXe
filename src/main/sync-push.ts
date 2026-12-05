// Worker push outbox (BE-044 Phase BE-D2, pb-sync-plan.md §2.2/§2.4).
// - Lấy row `sync_outbox` chưa đẩy, sắp theo thứ tự §2.4 (zones → spots → customers
//   → vehicles → passes), `id` ASC trong mỗi entity; delete xử lý ngược dependency
//   (spots trước zones).
// - Idempotency: tra `sync_idmap` trước khi POST → có remote_id thì PATCH; 201/204
//   → ghi idmap + `synced_at`; lỗi → `attempts++` + `last_error` (giữ row retry sau).
// - 403 → đánh dấu vĩnh viễn (`[PERMANENT]`) + log cảnh báo, không retry vô hạn.
// - Row lỗi >5 lần TRONG PHIÊN (module-level, reset khi app restart) → bỏ qua các
//   batch sau của phiên, tránh retry storm.
// - `customers` không có bảng local: worker tạo/link inline từ owner (vehicle) hoặc
//   customer_name/phone (pass) rồi lưu idmap theo khoá tổng hợp:
//   vehicle → local_id = vehicle.id (dương); pass → local_id = -pass.id (âm).
// - KHÔNG log payload/tên/SĐT/biển số; last_error là câu Việt rút gọn.
import type { AppDb } from './db';
import type { Vehicle } from '../shared/types';
import { saveIdmap } from './sync-engine';
import { syncLogEvent } from './sync-logger';
import {
  escapePbFilterValue,
  findRemoteId,
  getPendingOutbox,
  isPermanentOutboxError,
  markOutboxError,
  markOutboxSynced,
  removeIdmap,
  type OutboxRow,
  type PassPayload,
  type PaymentPayload,
  type RefundPayload,
  type ReservationPayload,
  type SessionPayload,
  type SpotPayload,
  type VehiclePayload,
  type ZonePayload,
} from './sync-outbox';

/** Entity outbox D2/D3 push (khớp PB_COLLECTIONS key). */
export type PushEntity =
  | 'zones'
  | 'spots'
  | 'vehicles'
  | 'passes'
  | 'customers'
  | 'sessions'
  | 'payments'
  | 'reservations'
  | 'pass_refunds';

/** Bản ghi tìm được trên server (dedup trước create). `amount` chỉ dùng cho payments. */
export interface FoundRecord {
  id: string;
  amount?: number;
}

/** Client thao tác server — inject được để test (không cần PB thật). */
export interface PushDeps {
  create: (entity: PushEntity, body: Record<string, unknown>) => Promise<{ id: string }>;
  update: (entity: PushEntity, remoteId: string, body: Record<string, unknown>) => Promise<void>;
  delete: (entity: PushEntity, remoteId: string) => Promise<void>;
  /**
   * Tìm 1 record server theo filter (tuỳ chọn). Dùng để dedup TRƯỚC create khi
   * response của lần create trước bị mất (mạng rớt sau khi server đã commit) —
   * đặc biệt quan trọng cho `payments`/`pass_refunds` (append-only, không PATCH
   * được → retry mù sẽ tạo trùng thu phí). Không truyền → chỉ dựa idmap.
   */
  find?: (entity: PushEntity, filter: string) => Promise<FoundRecord | null>;
  /** User server id đang auth (refunds.requested_by bắt buộc). null = chưa auth. */
  authUserId?: string | null;
}

/** Thứ tự push §2.4 (reference trước, transaction sau — dependency thật):
 *  zones → spots → customers → vehicles → passes → reservations → sessions →
 *  payments → pass_refunds. (`reservations` trước `sessions` để session link
 *  được reservation đã map; `payments` trước `pass_refunds` để refund resolve
 *  payment gốc. Delete dùng đảo thứ tự dependency.) */
export const PUSH_ENTITY_ORDER: readonly string[] = [
  'zones',
  'spots',
  'customers',
  'vehicles',
  'passes',
  'reservations',
  'sessions',
  'payments',
  'pass_refunds',
  'shifts',
  'attendance',
];

const ORDER_INDEX = new Map<string, number>(PUSH_ENTITY_ORDER.map((e, i) => [e, i]));

function orderIndex(entity: string): number {
  return ORDER_INDEX.get(entity) ?? PUSH_ENTITY_ORDER.length;
}

export interface PushResult {
  pushed: number;
  failed: number;
  skipped: number; // deferred do thiếu dependency (retry batch sau)
  permanent: number; // 403 — bỏ vĩnh viễn
  byEntity: Partial<Record<PushEntity, number>>;
}

/** Số lần lỗi trong PHIÊN hiện tại (mất khi restart app). */
const sessionFailures = new Map<number, number>();
export const MAX_OUTBOX_ATTEMPTS_PER_SESSION = 5;

// ---- Safety gate cho TIỀN (BE-045 D3) — dừng push nhóm payments khi bất thường ----
/** Số lỗi payment LIÊN TIẾP trong phiên (reset khi 1 payment push thành công). */
let paymentFailureStreak = 0;
/** Số lỗi payment liên tiếp tối đa trước khi khoá push nhóm payments. */
export const MAX_PAYMENT_FAILURE_STREAK = 3;
let paymentBlock: { blocked: boolean; reason: string | null } = { blocked: false, reason: null };

export interface PaymentBlockState {
  blocked: boolean;
  reason: string | null;
}

/** Trạng thái khoá push payments hiện tại (cho IPC `sync:status`). */
export function getPaymentBlockState(): PaymentBlockState {
  return { ...paymentBlock };
}

export function isPaymentBlocked(): boolean {
  return paymentBlock.blocked;
}

/** Khoá push nhóm payments (không tự xoá/undo local; user vẫn thu tiền offline). */
export function blockPayments(reason: string): void {
  if (!paymentBlock.blocked) {
    paymentBlock = { blocked: true, reason: reason.slice(0, 300) };
  }
}

/** Ghi nhận 1 payment push lỗi liên tiếp → chạm ngưỡng thì khoá nhóm. */
function recordPaymentFailure(): void {
  paymentFailureStreak += 1;
  if (paymentFailureStreak >= MAX_PAYMENT_FAILURE_STREAK) {
    blockPayments('Đẩy thanh toán lỗi liên tiếp — tạm dừng để tránh trùng/lệch, kiểm tra online.');
  }
}

/** 1 payment push thành công (hoặc đã có) → reset chuỗi lỗi liên tiếp. */
function recordPaymentSuccess(): void {
  paymentFailureStreak = 0;
}

/** Test/reset hook — xoá bộ đếm lỗi phiên + trạng thái khoá payments. */
export function resetPushSessionState(): void {
  sessionFailures.clear();
  paymentFailureStreak = 0;
  paymentBlock = { blocked: false, reason: null };
}

function bumpSessionFailure(id: number): number {
  const n = (sessionFailures.get(id) ?? 0) + 1;
  sessionFailures.set(id, n);
  return n;
}

function httpStatusOf(e: unknown): number | null {
  const s = (e as { status?: unknown } | null | undefined)?.status;
  return typeof s === 'number' ? s : null;
}

/** Câu Việt rút gọn cho `last_error` — KHÔNG kèm payload/response thô. */
export function sanitizePushError(e: unknown): string {
  const status = httpStatusOf(e);
  if (status === 401) return 'Phiên online hết hạn — đăng nhập lại.';
  if (status === 403) return 'Máy chủ từ chối (403) — kiểm tra phân quyền.';
  if (status === 404) return 'Bản ghi liên quan không còn trên máy chủ (404).';
  const msg = e instanceof Error ? e.message : String(e);
  if (/PB_DISABLED/i.test(msg)) return 'Chưa cấu hình máy chủ online.';
  if (/offline|fetch failed|timeout|abort|network|ENOTFOUND|ECONN/i.test(msg)) {
    return 'Không kết nối được máy chủ online.';
  }
  return 'Đẩy dữ liệu thất bại.';
}

function sortedRows(rows: OutboxRow[]): OutboxRow[] {
  const upserts = rows
    .filter((r) => r.op === 'upsert')
    .sort((a, b) => orderIndex(a.entity) - orderIndex(b.entity) || a.id - b.id);
  const deletes = rows
    .filter((r) => r.op === 'delete')
    // Đảo thứ tự entity: spots (con) xoá trước zones (cha).
    .sort((a, b) => orderIndex(b.entity) - orderIndex(a.entity) || a.id - b.id);
  return [...upserts, ...deletes];
}

interface ResolvedRefs {
  vehicleRemote?: string;
  customerRemote?: string;
  zoneRemote?: string;
}

/** Tạo/link customer (1 lần) rồi lưu idmap theo khoá tổng hợp. */
async function ensureCustomer(
  db: AppDb,
  lot: string,
  key: number,
  name: string,
  phone: string,
  deps: PushDeps,
): Promise<string> {
  const existing = findRemoteId(db, 'customers', key);
  if (existing) return existing;
  const rec = await deps.create('customers', {
    parking_lot: lot,
    full_name: (name || '').trim() || 'Khách',
    phone: (phone || '').trim(),
    status: 'active',
    type: 'individual',
  });
  saveIdmap(db, 'customers', key, rec.id);
  return rec.id;
}

/** Đảm bảo vehicle đã có trên server (cho pass tạo trước D2/không hook). */
async function ensureVehicleRemote(
  db: AppDb,
  lot: string,
  vehicle: Vehicle,
  deps: PushDeps,
): Promise<string> {
  const existing = findRemoteId(db, 'vehicles', vehicle.id);
  if (existing) return existing;
  const customerRemote = await ensureCustomer(
    db,
    lot,
    vehicle.id,
    vehicle.owner_name,
    vehicle.owner_phone,
    deps,
  );
  const rec = await deps.create('vehicles', {
    parking_lot: lot,
    license_plate: vehicle.license_plate,
    vehicle_type: vehicle.vehicle_type,
    status: 'active',
    customer: customerRemote,
  });
  saveIdmap(db, 'vehicles', vehicle.id, rec.id);
  return rec.id;
}

/** POST lần đầu (201) hoặc PATCH khi đã có idmap (idempotent retry, không tạo trùng). */
async function upsertRecord(
  db: AppDb,
  entity: PushEntity,
  localId: number,
  body: Record<string, unknown>,
  deps: PushDeps,
): Promise<string> {
  const remote = findRemoteId(db, entity, localId);
  if (remote) {
    await deps.update(entity, remote, body);
    return remote;
  }
  const rec = await deps.create(entity, body);
  saveIdmap(db, entity, localId, rec.id);
  return rec.id;
}

function parsePayload<T>(row: OutboxRow): T {
  try {
    return JSON.parse(row.payload || '{}') as T;
  } catch {
    return {} as T;
  }
}

/** Filter PB an toàn: `parking_lot = "<lot>" && <field> ...`. */
function lotScopedFilter(lot: string, extra: string): string {
  return `parking_lot = "${escapePbFilterValue(lot)}" && ${extra}`;
}

/** Gán idmap nếu chưa có (idempotent khi worker tự tìm được record sẵn trên server). */
function ensureIdmap(db: AppDb, entity: PushEntity, localId: number, remoteId: string): void {
  if (!findRemoteId(db, entity, localId)) saveIdmap(db, entity, localId, remoteId);
}

/**
 * Push 1 session. Resolve vehicle (bắt buộc — tạo inline nếu chưa push), zone/spot/
 * pass/reservation là optional. Dedup theo `ticket_code` khi chưa có idmap (chống
 * tạo trùng khi response create trước bị mất nhưng server đã commit).
 */
async function pushSession(db: AppDb, lot: string, deps: PushDeps, row: OutboxRow): Promise<Outcome> {
  const p = parsePayload<SessionPayload>(row);
  const vehicle = db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(p.vehicle_local_id) as
    | Vehicle
    | undefined;
  if (!vehicle) return 'deferred';
  const vehicleRemote = await ensureVehicleRemote(db, lot, vehicle, deps);
  const zoneRemote = findRemoteId(db, 'zones', p.zone_local_id);
  const spotRemote = p.spot_local_id !== null ? findRemoteId(db, 'spots', p.spot_local_id) : null;
  const passRemote = p.pass_local_id !== null ? findRemoteId(db, 'passes', p.pass_local_id) : null;
  const reservationRemote =
    p.reservation_local_id !== null ? findRemoteId(db, 'reservations', p.reservation_local_id) : null;

  const body: Record<string, unknown> = {
    parking_lot: lot,
    license_plate: p.license_plate || vehicle.license_plate,
    vehicle_type: p.vehicle_type || vehicle.vehicle_type,
    vehicle: vehicleRemote,
    ticket_code: p.ticket_code,
    check_in_at: p.check_in_at,
    status: p.status,
    fee_amount: p.fee_amount,
    gross_fee: p.gross_fee,
    discount_amount: p.discount_amount,
    payment_status: p.payment_status,
    fee_breakdown: p.fee_breakdown,
    note: p.note,
  };
  if (p.check_out_at) body.check_out_at = p.check_out_at;
  if (p.payment_method) body.payment_method = p.payment_method;
  if (zoneRemote) body.zone = zoneRemote;
  if (spotRemote) body.spot = spotRemote;
  if (passRemote) body.monthly_pass = passRemote;
  if (reservationRemote) body.reservation = reservationRemote;

  if (!findRemoteId(db, 'sessions', row.entity_id) && deps.find) {
    const found = await deps.find(
      'sessions',
      lotScopedFilter(lot, `ticket_code = "${escapePbFilterValue(p.ticket_code)}"`),
    );
    if (found) ensureIdmap(db, 'sessions', row.entity_id, found.id);
  }
  await upsertRecord(db, 'sessions', row.entity_id, body, deps);
  return 'pushed';
}

/**
 * Push 1 payment. **Append-only**: đã có idmap → `noop` (KHÔNG PATCH); chưa có →
 * dedup theo tag trong note (chống trùng thu phí khi mất response) rồi create.
 * Phát hiện lệch số tiền khi record server tìm được → khoá push payments.
 */
async function pushPayment(db: AppDb, lot: string, deps: PushDeps, row: OutboxRow): Promise<Outcome> {
  const p = parsePayload<PaymentPayload>(row);
  if (findRemoteId(db, 'payments', row.entity_id)) return 'noop'; // append-only, đã có

  if (deps.find) {
    const found = await deps.find(
      'payments',
      lotScopedFilter(lot, `note ~ "${escapePbFilterValue(p.tag)}"`),
    );
    if (found) {
      if (typeof found.amount === 'number' && found.amount !== p.amount) {
        blockPayments('Lệch số tiền thanh toán trên máy chủ — tạm dừng đẩy để đối soát.');
        recordPaymentFailure();
        return 'deferred';
      }
      ensureIdmap(db, 'payments', row.entity_id, found.id);
      return 'pushed'; // coi như đã push — không tạo trùng
    }
  }

  let sessionRemote: string | null = null;
  if (p.session_local_id !== null) {
    sessionRemote = findRemoteId(db, 'sessions', p.session_local_id);
    if (!sessionRemote) return 'deferred'; // session chưa push
  }
  let passRemote: string | null = null;
  if (p.pass_local_id !== null) {
    passRemote = findRemoteId(db, 'passes', p.pass_local_id);
    if (!passRemote) return 'deferred'; // vé chưa push
  }

  const body: Record<string, unknown> = {
    parking_lot: lot,
    amount: p.amount,
    method: p.method,
    status: p.status,
    paid_at: p.paid_at,
    note: p.note,
    gross_amount: p.gross_amount,
    discount_amount: p.discount_amount,
  };
  if (sessionRemote) body.session = sessionRemote;
  if (passRemote) body.monthly_pass = passRemote;

  const rec = await deps.create('payments', body);
  ensureIdmap(db, 'payments', row.entity_id, rec.id);
  return 'pushed';
}

/** Push 1 reservation (create/update qua idmap; dedup theo tag note khi chưa map). */
async function pushReservation(db: AppDb, lot: string, deps: PushDeps, row: OutboxRow): Promise<Outcome> {
  const p = parsePayload<ReservationPayload>(row);
  const zoneRemote = findRemoteId(db, 'zones', p.zone_local_id);
  const spotRemote = p.spot_local_id !== null ? findRemoteId(db, 'spots', p.spot_local_id) : null;

  const body: Record<string, unknown> = {
    parking_lot: lot,
    reserved_from: p.reserved_from,
    reserved_to: p.reserved_to,
    status: p.status,
    vehicle_type: p.vehicle_type,
    license_plate: p.license_plate,
    note: p.note,
  };
  if (p.customer_phone) body.guest_phone = p.customer_phone;
  if (zoneRemote) body.zone = zoneRemote;
  if (spotRemote) body.spot = spotRemote;

  if (!findRemoteId(db, 'reservations', row.entity_id) && deps.find) {
    const found = await deps.find(
      'reservations',
      lotScopedFilter(lot, `note ~ "${escapePbFilterValue(p.tag)}"`),
    );
    if (found) ensureIdmap(db, 'reservations', row.entity_id, found.id);
  }
  await upsertRecord(db, 'reservations', row.entity_id, body, deps);
  return 'pushed';
}

/**
 * Push 1 refund (`pass_refunds` → server `refunds`). Cần: pass đã map + payment gốc
 * (payment mới nhất của pass) đã map + auth user (requested_by bắt buộc). Thiếu →
 * `deferred`. Append-only-ish: đã có idmap → `noop`; dedup theo tag note trước create.
 */
async function pushRefund(db: AppDb, lot: string, deps: PushDeps, row: OutboxRow): Promise<Outcome> {
  const p = parsePayload<RefundPayload>(row);
  if (findRemoteId(db, 'pass_refunds', row.entity_id)) return 'noop';
  const authUserId = deps.authUserId ?? null;
  if (!authUserId) return 'deferred'; // chưa đăng nhập online → chờ
  const passRemote = findRemoteId(db, 'passes', p.pass_local_id);
  if (!passRemote) return 'deferred'; // vé chưa push
  // Payment gốc = payment mới nhất của vé (local) đã có remote.
  const payLocal = db
    .prepare(`SELECT id FROM payments WHERE monthly_pass_id = ? ORDER BY id DESC LIMIT 1`)
    .get(p.pass_local_id) as { id: number } | undefined;
  const payRemote = payLocal ? findRemoteId(db, 'payments', payLocal.id) : null;
  if (!payRemote) return 'deferred'; // payment gốc chưa push

  if (deps.find) {
    const found = await deps.find(
      'pass_refunds',
      lotScopedFilter(lot, `note ~ "${escapePbFilterValue(p.tag)}"`),
    );
    if (found) {
      ensureIdmap(db, 'pass_refunds', row.entity_id, found.id);
      return 'pushed';
    }
  }

  const body: Record<string, unknown> = {
    parking_lot: lot,
    payment: payRemote,
    monthly_pass: passRemote,
    amount: p.amount,
    method: p.method,
    reason: p.reason,
    refunded_at: p.refunded_at,
    status: p.status,
    requested_by: authUserId,
    approved_by: authUserId,
    note: p.note,
  };
  const rec = await deps.create('pass_refunds', body);
  ensureIdmap(db, 'pass_refunds', row.entity_id, rec.id);
  return 'pushed';
}

type Outcome = 'pushed' | 'deferred' | 'noop';

async function processUpsert(
  db: AppDb,
  lot: string,
  deps: PushDeps,
  row: OutboxRow,
): Promise<Outcome> {
  switch (row.entity) {
    case 'zones': {
      const p = parsePayload<ZonePayload>(row);
      await upsertRecord(
        db,
        'zones',
        row.entity_id,
        {
          parking_lot: lot,
          name: p.name,
          vehicle_type: p.vehicle_type,
          capacity: p.capacity,
          status: p.status,
          floor_label: p.floor_label,
          sort_order: p.sort_order ?? 0,
        },
        deps,
      );
      return 'pushed';
    }
    case 'spots': {
      const p = parsePayload<SpotPayload>(row);
      const zoneRemote = findRemoteId(db, 'zones', p.zone_local_id);
      if (!zoneRemote) return 'deferred'; // zone cha chưa push — retry batch sau
      await upsertRecord(
        db,
        'spots',
        row.entity_id,
        {
          parking_lot: lot,
          zone: zoneRemote,
          code: p.code,
          vehicle_type: p.vehicle_type,
          status: p.status,
          note: p.note,
        },
        deps,
      );
      return 'pushed';
    }
    case 'vehicles': {
      const p = parsePayload<VehiclePayload>(row);
      const customerRemote = await ensureCustomer(
        db,
        lot,
        row.entity_id,
        p.customer_name,
        p.customer_phone,
        deps,
      );
      await upsertRecord(
        db,
        'vehicles',
        row.entity_id,
        {
          parking_lot: lot,
          license_plate: p.license_plate,
          vehicle_type: p.vehicle_type,
          status: 'active',
          customer: customerRemote,
        },
        deps,
      );
      return 'pushed';
    }
    case 'passes': {
      const p = parsePayload<PassPayload>(row);
      const vehicle = db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(p.vehicle_local_id) as
        | Vehicle
        | undefined;
      if (!vehicle) return 'deferred';
      const vehicleRemote = await ensureVehicleRemote(db, lot, vehicle, deps);
      const customerRemote = await ensureCustomer(
        db,
        lot,
        p.customer_key,
        p.customer_name,
        p.customer_phone,
        deps,
      );
      await upsertRecord(
        db,
        'passes',
        row.entity_id,
        {
          parking_lot: lot,
          customer: customerRemote,
          vehicle: vehicleRemote,
          license_plate: p.license_plate,
          vehicle_type: p.vehicle_type,
          price: p.price,
          start_date: p.start_date,
          end_date: p.end_date,
          status: p.status,
          payment_status: p.payment_status,
          pass_type: p.pass_type,
          note: p.note,
        },
        deps,
      );
      return 'pushed';
    }
    case 'sessions':
      return pushSession(db, lot, deps, row);
    case 'payments':
      return pushPayment(db, lot, deps, row);
    case 'reservations':
      return pushReservation(db, lot, deps, row);
    case 'pass_refunds':
      return pushRefund(db, lot, deps, row);
    default:
      // Entity D4 (shifts/attendance) — phase sau; để nguyên pending.
      return 'deferred';
  }
}

async function processDelete(db: AppDb, deps: PushDeps, row: OutboxRow): Promise<Outcome> {
  const remote = findRemoteId(db, row.entity, row.entity_id);
  if (!remote) return 'noop'; // chưa từng push → không có gì để xoá
  await deps.delete(row.entity as PushEntity, remote);
  removeIdmap(db, row.entity, row.entity_id);
  return 'pushed';
}

/**
 * Push 1 batch outbox. Không throw vì lỗi từng row (đã map thành attempts/last_error);
 * chỉ throw khi DB hỏng bất thường. Caller (worker) bọc thêm try/catch.
 */
export async function pushOutboxOnce(
  db: AppDb,
  lot: string,
  deps: PushDeps,
  limit = 200,
): Promise<PushResult> {
  const result: PushResult = { pushed: 0, failed: 0, skipped: 0, permanent: 0, byEntity: {} };
  const rows = sortedRows(getPendingOutbox(db, limit).filter((r) => !isPermanentOutboxError(r.last_error)));

  for (const row of rows) {
    // Safety gate tiền: khoá nhóm payments trong phiên → giữ row pending, không push.
    if (row.entity === 'payments' && paymentBlock.blocked) {
      result.skipped += 1;
      continue;
    }
    if ((sessionFailures.get(row.id) ?? 0) >= MAX_OUTBOX_ATTEMPTS_PER_SESSION) {
      result.skipped += 1;
      continue;
    }
    try {
      const outcome = row.op === 'delete' ? await processDelete(db, deps, row) : await processUpsert(db, lot, deps, row);
      if (outcome === 'pushed') {
        markOutboxSynced(db, row.id);
        result.pushed += 1;
        const e = row.entity as PushEntity;
        result.byEntity[e] = (result.byEntity[e] ?? 0) + 1;
        if (row.entity === 'payments') recordPaymentSuccess();
        syncLogEvent(db, row.entity, String(row.entity_id), 'pushed');
      } else if (outcome === 'noop') {
        markOutboxSynced(db, row.id);
        if (row.entity === 'payments') recordPaymentSuccess();
        syncLogEvent(db, row.entity, String(row.entity_id), 'pushed-noop');
      } else {
        result.skipped += 1; // deferred — giữ pending, retry batch sau
      }
    } catch (e) {
      const status = httpStatusOf(e);
      if (status === 403) {
        markOutboxError(db, row.id, 'HTTP 403', true);
        result.permanent += 1;
        if (row.entity === 'payments') {
          blockPayments('Máy chủ từ chối ghi thanh toán (403) — kiểm tra phân quyền online.');
        }
        syncLogEvent(db, row.entity, String(row.entity_id), 'permanent-403');
        continue;
      }
      markOutboxError(db, row.id, sanitizePushError(e), false);
      const n = bumpSessionFailure(row.id);
      result.failed += 1;
      if (row.entity === 'payments') recordPaymentFailure();
      syncLogEvent(db, row.entity, String(row.entity_id), n >= MAX_OUTBOX_ATTEMPTS_PER_SESSION ? 'retry-limit' : 'push-error');
    }
  }
  return result;
}

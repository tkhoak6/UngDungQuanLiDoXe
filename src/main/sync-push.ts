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
  findRemoteId,
  getPendingOutbox,
  isPermanentOutboxError,
  markOutboxError,
  markOutboxSynced,
  removeIdmap,
  type OutboxRow,
  type PassPayload,
  type SpotPayload,
  type VehiclePayload,
  type ZonePayload,
} from './sync-outbox';

/** Entity outbox D2 push (khớp PB_COLLECTIONS key). */
export type PushEntity = 'zones' | 'spots' | 'vehicles' | 'passes' | 'customers';

/** Client thao tác server — inject được để test (không cần PB thật). */
export interface PushDeps {
  create: (entity: PushEntity, body: Record<string, unknown>) => Promise<{ id: string }>;
  update: (entity: PushEntity, remoteId: string, body: Record<string, unknown>) => Promise<void>;
  delete: (entity: PushEntity, remoteId: string) => Promise<void>;
}

/** Thứ tự push §2.4 (reference trước). Delete dùng đảo thứ tự dependency. */
export const PUSH_ENTITY_ORDER: readonly string[] = [
  'zones',
  'spots',
  'customers',
  'vehicles',
  'passes',
  'pass_refunds',
  'reservations',
  'sessions',
  'payments',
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

/** Test/reset hook — xoá bộ đếm lỗi phiên. */
export function resetPushSessionState(): void {
  sessionFailures.clear();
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
    default:
      // Entity khác (D3/D4) — D2 không push; để nguyên cho phase sau.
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
        syncLogEvent(db, row.entity, String(row.entity_id), 'pushed');
      } else if (outcome === 'noop') {
        markOutboxSynced(db, row.id);
        syncLogEvent(db, row.entity, String(row.entity_id), 'pushed-noop');
      } else {
        result.skipped += 1; // deferred — giữ pending, retry batch sau
      }
    } catch (e) {
      const status = httpStatusOf(e);
      if (status === 403) {
        markOutboxError(db, row.id, 'HTTP 403', true);
        result.permanent += 1;
        syncLogEvent(db, row.entity, String(row.entity_id), 'permanent-403');
        continue;
      }
      markOutboxError(db, row.id, sanitizePushError(e), false);
      const n = bumpSessionFailure(row.id);
      result.failed += 1;
      syncLogEvent(db, row.entity, String(row.entity_id), n >= MAX_OUTBOX_ATTEMPTS_PER_SESSION ? 'retry-limit' : 'push-error');
    }
  }
  return result;
}

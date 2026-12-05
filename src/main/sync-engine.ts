// Nền sync D1: store helpers (outbox/idmap/state) + LWW + upsert pull zones/spots
// (BE-043 Phase BE-D1, pb-sync-plan.md §2.2/§2.3/§3).
// - PULL read-only `zones` + `spots` (upsert local qua sync_idmap).
// - LWW: mới hơn thắng; chênh < 60s (đồng hồ lệch) → SERVER thắng (deterministic);
//   timestamp bằng nhau → device_id nhỏ thắng (§2.3).
// - Ngoại lệ §2.3: `parking_spots.status` là derived từ sessions (occupied khi có
//   session parked) → giữ 'occupied' local, không tin LWW khi server báo khác.
// - KHÔNG hook write path nghiệp vụ (D2–D4 làm sau); file này thuần + test được.
import type { AppDb } from './db';
import type {
  Reservation,
  ReservationStatus,
  SpotStatus,
  ZoneVehicleAllowed,
} from '../shared/types';
import { deviceShortId } from './sync-device';
import { localAddDays } from './localtime';

/** Ngưỡng đồng hồ lệch: chênh dưới mức này → server thắng (§2.3). */
export const LWW_SKEW_MS = 60_000;

/** Entities D1 pull (thứ tự §2.4: zones trước để spots đủ FK cha). */
export const SYNC_PULL_ENTITIES_D1 = ['zones', 'spots'] as const;

/**
 * Entities pull D3.5 (BE-046): D1 + `reservations` (cuối — zone/spot cha đã đủ
 * map local trước khi upsert con, đúng thứ tự §2.4).
 */
export const SYNC_PULL_ENTITIES_D35 = ['zones', 'spots', 'reservations'] as const;

export type LwwWinner = 'local' | 'remote';

/**
 * `'YYYY-MM-DD HH:MM:SS'` (UTC, DB) hoặc ISO → epoch ms. NaN khi hỏng.
 * Chuỗi DB không có offset → ép `Z` (UTC, khớp datetime('now') của SQLite).
 */
export function parseSyncTime(s: string | null | undefined): number {
  if (typeof s !== 'string' || !s.trim()) return NaN;
  const t = s.trim();
  if (t.includes('T')) return new Date(t).getTime();
  const zoned = /Z$|[+-]\d{2}:?\d{2}$/.test(t) ? t : `${t}Z`;
  return new Date(zoned.replace(' ', 'T')).getTime();
}

/**
 * Luật conflict LWW + device_id (§2.3). Trả bên thắng:
 * - 1 bên giờ hỏng → bên còn lại thắng (local hỏng → remote; remote hỏng → local).
 * - Chênh < 60s → 'remote' (server thắng, tránh flip-flop 2 máy).
 * - Còn lại bên mới hơn thắng; bằng nhau → device_id (bỏ gạch, lowercase) nhỏ thắng;
 *   thiếu tag remote → 'remote' (deterministic).
 */
export function resolveLww(
  localUpdatedAt: string | null | undefined,
  remoteUpdated: string | null | undefined,
  localDeviceId: string,
  remoteDeviceShort?: string | null,
): LwwWinner {
  const l = parseSyncTime(localUpdatedAt);
  const r = parseSyncTime(remoteUpdated);
  if (!Number.isFinite(l)) return 'remote';
  if (!Number.isFinite(r)) return 'local';
  // Bằng nhau chính xác → phá hòa bằng device_id (§2.3c: device nhỏ thắng).
  // (Đặt trước ngưỡng 60s — nếu không nhánh dưới đã nuốt mất trường hợp này.)
  if (r === l) {
    const ln = (localDeviceId ?? '').replace(/-/g, '').toLowerCase();
    const rn = (remoteDeviceShort ?? '').toLowerCase();
    if (!rn) return 'remote';
    return rn <= ln ? 'remote' : 'local';
  }
  if (Math.abs(r - l) < LWW_SKEW_MS) return 'remote';
  return r > l ? 'remote' : 'local';
}

/** Rút tag `[DEV:xxxxxxxx]` trong note server (echo/push D2+ chèn). */
export function extractDevTag(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  const m = /\[DEV:([0-9a-f]{8})\]/i.exec(note);
  return m ? m[1].toLowerCase() : null;
}

/** true = row do chính máy này đẩy lên (pull về phải bỏ qua — §2.3 echo-skip). */
export function isEchoRecord(note: unknown, deviceId: string): boolean {
  const tag = extractDevTag(note);
  if (!tag || !deviceId) return false;
  return tag === deviceShortId(deviceId);
}

// ---- store helpers (sync_state / sync_idmap / sync_outbox) ----

/** Số row outbox chưa đẩy (`synced_at IS NULL`) — hiện ở `sync:status`. */
export function getPendingCount(db: AppDb): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM sync_outbox WHERE synced_at IS NULL`)
    .get() as { c: number };
  return row.c;
}

/** Con trỏ pull: `updated` server lớn nhất đã pull của entity (null = chưa pull). */
export function getLastPull(db: AppDb, entity: string): string | null {
  const row = db.prepare(`SELECT last_pull FROM sync_state WHERE entity = ?`).get(entity) as
    | { last_pull: string | null }
    | undefined;
  return row?.last_pull ?? null;
}

/** Cập nhật con trỏ pull (upsert theo entity). */
export function setLastPull(db: AppDb, entity: string, iso: string): void {
  db.prepare(
    `INSERT INTO sync_state (entity, last_pull, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(entity) DO UPDATE SET last_pull = excluded.last_pull, updated_at = datetime('now')`,
  ).run(entity, iso);
}

/** local_id đã map với remote_id (null = chưa map). */
export function findLocalId(db: AppDb, entity: string, remoteId: string): number | null {
  const row = db
    .prepare(`SELECT local_id FROM sync_idmap WHERE entity = ? AND remote_id = ?`)
    .get(entity, remoteId) as { local_id: number } | undefined;
  return row?.local_id ?? null;
}

/** Lưu map local ↔ remote (ghi đè khi đã có — idempotent). */
export function saveIdmap(db: AppDb, entity: string, localId: number, remoteId: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO sync_idmap (entity, local_id, remote_id) VALUES (?, ?, ?)`,
  ).run(entity, localId, remoteId);
}

// ---- mapping server → local (D1 read-only; parity với pb-client.ts §1.1) ----

/** Server zones.status → local is_active (lạ/khác 'active' → 0, an toàn). */
export function pbZoneStatusToLocal(s: unknown): 0 | 1 {
  return typeof s === 'string' && s.trim().toLowerCase() === 'active' ? 1 : 0;
}

/**
 * Server zones.vehicle_type (đơn) → local vehicle_type_allowed.
 * Server có thêm bicycle/e_bike/truck (local không có) → 'both' (nới, không chặn xe).
 */
export function pbVehicleToLocalAllowed(v: unknown): ZoneVehicleAllowed {
  if (v === 'car' || v === 'motorbike') return v;
  return 'both';
}

/** Server parking_spots.status → local (parity pb-client: 'empty' ↔ 'available'). */
export function pbSpotStatusToLocal(s: unknown): SpotStatus {
  switch ((typeof s === 'string' ? s : '').trim()) {
    case 'empty':
      return 'available';
    case 'occupied':
    case 'reserved':
    case 'maintenance':
      return s as SpotStatus;
    default:
      return 'available';
  }
}

/**
 * Sinh `code` local (UNIQUE, ≤10 ký tự) cho zone pull về (server không có code —
 * giữ map chính trong sync_idmap, code chỉ để thỏa UNIQUE local).
 */
export function deriveZoneCode(remoteId: string): string {
  const tail = (remoteId ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-8).toUpperCase() || 'XX';
  return `PB${tail}`.slice(0, 10);
}

function toStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export interface PbZoneRecord {
  id: string;
  name?: unknown;
  capacity?: unknown;
  status?: unknown;
  vehicle_type?: unknown;
  updated?: unknown;
  note?: unknown;
}

export interface PbSpotRecord {
  id: string;
  zone?: unknown; // relation: id string hoặc object {id}
  code?: unknown; // ↔ local spot_number
  status?: unknown;
  updated?: unknown;
  note?: unknown;
}

export type PullAction =
  | 'inserted'
  | 'updated'
  | 'updated-derived' // spots: giữ 'occupied' local do còn xe parked (§2.3 ngoại lệ)
  | 'skipped-echo'
  | 'skipped-lww'
  | 'skipped-no-parent' // spots: zone cha chưa map (để lại, batch sau retry §2.4)
  | 'skipped-duplicate' // reservations D3.5: local đã có cùng biển + khung giờ chồng lấn → giữ bản local
  | 'skipped-invalid';

export interface PullResult {
  action: PullAction;
  localId: number | null;
}

function zoneRemoteIdOf(r: PbZoneRecord): string {
  return toStr(r.id).trim();
}

/**
 * Upsert 1 zone pull về (idempotent — chạy lại cùng snapshot không đổi DB sau lần 1,
 * trừ khi LWW cho remote thắng). Giá local (price_*) giữ nguyên (local-only §1 #3).
 */
export function upsertPulledZone(db: AppDb, remote: PbZoneRecord, deviceId: string): PullResult {
  const remoteId = zoneRemoteIdOf(remote);
  if (!remoteId) return { action: 'skipped-invalid', localId: null };
  const mappedId = findLocalId(db, 'zones', remoteId);
  if (isEchoRecord(remote.note, deviceId)) return { action: 'skipped-echo', localId: mappedId };

  const name =
    typeof remote.name === 'string' && remote.name.trim()
      ? remote.name.trim().slice(0, 100)
      : `Khu ${remoteId.slice(-6)}`;
  const capRaw = typeof remote.capacity === 'number' ? Math.floor(remote.capacity) : NaN;
  const capacity = Number.isInteger(capRaw) && capRaw > 0 ? Math.min(capRaw, 2000) : 1;
  const allowed = pbVehicleToLocalAllowed(remote.vehicle_type);
  const active = pbZoneStatusToLocal(remote.status);

  if (mappedId === null) {
    const base = deriveZoneCode(remoteId);
    for (let i = 0; i < 5; i++) {
      const code = i === 0 ? base : `${base.slice(0, 8)}${i}`;
      try {
        const r = db
          .prepare(
            `INSERT INTO parking_zones
               (code, name, vehicle_type_allowed, capacity, price_per_hour, price_per_day, is_active)
             VALUES (?, ?, ?, ?, 0, 0, ?)`,
          )
          .run(code, name, allowed, capacity, active);
        const id = Number(r.lastInsertRowid);
        saveIdmap(db, 'zones', id, remoteId);
        return { action: 'inserted', localId: id };
      } catch (e) {
        if (!(e instanceof Error) || !/UNIQUE/i.test(e.message)) throw e;
      }
    }
    return { action: 'skipped-invalid', localId: null };
  }

  const cur = db.prepare(`SELECT * FROM parking_zones WHERE id = ?`).get(mappedId) as
    | { id: number; updated_at: string }
    | undefined;
  if (!cur) {
    // Map treo (row local bị xóa tay) → xóa map, làm lại như mới (đệ quy đúng 1 lần).
    db.prepare(`DELETE FROM sync_idmap WHERE entity = 'zones' AND remote_id = ?`).run(remoteId);
    return upsertPulledZone(db, remote, deviceId);
  }
  const winner = resolveLww(cur.updated_at, toStr(remote.updated), deviceId, extractDevTag(remote.note));
  if (winner === 'local') return { action: 'skipped-lww', localId: mappedId };
  db.prepare(
    `UPDATE parking_zones SET name = ?, vehicle_type_allowed = ?, capacity = ?, is_active = ? WHERE id = ?`,
  ).run(name, allowed, capacity, active, mappedId);
  return { action: 'updated', localId: mappedId };
}

function spotZoneRemoteIdOf(zone: unknown): string {
  if (typeof zone === 'string') return zone.trim();
  if (typeof zone === 'object' && zone !== null && typeof (zone as { id?: unknown }).id === 'string') {
    return ((zone as { id: string }).id ?? '').trim();
  }
  return '';
}

/**
 * Upsert 1 spot pull về. Zone cha chưa map → skip (retry batch sau, §2.4).
 * Ngoại lệ §2.3: chỗ còn xe parked local → giữ 'occupied', chỉ cập nhật zone/code.
 */
export function upsertPulledSpot(db: AppDb, remote: PbSpotRecord, deviceId: string): PullResult {
  const remoteId = toStr(remote.id).trim();
  if (!remoteId) return { action: 'skipped-invalid', localId: null };
  const mappedId = findLocalId(db, 'spots', remoteId);
  if (isEchoRecord(remote.note, deviceId)) return { action: 'skipped-echo', localId: mappedId };

  const zoneRemoteId = spotZoneRemoteIdOf(remote.zone);
  const zoneLocalId = zoneRemoteId ? findLocalId(db, 'zones', zoneRemoteId) : null;
  if (zoneLocalId === null) return { action: 'skipped-no-parent', localId: mappedId };

  const spotNumber =
    typeof remote.code === 'string' && remote.code.trim()
      ? remote.code.trim().slice(0, 50)
      : `P-${remoteId.slice(-6)}`;
  const status = pbSpotStatusToLocal(remote.status);

  if (mappedId === null) {
    try {
      const r = db
        .prepare(`INSERT INTO parking_spots (zone_id, spot_number, status) VALUES (?, ?, ?)`)
        .run(zoneLocalId, spotNumber, status);
      const id = Number(r.lastInsertRowid);
      saveIdmap(db, 'spots', id, remoteId);
      return { action: 'inserted', localId: id };
    } catch (e) {
      if (!(e instanceof Error) || !/UNIQUE/i.test(e.message)) throw e;
      // Đụng (zone_id, spot_number) với row local có sẵn (VD seed tay trùng mã) →
      // nhận row đó làm counterpart + đi tiếp luồng LWW bên dưới.
      const dup = db
        .prepare(`SELECT id FROM parking_spots WHERE zone_id = ? AND spot_number = ?`)
        .get(zoneLocalId, spotNumber) as { id: number } | undefined;
      if (!dup) return { action: 'skipped-invalid', localId: null };
      saveIdmap(db, 'spots', dup.id, remoteId);
      return applySpotUpdate(db, dup.id, zoneLocalId, spotNumber, status, remote, deviceId);
    }
  }

  const cur = db.prepare(`SELECT * FROM parking_spots WHERE id = ?`).get(mappedId) as
    | { id: number; updated_at: string }
    | undefined;
  if (!cur) {
    db.prepare(`DELETE FROM sync_idmap WHERE entity = 'spots' AND remote_id = ?`).run(remoteId);
    return upsertPulledSpot(db, remote, deviceId);
  }
  return applySpotUpdate(db, mappedId, zoneLocalId, spotNumber, status, remote, deviceId);
}

function applySpotUpdate(
  db: AppDb,
  localId: number,
  zoneLocalId: number,
  spotNumber: string,
  remoteStatus: SpotStatus,
  remote: PbSpotRecord,
  deviceId: string,
): PullResult {
  const cur = db.prepare(`SELECT updated_at FROM parking_spots WHERE id = ?`).get(localId) as
    | { updated_at: string }
    | undefined;
  if (!cur) return { action: 'skipped-invalid', localId: null };
  const winner = resolveLww(cur.updated_at, toStr(remote.updated), deviceId, extractDevTag(remote.note));
  if (winner === 'local') return { action: 'skipped-lww', localId };
  // Ngoại lệ §2.3: status derived từ sessions — còn xe parked thì giữ 'occupied'.
  const busy = (
    db
      .prepare(`SELECT COUNT(*) AS c FROM parking_sessions WHERE spot_id = ? AND status = 'parked'`)
      .get(localId) as { c: number }
  ).c;
  if (busy > 0 && remoteStatus !== 'occupied') {
    db.prepare(`UPDATE parking_spots SET zone_id = ?, spot_number = ? WHERE id = ?`).run(
      zoneLocalId,
      spotNumber,
      localId,
    );
    return { action: 'updated-derived', localId };
  }
  try {
    db.prepare(`UPDATE parking_spots SET zone_id = ?, spot_number = ?, status = ? WHERE id = ?`).run(
      zoneLocalId,
      spotNumber,
      remoteStatus,
      localId,
    );
  } catch (e) {
    if (!(e instanceof Error) || !/UNIQUE/i.test(e.message)) throw e;
    return { action: 'skipped-invalid', localId };
  }
  return { action: 'updated', localId };
}

// ---------------------------------------------------------------- pull reservations (D3.5, BE-046) ---
// Desktop đã PUSH reservations (D3) nhưng chưa PULL — khách đặt chỗ trên điện
// thoại thì quầy không thấy. Worker pull `reservations` (filter lot + updated,
// §2.4) rồi upsert local qua sync_idmap + LWW §2.3, để dùng được NGAY ở luồng
// check-in hiện tại (`sessions:check-in` + `reservations:today`, KHÔNG sửa IPC cũ).
//
// Quyết định thiết kế (ghi rõ theo hợp đồng):
// 1. `confirmed` (server) → `pending` local (KHÁC `pbReservationStatusToLocal`
//    trong pb-client.ts map confirmed→active): local chỉ check-in được mã
//    `pending` (handler từ chối non-pending), nên pending/confirmed đều về
//    pending để quầy check-in ngay. `checked_in` → `completed` (mobile đã dùng
//    → terminal, quầy không check-in lại).
// 2. Xe/biển chưa có local → TẠO vehicle tối thiểu (license_plate chuẩn hóa,
//    vehicle_type từ server, owner = guest_* snapshot). Nhờ đó check-in đối
//    soát SĐT (M2) qua được ngay mà không cần quầy nhập tay trước.
// 3. user_id (NOT NULL FK): khớp user local theo SĐT (phone/username) khi mobile
//    trùng tài khoản đã đăng ký; nếu không → 1 user shell DÙNG CHUNG
//    `mobile-sync` (customer, is_active=0, password_hash unusable, phone NULL —
//    KHÔNG squat SĐT để đăng ký local sau không đụng UNIQUE).
// 4. Chống trùng: local đã có row `pending`/`active` cùng zone + cùng biển +
//    khung giờ CHỒNG LẤN → `skipped-duplicate`, giữ bản local (không tạo bản
//    sao, không ghi idmap — lần pull sau (nếu remote update) vẫn detect lại).
// 5. Trạng thái terminal local `completed` (xe đã vào bãi) → pull KHÔNG bao giờ
//    ghi đè (kể cả remote mới hơn): `skipped-lww`.

export interface PbReservationRecord {
  id: string;
  parking_lot?: unknown;
  reserved_from?: unknown;
  reserved_to?: unknown;
  status?: unknown;
  vehicle_type?: unknown;
  license_plate?: unknown;
  guest_name?: unknown;
  guest_phone?: unknown;
  zone?: unknown; // relation: id string hoặc object {id}
  spot?: unknown; // relation: id string hoặc object {id}
  note?: unknown;
  updated?: unknown;
}

/** Username user shell dùng chung cho đặt chỗ mobile không khớp user local. */
export const PULL_RESERVATION_FALLBACK_USER = 'mobile-sync';

/**
 * Status server → local cho PULL (lệch pb-client ở `confirmed`: về `pending`
 * để check-in được ngay — xem quyết định #1 ở trên).
 * Trả null khi enum lạ → caller `skipped-invalid`.
 */
export function pbReservationStatusToLocalPull(s: unknown): ReservationStatus | null {
  switch (typeof s === 'string' ? s.trim() : '') {
    case 'pending':
    case 'confirmed':
      return 'pending';
    case 'checked_in':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'no_show':
      return 'expired';
    default:
      return null;
  }
}

/** 'HH:mm' → phút từ 00:00 (NaN khi sai format). */
function pullToMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Chuẩn hóa datetime server về 'YYYY-MM-DD HH:mm:ss'.
 * Chấp nhận 'YYYY-MM-DD HH:mm(:ss)(.SSS)(Z)' và ISO 'T...Z' (PB trả về).
 * Trả null khi không parse được.
 */
export function normalizePullDateTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace('T', ' ');
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?/.exec(t);
  if (!m) return null;
  return `${m[1]} ${m[2]}:${m[3] ?? '00'}`;
}

/** Biển số chuẩn hóa như check-in (UPPERCASE, strip space — không throw). */
export function normalizePullPlate(v: unknown): string {
  return (typeof v === 'string' ? v : '').trim().toUpperCase().replace(/\s+/g, '');
}

/** Đọc relation id (string hoặc {id}) — cùng pattern spotZoneRemoteIdOf. */
function pullRelationIdOf(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (v !== null && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') {
    return ((v as { id: string }).id ?? '').trim();
  }
  return '';
}

export interface ReservationWindowLocal {
  date: string; // NGÀY BẮT ĐẦU (= date part của reserved_from)
  start: string; // 'HH:mm'
  end: string; // 'HH:mm' (end <= start = qua đêm — cùng quy ước local)
  expiresAt: string; // reserved_to + 20p (wall local, khớp expires_at local)
  from: string; // 'YYYY-MM-DD HH:mm:ss' (= reserved_from)
  to: string; // 'YYYY-MM-DD HH:mm:ss' (= reserved_to)
}

/**
 * Tách khung server (reserved_from/to) về field local.
 * Trả null khi: giờ hỏng, from >= to, `start === end` (CHECK local cấm),
 * duration ngoài 15p–4h (CHECK local `BETWEEN 900 AND 14400` — mobile ghi trực
 * tiếp PB có thể tạo khung lạ, từ chối sớm thay vì rớt CHECK lúc INSERT).
 */
export function splitReservationWindow(from: string, to: string): ReservationWindowLocal | null {
  const dateM = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}$/.exec(from);
  const toM = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}$/.exec(to);
  if (!dateM || !toM) return null;
  const date = dateM[1];
  const start = dateM[2];
  const end = toM[2];
  if (to <= from || start === end) return null;
  // Duration theo wall-clock (giống reservationDurationMin ở ipc-handlers).
  let dur = pullToMinutes(end) - pullToMinutes(start);
  if (!Number.isFinite(dur)) return null;
  if (dur <= 0) dur += 24 * 60;
  if (dur < 15 || dur > 240) return null;
  // expires_at local = giờ KẾT THÚC + 20p (tự tràn ngày khi qua đêm).
  let total = pullToMinutes(end) + 20;
  let expDate = to.slice(0, 10);
  if (total >= 24 * 60) {
    total -= 24 * 60;
    expDate = localAddDays(expDate, 1);
  }
  const expiresAt = `${expDate} ${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`;
  return { date, start, end, expiresAt, from, to };
}

/** Khung wall local của 1 row reservations (phục vụ check chồng lấn). */
function localWindowOf(r: { date: string; start_time: string; end_time: string }): {
  from: string;
  to: string;
} {
  const from = `${r.date} ${r.start_time}:00`;
  const toDate = r.end_time > r.start_time ? r.date : localAddDays(r.date, 1);
  return { from, to: `${toDate} ${r.end_time}:00` };
}

function windowsOverlap(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  return aFrom < bTo && bFrom < aTo;
}

/**
 * Tìm row local `pending`/`active` cùng zone + cùng biển có khung giờ chồng lấn
 * (chống trùng D3.5 — mobile đặt lại khung đã giữ ở quầy).
 */
function findOverlappingLocal(
  db: AppDb,
  zoneLocalId: number,
  plate: string,
  from: string,
  to: string,
  excludeId: number | null,
): { id: number } | undefined {
  const rows = db
    .prepare(
      `SELECT id, date, start_time, end_time FROM reservations
        WHERE zone_id = ? AND license_plate = ? AND status IN ('pending', 'active')`,
    )
    .all(zoneLocalId, plate) as Array<{ id: number; date: string; start_time: string; end_time: string }>;
  for (const r of rows) {
    if (excludeId !== null && r.id === excludeId) continue;
    const w = localWindowOf(r);
    if (windowsOverlap(from, to, w.from, w.to)) return { id: r.id };
  }
  return undefined;
}

/** Khớp user local theo SĐT, nếu không → user shell dùng chung (quyết định #3). */
function ensurePullUser(db: AppDb, guestPhone: string, guestName: string): number {
  if (guestPhone) {
    const found = db
      .prepare(`SELECT id FROM users WHERE phone = ? OR username = ?`)
      .get(guestPhone, guestPhone) as { id: number } | undefined;
    if (found) return found.id;
  }
  const fb = db
    .prepare(`SELECT id FROM users WHERE username = ?`)
    .get(PULL_RESERVATION_FALLBACK_USER) as { id: number } | undefined;
  if (fb) return fb.id;
  const role = db.prepare(`SELECT id FROM roles WHERE name = 'customer'`).get() as
    | { id: number }
    | undefined;
  if (!role) throw new Error('SYNC_PULL_NO_CUSTOMER_ROLE');
  const r = db
    .prepare(
      `INSERT INTO users (username, password_hash, full_name, phone, role_id, is_active)
       VALUES (?, 'PB_SYNC_NO_LOGIN', ?, NULL, ?, 0)`,
    )
    .run(
      PULL_RESERVATION_FALLBACK_USER,
      (guestName || 'Khách mobile (sync)').slice(0, 200),
      role.id,
    );
  return Number(r.lastInsertRowid);
}

/** Tìm xe theo biển, chưa có → tạo vehicle tối thiểu (quyết định #2). */
function ensurePullVehicle(
  db: AppDb,
  plate: string,
  vehicleType: 'car' | 'motorbike',
  ownerName: string,
  ownerPhone: string,
): number {
  const found = db.prepare(`SELECT id FROM vehicles WHERE license_plate = ?`).get(plate) as
    | { id: number }
    | undefined;
  if (found) return found.id;
  const r = db
    .prepare(
      `INSERT INTO vehicles (license_plate, vehicle_type, owner_name, owner_phone)
       VALUES (?, ?, ?, ?)`,
    )
    .run(plate, vehicleType, ownerName.slice(0, 100), ownerPhone.slice(0, 20));
  return Number(r.lastInsertRowid);
}

/**
 * Sinh mã local `R-YYYYMMDD-####` theo date (COUNT + skip mã đã tồn tại).
 * Trả null khi ngày đầy (>9999 mã — không thực tế, từ chối thay vì vỡ GLOB).
 */
function genPullReservationCode(db: AppDb, date: string): string | null {
  const compact = date.replace(/-/g, '');
  let n = (db.prepare(`SELECT COUNT(*) AS c FROM reservations WHERE date = ?`).get(date) as { c: number }).c + 1;
  for (let i = 0; i < 100; i++) {
    if (n > 9999) return null;
    const code = `R-${compact}-${String(n).padStart(4, '0')}`;
    const dup = db.prepare(`SELECT 1 FROM reservations WHERE code = ?`).get(code);
    if (!dup) return code;
    n += 1;
  }
  return null;
}

/**
 * Upsert 1 reservation pull về (idempotent — chạy lại cùng snapshot không đổi
 * DB sau lần 1, trừ khi LWW cho remote thắng). Row tạo ra thỏa mọi guard của
 * `sessions:check-in` (pending + đúng biển/SĐT/ngày/zone + spot reserved) nên
 * quầy check-in được ngay, KHÔNG sửa IPC cũ.
 */
export function upsertPulledReservation(
  db: AppDb,
  remote: PbReservationRecord,
  deviceId: string,
): PullResult {
  const remoteId = toStr(remote.id).trim();
  if (!remoteId) return { action: 'skipped-invalid', localId: null };
  const mappedId = findLocalId(db, 'reservations', remoteId);
  if (isEchoRecord(remote.note, deviceId)) return { action: 'skipped-echo', localId: mappedId };

  const localStatus = pbReservationStatusToLocalPull(remote.status);
  if (!localStatus) return { action: 'skipped-invalid', localId: mappedId };

  const plate = normalizePullPlate(remote.license_plate);
  if (plate.length < 2) return { action: 'skipped-invalid', localId: mappedId };

  const from = normalizePullDateTime(remote.reserved_from);
  const to = normalizePullDateTime(remote.reserved_to);
  if (!from || !to) return { action: 'skipped-invalid', localId: mappedId };
  const win = splitReservationWindow(from, to);
  if (!win) return { action: 'skipped-invalid', localId: mappedId };

  const zoneRemoteId = pullRelationIdOf(remote.zone);
  const zoneLocalId = zoneRemoteId ? findLocalId(db, 'zones', zoneRemoteId) : null;
  if (zoneLocalId === null) return { action: 'skipped-no-parent', localId: mappedId };

  const spotRemoteId = pullRelationIdOf(remote.spot);
  const spotMapped = spotRemoteId ? findLocalId(db, 'spots', spotRemoteId) : null;

  const vehicleType: 'car' | 'motorbike' = remote.vehicle_type === 'car' ? 'car' : 'motorbike';
  const guestPhone = toStr(remote.guest_phone).trim().slice(0, 20);
  const guestName = toStr(remote.guest_name).trim().slice(0, 100);

  // ---- UPDATE path (đã có idmap) ----
  if (mappedId !== null) {
    const cur = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(mappedId) as
      | Reservation
      | undefined;
    if (!cur) {
      // Map treo (row local bị xóa tay) → xóa map, làm lại như mới (đúng 1 lần).
      db.prepare(`DELETE FROM sync_idmap WHERE entity = 'reservations' AND remote_id = ?`).run(remoteId);
      return upsertPulledReservation(db, remote, deviceId);
    }
    // Terminal local: xe đã vào bãi → KHÔNG bao giờ ghi đè (quyết định #5).
    if (cur.status === 'completed') return { action: 'skipped-lww', localId: mappedId };
    const winner = resolveLww(cur.updated_at, toStr(remote.updated), deviceId, extractDevTag(remote.note));
    if (winner === 'local') return { action: 'skipped-lww', localId: mappedId };

    // Spot mới chỉ giữ khi còn pending + ô mapped còn trống đúng zone.
    let newSpot: number | null = null;
    if (localStatus === 'pending' && spotMapped !== null) {
      const s = db.prepare(`SELECT status, zone_id FROM parking_spots WHERE id = ?`).get(spotMapped) as
        | { status: string; zone_id: number }
        | undefined;
      if (s && s.status === 'available' && s.zone_id === zoneLocalId) newSpot = spotMapped;
    }
    const vehicleId = ensurePullVehicle(db, plate, vehicleType, guestName, guestPhone);
    db.prepare(
      `UPDATE reservations SET vehicle_id = ?, license_plate = ?, customer_phone = ?,
        zone_id = ?, spot_id = ?, date = ?, start_time = ?, end_time = ?,
        status = ?, expires_at = ? WHERE id = ?`,
    ).run(
      vehicleId,
      plate,
      guestPhone,
      zoneLocalId,
      newSpot,
      win.date,
      win.start,
      win.end,
      localStatus,
      win.expiresAt,
      mappedId,
    );
    // Bookkeeping chỗ: nhả ô cũ khi rời pending/đổi ô; giữ ô mới khi pending.
    if (cur.spot_id !== null && (localStatus !== 'pending' || cur.spot_id !== newSpot)) {
      db.prepare(`UPDATE parking_spots SET status = 'available' WHERE id = ? AND status = 'reserved'`).run(
        cur.spot_id,
      );
    }
    if (newSpot !== null && newSpot !== cur.spot_id) {
      db.prepare(`UPDATE parking_spots SET status = 'reserved' WHERE id = ? AND status = 'available'`).run(
        newSpot,
      );
    }
    return { action: 'updated', localId: mappedId };
  }

  // ---- INSERT path: chống trùng plate + khung giờ chồng lấn (quyết định #4) ----
  const dup = findOverlappingLocal(db, zoneLocalId, plate, win.from, win.to, null);
  if (dup) return { action: 'skipped-duplicate', localId: dup.id };

  const userId = ensurePullUser(db, guestPhone, guestName);
  const vehicleId = ensurePullVehicle(db, plate, vehicleType, guestName, guestPhone);
  const code = genPullReservationCode(db, win.date);
  if (!code) return { action: 'skipped-invalid', localId: null };

  // Chỉ giữ ô khi đặt còn hiệu lực (pending) + ô mapped còn trống đúng zone.
  let spotId: number | null = null;
  if (localStatus === 'pending' && spotMapped !== null) {
    const s = db.prepare(`SELECT status, zone_id FROM parking_spots WHERE id = ?`).get(spotMapped) as
      | { status: string; zone_id: number }
      | undefined;
    if (s && s.status === 'available' && s.zone_id === zoneLocalId) spotId = spotMapped;
  }
  try {
    const r = db
      .prepare(
        `INSERT INTO reservations
          (code, user_id, vehicle_id, license_plate, customer_phone, zone_id, spot_id,
           date, start_time, end_time, status, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        code,
        userId,
        vehicleId,
        plate,
        guestPhone,
        zoneLocalId,
        spotId,
        win.date,
        win.start,
        win.end,
        localStatus,
        win.expiresAt,
      );
    const id = Number(r.lastInsertRowid);
    if (spotId !== null) {
      db.prepare(`UPDATE parking_spots SET status = 'reserved' WHERE id = ? AND status = 'available'`).run(
        spotId,
      );
    }
    saveIdmap(db, 'reservations', id, remoteId);
    return { action: 'inserted', localId: id };
  } catch (e) {
    if (!(e instanceof Error) || !/UNIQUE|CHECK/i.test(e.message)) throw e;
    return { action: 'skipped-invalid', localId: null };
  }
}

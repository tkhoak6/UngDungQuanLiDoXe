// Nền sync D1: store helpers (outbox/idmap/state) + LWW + upsert pull zones/spots
// (BE-043 Phase BE-D1, pb-sync-plan.md §2.2/§2.3/§3).
// - PULL read-only `zones` + `spots` (upsert local qua sync_idmap).
// - LWW: mới hơn thắng; chênh < 60s (đồng hồ lệch) → SERVER thắng (deterministic);
//   timestamp bằng nhau → device_id nhỏ thắng (§2.3).
// - Ngoại lệ §2.3: `parking_spots.status` là derived từ sessions (occupied khi có
//   session parked) → giữ 'occupied' local, không tin LWW khi server báo khác.
// - KHÔNG hook write path nghiệp vụ (D2–D4 làm sau); file này thuần + test được.
import type { AppDb } from './db';
import type { SpotStatus, ZoneVehicleAllowed } from '../shared/types';
import { deviceShortId } from './sync-device';

/** Ngưỡng đồng hồ lệch: chênh dưới mức này → server thắng (§2.3). */
export const LWW_SKEW_MS = 60_000;

/** Entities D1 pull (thứ tự §2.4: zones trước để spots đủ FK cha). */
export const SYNC_PULL_ENTITIES_D1 = ['zones', 'spots'] as const;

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

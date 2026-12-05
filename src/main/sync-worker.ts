// Worker nền sync D1 (BE-043 Phase BE-D1, pb-sync-plan.md §3).
// Interval 20s (trong khung 15–30s của plan); mỗi vòng:
//   1. Bỏ qua khi offline (`pbGetStatus().online === false`).
//   2. Bỏ qua khi chưa cấu hình lot (`requirePbParkingLot` throw → reason 'no-lot').
//      Khóa push D2+ cũng dùng `canPush()` này (chặn push khi chưa có lot).
//   3. PULL read-only `zones` → `spots` (qua `pbLotFilter`, sort `updated`),
//      cập nhật `last_pull`, upsert local qua idmap + LWW + log file riêng.
// D1 KHÔNG push outbox (pending chỉ báo số lượng ở `sync:status`).
// Mọi lỗi mạng/server đều nuốt gọn thành reason/message Việt (không throw ra
// interval, không lộ payload — log file chỉ entity+id+status).
import type { AppDb } from './db';
import { getPbClient, pbEnsureAuth, pbGetStatus, pbLotFilter, PB_COLLECTIONS, requirePbParkingLot } from './pb-client';
import type { PbStatus } from '../shared/types';
import { getOrCreateDeviceId } from './sync-device';
import { syncLogEvent } from './sync-logger';
import { pushOutboxOnce, type PushDeps } from './sync-push';
import {
  SYNC_PULL_ENTITIES_D35,
  getLastPull,
  getPendingCount,
  setLastPull,
  upsertPulledReservation,
  upsertPulledSpot,
  upsertPulledZone,
  type PbReservationRecord,
  type PbSpotRecord,
  type PbZoneRecord,
  type PullAction,
} from './sync-engine';

/** Interval worker (20s — trong khung 15–30s của plan §2.2). */
export const SYNC_INTERVAL_MS = 20_000;

/** Kết quả 1 vòng sync (map thẳng sang IPC `sync:now`). */
export interface SyncRunResult {
  ran: boolean;
  reason: 'ok' | 'offline' | 'no-lot' | 'pull-error';
  message?: string;
  pulled?: { zones: number; spots: number; reservations: number };
  pushed?: {
    zones: number;
    spots: number;
    vehicles: number;
    passes: number;
    sessions: number;
    payments: number;
    reservations: number;
    refunds: number;
    total: number;
  };
  pending?: number;
}

export type PbListFn = (
  db: AppDb,
  collection: string,
  filter: string,
) => Promise<Array<Record<string, unknown>>>;

export interface SyncDeps {
  getStatus: (db: AppDb) => Promise<PbStatus>;
  listCollection: PbListFn;
  /**
   * D2: factory tạo client push. Test/D1 bỏ trống → KHÔNG push (chỉ pull).
   * Worker thật dùng `makeDefaultPushDeps` (auth 1 lần/batch).
   */
  pushFactory?: (db: AppDb) => Promise<PushDeps>;
}

/** Pull 1 page-loop tối đa 50 pages × 200 (đủ cho zones/spots 1 bãi). */
async function pbListAll(db: AppDb, collection: string, filter: string): Promise<Array<Record<string, unknown>>> {
  const pb = getPbClient(db);
  if (!pb) throw new Error('PB_DISABLED');
  try {
    // Best-effort: có session online thì refresh; chưa login thì thử tiếp không
    // auth (server tự 401 → vòng này pull-error, quầy vẫn chạy local).
    await pbEnsureAuth(db);
  } catch {
    // ignore — thử list tiếp, lỗi thật xử lý ở dưới
  }
  const out: Array<Record<string, unknown>> = [];
  let page = 1;
  for (;;) {
    const res = await pb.collection(collection).getList(page, 200, { filter, sort: 'updated' });
    out.push(...((res.items as Array<Record<string, unknown>>) ?? []));
    if (res.totalPages <= page) break;
    page += 1;
    if (page > 50) break;
  }
  return out;
}

/** Timeout 1 request push record (ms). */
export const PB_PUSH_TIMEOUT_MS = 8000;

function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fn(ctrl.signal).finally(() => clearTimeout(t));
}

/**
 * Client push thật (PB SDK). Auth 1 lần/batch rồi dùng lại client.
 * Lỗi mạng/auth throw ra → `pushOutboxOnce` biến thành attempts/last_error.
 */
async function makeDefaultPushDeps(db: AppDb): Promise<PushDeps> {
  const pb = getPbClient(db);
  if (!pb) throw new Error('PB_DISABLED');
  await pbEnsureAuth(db);
  const authUserId =
    typeof (pb.authStore.model as { id?: unknown } | null)?.id === 'string'
      ? ((pb.authStore.model as { id: string }).id)
      : null;
  return {
    authUserId,
    create: async (entity, body) => {
      const rec = (await withTimeout(
        (signal) => pb.collection(PB_COLLECTIONS[entity]).create(body, { signal }),
        PB_PUSH_TIMEOUT_MS,
      )) as { id?: unknown };
      return { id: typeof rec?.id === 'string' ? rec.id : '' };
    },
    update: async (entity, remoteId, body) => {
      await withTimeout(
        (signal) => pb.collection(PB_COLLECTIONS[entity]).update(remoteId, body, { signal }),
        PB_PUSH_TIMEOUT_MS,
      );
    },
    delete: async (entity, remoteId) => {
      await withTimeout(
        (signal) => pb.collection(PB_COLLECTIONS[entity]).delete(remoteId, { signal }),
        PB_PUSH_TIMEOUT_MS,
      );
    },
    // Dedup trước create: 404 = chưa có (null); lỗi khác (mạng/401) → throw để retry.
    find: async (entity, filter) => {
      try {
        const rec = (await withTimeout(
          (signal) => pb.collection(PB_COLLECTIONS[entity]).getFirstListItem(filter, { signal }),
          PB_PUSH_TIMEOUT_MS,
        )) as { id?: unknown; amount?: unknown };
        const id = typeof rec?.id === 'string' ? rec.id : '';
        if (!id) return null;
        return typeof rec.amount === 'number' ? { id, amount: rec.amount } : { id };
      } catch (e) {
        const status = (e as { status?: unknown } | null | undefined)?.status;
        if (status === 404) return null;
        throw e;
      }
    },
  };
}

const defaultDeps: SyncDeps = {
  getStatus: pbGetStatus,
  listCollection: pbListAll,
  pushFactory: makeDefaultPushDeps,
};

// Trạng thái vòng chạy gần nhất (cho IPC `sync:status`).
let lastRunAt: string | null = null;
let lastError: string | null = null;

export function getWorkerInfo(): { lastRunAt: string | null; lastError: string | null } {
  return { lastRunAt, lastError };
}

function markRun(error: string | null): void {
  lastRunAt = new Date().toISOString();
  lastError = error;
}

/**
 * true = được phép push (đã online + đã cấu hình lot). D1 worker pull cũng đi
 * qua cổng này; D2+ worker push gọi trước mọi batch (chặn lọt dữ liệu sang bãi
 * khác khi chưa cấu hình — mitigate rủi ro §3 ma trận D2/D3).
 */
export function canPush(db: AppDb): boolean {
  try {
    requirePbParkingLot(db);
    return true;
  } catch {
    return false;
  }
}

/** Lỗi user-safe gọn cho `sync:status`/`sync:now` (KHÔNG kèm payload/id/secret). */
function sanitizeSyncError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/PB_DISABLED/i.test(msg)) return 'Chưa cấu hình máy chủ online — vào Cấu hình để nhập địa chỉ.';
  if (/401|403|unauthorized|forbidden/i.test(msg)) {
    return 'Máy chủ online từ chối (401/403) — kiểm tra đăng nhập/phân quyền.';
  }
  if (/offline|fetch failed|timeout|abort|network|ENOTFOUND|ECONN/i.test(msg)) {
    return 'Không kết nối được máy chủ online — thử lại sau.';
  }
  return 'Lỗi đồng bộ — thử lại sau.';
}

function maxUpdated(cur: string | null, v: unknown): string | null {
  if (typeof v !== 'string' || !v) return cur;
  if (!cur) return v;
  return v > cur ? v : cur;
}

/** Chạy 1 vòng sync đầy đủ (worker interval + IPC `sync:now` dùng chung). */
export async function runSyncOnce(db: AppDb, deps: SyncDeps = defaultDeps): Promise<SyncRunResult> {
  let st: PbStatus;
  try {
    st = await deps.getStatus(db);
  } catch {
    markRun('Không kết nối được máy chủ online — thử lại sau.');
    return { ran: false, reason: 'offline', message: 'Không kết nối được máy chủ online — thử lại sau.' };
  }
  if (!st.online) {
    markRun('Không kết nối được máy chủ online — thử lại sau.');
    return { ran: false, reason: 'offline', message: 'Đang offline — giữ dữ liệu local, sẽ thử lại.' };
  }
  let lotFilter: string;
  let lot: string;
  try {
    lot = requirePbParkingLot(db);
    lotFilter = pbLotFilter(db);
  } catch {
    const m = 'Chưa cấu hình bãi xe (mã parking_lot) — vào Cấu hình nhập ID bãi để đồng bộ.';
    markRun(m);
    return { ran: false, reason: 'no-lot', message: m };
  }
  const deviceId = getOrCreateDeviceId(db);

  try {
    const pulled = { zones: 0, spots: 0, reservations: 0 };
    for (const entity of SYNC_PULL_ENTITIES_D35) {
      const since = getLastPull(db, entity);
      const timeFilter = since ? `updated >= "${since.replace(/"/g, '\\"')}" && ` : '';
      const collection =
        entity === 'zones'
          ? PB_COLLECTIONS.zones
          : entity === 'spots'
            ? PB_COLLECTIONS.spots
            : PB_COLLECTIONS.reservations;
      const items = await deps.listCollection(db, collection, `${timeFilter}(${lotFilter})`);
      let max: string | null = since;
      for (const raw of items) {
        const remoteId = typeof raw.id === 'string' ? raw.id : '';
        let action: PullAction;
        if (entity === 'zones') {
          const r = upsertPulledZone(db, raw as unknown as PbZoneRecord, deviceId);
          action = r.action;
          if (action === 'inserted' || action === 'updated') pulled.zones += 1;
        } else if (entity === 'spots') {
          const r = upsertPulledSpot(db, raw as unknown as PbSpotRecord, deviceId);
          action = r.action;
          if (action === 'inserted' || action === 'updated' || action === 'updated-derived') {
            pulled.spots += 1;
          }
        } else {
          // D3.5 (BE-046): đặt chỗ từ mobile → local, dùng được ngay ở check-in.
          const r = upsertPulledReservation(db, raw as unknown as PbReservationRecord, deviceId);
          action = r.action;
          if (action === 'inserted' || action === 'updated') pulled.reservations += 1;
        }
        syncLogEvent(db, entity, remoteId || '?', action);
        max = maxUpdated(max, raw.updated);
      }
      if (max && max !== since) setLastPull(db, entity, max);
    }

    // D2: push outbox (reference data) — bỏ qua khi chưa có row pending.
    let pushed: SyncRunResult['pushed'] | undefined;
    if (deps.pushFactory && getPendingCount(db) > 0) {
      try {
        const pushDeps = await deps.pushFactory(db);
        const report = await pushOutboxOnce(db, lot, pushDeps);
        pushed = {
          zones: report.byEntity.zones ?? 0,
          spots: report.byEntity.spots ?? 0,
          vehicles: report.byEntity.vehicles ?? 0,
          passes: report.byEntity.passes ?? 0,
          sessions: report.byEntity.sessions ?? 0,
          payments: report.byEntity.payments ?? 0,
          reservations: report.byEntity.reservations ?? 0,
          refunds: report.byEntity.pass_refunds ?? 0,
          total: report.pushed,
        };
      } catch (e) {
        // Push setup lỗi (auth/mạng) không được phá pull — ghi log, để pending retry.
        syncLogEvent(db, 'worker', 'push', 'push-setup-error');
      }
    }

    markRun(null);
    const totalPushed = pushed?.total ?? 0;
    const pulledTotal = pulled.zones + pulled.spots + pulled.reservations;
    return {
      ran: true,
      reason: 'ok',
      message:
        (pulledTotal > 0
          ? `Đồng bộ xong (${pulled.zones} khu, ${pulled.spots} chỗ, ${pulled.reservations} đặt chỗ).`
          : 'Đã đồng bộ — không có gì mới.') + (totalPushed > 0 ? ` Đã đẩy ${totalPushed} thay đổi.` : ''),
      pulled,
      pushed,
      pending: getPendingCount(db),
    };
  } catch (e) {
    const m = sanitizeSyncError(e);
    markRun(m);
    syncLogEvent(db, 'worker', 'cycle', 'pull-error');
    return { ran: false, reason: 'pull-error', message: m };
  }
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Start worker nền (gọi 1 lần ở main startup). Trả hàm stop. */
export function startSyncWorker(db: AppDb, intervalMs = SYNC_INTERVAL_MS): () => void {
  if (timer) return stopSyncWorker;
  const tick = async (): Promise<void> => {
    if (running) return; // vòng trước chưa xong → bỏ qua (không chồng lấn)
    running = true;
    try {
      await runSyncOnce(db);
    } catch {
      // ignore — runSyncOnce đã tự nuốt lỗi thành reason
    } finally {
      running = false;
    }
  };
  void tick();
  timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();
  return stopSyncWorker;
}

export function stopSyncWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function isSyncWorkerRunning(): boolean {
  return timer !== null;
}

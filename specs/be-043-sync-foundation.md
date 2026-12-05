# BE-043 — Nền sync outbox + worker (Phase BE-D1, nối BE-042)

> Scope: chỉ `src/main/*`, `src/shared/*` + migration mới. KHÔNG đụng renderer/mobile,
> KHÔNG sửa server, KHÔNG restart app, KHÔNG hook write path nghiệp vụ (D2–D4 làm sau),
> KHÔNG đụng auth flow. Đọc `specs/pb-sync-plan.md` §2.2/§2.3/§3 trước khi sang D2.

## 1. Đã làm (đúng Phase BE-D1)

- **Migration 015** (`specs/migration-015-sync-foundation.sql` + runner `needs/runMigration015`
  trong `src/main/db.ts`, backup `.bak-015`, `foreign_key_check`): tạo đúng DDL §2.2 —
  `sync_outbox` (+ `idx_outbox_pending`), `sync_state`, `sync_idmap`. Fresh DB nhận sẵn
  qua `specs/schema.sql` (section v015 mới). Idempotent 2 lớp như mọi migration cũ.
- **device_id** (`src/main/sync-device.ts` + trường `device_id` mới trong `ParkingSettings`/
  `app-config.ts` validate UUID): sinh `crypto.randomUUID()` 1 lần/máy, lưu cùng
  `app-config.json`. Dùng cho echo-skip + (D2+) prefix `[DEV:xxxxxxxx]`.
- **Worker nền** (`src/main/sync-worker.ts`, interval 20s trong khung 15–30s, `unref`,
  chống chồng lấn, start ở `main.ts` + stop ở `before-quit`):
  1. Bỏ qua khi `pbGetStatus().online === false` (reason `offline`).
  2. Bỏ qua khi chưa cấu hình lot — `requirePbParkingLot` throw → reason `no-lot`.
     Cùng cổng `canPush()` sẽ chặn push D2+ (mitigate lọt dữ liệu sang bãi khác).
  3. PULL read-only `zones` → `spots` (qua `pbLotFilter`, `sort=updated`, page 200,
     tối đa 50 pages): cập nhật `last_pull` = max `updated`, upsert local qua idmap,
     LWW §2.3 (chênh < 60s → server thắng; bằng nhau chính xác → device nhỏ thắng;
     log vào `activity`… currently log file riêng — xem dưới), spots còn xe parked
     thì giữ `occupied` (derived, ngoại lệ §2.3).
- **IPC**: `sync:status` (public: online/parking_lot/device_id/last_pull/pending/
  last_run_at/last_error) + `sync:now` (staff: chạy 1 vòng tay, chung `runSyncOnce`).
  Types `SyncStatusOutput`/`SyncNowOutput` trong `src/shared/types.ts` + `ApiMap`.
- **Log file riêng** (`src/main/sync-logger.ts`): `sync-YYYYMMDD.log` cạnh DB, dòng
  `[ISO] entity=<e> id=<id> status=<inserted|updated|…>` — KHÔNG log payload/note/
  tên/SĐT/biển số. Best-effort (không throw).
- **Logic thuần test được** (`src/main/sync-engine.ts`): `resolveLww`, `isEchoRecord`,
  `extractDevTag`, idmap/state/outbox store, `upsertPulledZone/Spot` (+ adopt khi đụng
  UNIQUE, retry map treo), mapping parity `pb-client.ts` §1.1.

## 2. Cố ý CHƯA làm (để D2–D4)

- Không INSERT outbox ở write path nghiệp vụ; worker D1 không push (pending chỉ báo số).
- Không tạo `pricing_rules`/tách `both`/merge note `[LOCAL:/CANCEL:/LỆCH:/ĐƯA:]` (§2.5).
- Không UI xung đột (D4), không đụng `payments` append-only (D3).
- Pull error 401/403 → message gọn, không retry storm; `last_error` ở `sync:status`.

## 3. Verification

- `npx tsc --noEmit` → PASS (sạch).
- `npx vitest run` full suite → **120/120 PASS** (11 files), trong đó
  `src/main/sync-engine.spec.ts` 22 tests mới: DDL idempotent + CHECK chặn enum lạ,
  device sinh 1 lần, LWW 5 nhánh (mới-thắng/chênh<60s-server-thắng/bằng-device-nhỏ/
  giờ-hỏng/echo), idmap/last_pull/pending, upsert insert/LWW-skip/echo/invalid/
  no-parent/derived-occupied, push-gate (`requirePbParkingLot` throw + `canPush=false`
  khi chưa có lot), worker skip offline/no-lot, e2e pull stub → `last_pull` + log file
  (assert log chứa entity+id+status, KHÔNG chứa tên khu).
- Lưu ý môi trường: native `better-sqlite3` của repo build cho Node khác, không load
  được dưới system Node 24 → spec dùng `node:sqlite` built-in (cast `AppDb`, API
  prepare/get/run/all/exec tương thích; repo vốn tránh import better-sqlite3 trong spec).
  Test hermetic: mọi DB test trỏ app-config vào tmpdir (không pollution `D:/DA/app-config.json`).
- Kết quả: **`verified`** (typecheck + full suite xanh, logic D1 phủ bởi test).

## 4. Rollback / rủi ro còn lại

- Rollback: stop worker (tự stop khi quit), xóa 3 bảng mới — nghiệp vụ không đụng.
- Rủi ro: đồng hồ lệch → LWW sai (đã mitigate ngưỡng 60s + server thắng + log đối soát);
  lot staging nên test pull thật trước D2 (worker hiện tại chỉ đọc).

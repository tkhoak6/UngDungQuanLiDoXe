# BE-044 — Push reference data (Phase BE-D2, nối BE-043/D1)

> Scope: chỉ `src/main/*`, `src/shared/*`; KHÔNG đụng renderer/mobile, KHÔNG sửa server,
> KHÔNG restart app, KHÔNG đổi UI/luật nghiệp vụ. Out-of-scope: push sessions/payments/
> reservations/refunds/shifts/attendance (để D3/D4). Nguồn: `specs/pb-sync-plan.md`
> §2.2/§2.4/§2.5. Không cần migration (không thêm cột).

## 1. Đã làm (đúng Phase BE-D2)

- **`src/main/sync-outbox.ts`** (mới): payload builders map đúng shape server + hàm `enqueue*`
  gọi TRONG CÙNG transaction của write local.
  - `buildZonePayload` / `buildSpotPayload` / `buildVehiclePayload` / `buildPassPayload`,
    helper `zoneVehicleTypeToPb`, `monthsBetween`, `passTypeToPb`, `buildPassNote`.
  - `enqueueZoneUpsert/Delete`, `enqueueSpotUpsert/Delete`, `enqueueVehicleUpsert`,
    `enqueuePassUpsert`, `enqueueVehicleIfNeeded` (chỉ enqueue khi xe chưa có idmap & chưa có
    row pending → tránh spam khi bán/gia hạn vé cho xe đã đồng bộ).
  - Store helpers: `getPendingOutbox` (chưa sync, `id` ASC), `markOutboxSynced`,
    `markOutboxError` (`permanent` → prefix `[PERMANENT]`), `isPermanentOutboxError`,
    `findRemoteId`, `removeIdmap`.
- **`src/main/sync-push.ts`** (mới): worker push 1 batch.
  - Sắp theo §2.4: upsert `zones → spots → customers → vehicles → passes` (mỗi entity `id` ASC);
    delete xử lý ngược dependency (spots trước zones).
  - Idempotency: tra `sync_idmap` trước → có remote_id thì PATCH (`update`), chưa thì POST
    (`create`) rồi `saveIdmap`. 201/204 → `markOutboxSynced` (đánh `synced_at`).
  - Lỗi → `attempts++` + `last_error` (giữ row retry). **403** → `markOutboxError(permanent)`,
    batch sau lọc bỏ (không retry storm). Row lỗi **>5 lần/phiên** → bỏ qua bằng `Map`
    module-level (reset khi restart), DB `attempts` vẫn tăng để đối soát.
  - `customers` không có bảng local → tạo/link inline (`ensureCustomer`); pass tự
    `ensureVehicleRemote` nếu xe chưa từng push (xe tạo trước D2 / không hook).
  - Row thiếu dependency (spot chưa có zone remote) → `deferred`, giữ pending retry batch sau.
- **`src/main/sync-worker.ts`**: thêm `pushFactory?` vào `SyncDeps`; `makeDefaultPushDeps`
  (PB SDK, timeout 8s/request). `runSyncOnce` chạy pull rồi push (chỉ khi `getPendingCount > 0`
  và có `pushFactory`); `SyncRunResult.pushed`. Push setup lỗi không phá pull.
- **`src/main/ipc-handlers.ts`**: hook enqueue trong transaction của các write path:
  - `zones:create/update/delete` (delete: enqueue spot deletes trước zone delete).
  - `spots:set-status`.
  - `vehicles:transfer-owner`.
  - `sellPass` (dùng chung `passes:create`/`passes:renew`): vehicle-if-needed + pass.
  - `passes:cancel` (customer pending / staff pending / staff active+refund).
  - `passes:confirm` (approve + reject).
  - `customer:pass-request`.
  - `passes:import-remote`.
- **`src/shared/types.ts`**: `SyncNowOutput.pushed` (mirror `SyncRunResult.pushed`).
- **Test**: `src/main/sync-outbox.spec.ts` (15) + `src/main/sync-push.spec.ts` (10).

## 2. Quyết định thiết kế (ghi rõ)

- **`both` zones** → push 1 row `vehicle_type='motorbike'` + `floor_label='<code>|BOTH'`
  (idmap D1 1:1; tách 2 rows cần idmap 1-n — phase sau).
- **customers inline**: khoá idmap synthetic `vehicle.id` (dương, customer của xe) /
  `-pass.id` (âm, customer của vé).
- **pass_refunds KHÔNG push** (D3); hủy/hoàn vé vẫn enqueue `passes` upsert (status/cancel_reason).
- **Check-in tạo xe mới KHÔNG hook** (defer D3 cùng sessions).
- **403 permanent** = prefix `[PERMANENT]` trong `last_error` (không đổi schema).

## 3. Verification

- `npx tsc --noEmit` → **PASS**.
- `npx vitest run` full suite → **145/145 PASS** (13 files). Mới: `sync-outbox` 15 +
  `sync-push` 10, phủ: đúng 1 row mỗi write; payload map (zone both, pass pending/unpaid,
  suspended/paid, note `[LOCAL]`/`[CANCEL]`/`[DEV]`, enum vehicle_type); push fail không mất
  row (lần sau thành công); retry idempotent không tạo trùng (update thay create); 403 →
  permanent, batch sau lọc bỏ; thứ tự zones→spots + defer spot khi zone chưa push; customer
  inline vehicle/pass; delete theo idmap + noop; cap lỗi/phiên.
- **Status: `verified`** (typecheck + full suite xanh). Lưu ý: chưa chạy runtime với server PB
  thật (cần lot staging + 2 máy) — QA tay: tạo zone → thấy row outbox → `sync:now` → record
  server; sửa zone → PATCH không tạo trùng; ngắt mạng → row pending giữ nguyên, bật mạng retry.

## 4. Write path đã hook / chưa hook

Đã hook: zone create/update/delete, spot set-status (+spot delete khi xóa zone),
vehicle transfer-owner, pass create/renew/cancel/confirm/customer-request/import-remote,
customer request (vehicle-if-needed + pass).

Chưa hook (ngoài scope D2): check-in tạo xe mới (D3), sessions/payments/reservations/refunds/
shifts/attendance (D3/D4), pricing_rules (phase giá).

## 5. Rollback / rủi ro

- Rollback: đặt `pushFactory` undefined (chỉ pull) hoặc revert 2 file mới; outbox rows tự
  nhiên không được đẩy, không mất dữ liệu local.
- Rủi ro: sai `parking_lot` → lọt bãi khác (mitigate: `runSyncOnce` chặn push khi chưa cấu
  hình lot); `both` chỉ 1 row server (đối soát qua `|BOTH`); customer trùng khi 2 khoá synthetic
  khác nhau cho cùng người (chấp nhận ở D2, gộp ở phase customer nếu cần).

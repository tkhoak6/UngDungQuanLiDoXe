# RV-002 — Review luồng Admin (nối FE-030/BE-025)

> Phạm vi: đọc code tĩnh, KHÔNG sửa code, KHÔNG chạy app.
> File đã đọc TRỰC TIẾP: `src/main/ipc-handlers.ts` (toàn bộ 23xx dòng),
> `src/main/auth.ts`, `src/renderer/store/auth.tsx`, `src/renderer/pages/ManagementPage.tsx`,
> `ManagementReports.tsx`, `ManagementReportDetail.tsx`, `ManagementConfig.tsx`,
> `ManagementConfigPrices.tsx`, `ManagementConfigServer.tsx`, `ManagementSafety.tsx`,
> `UsersPage.tsx`, `src/main/db.ts` (seed/migration-009), `./specs/management-area.md`,
> `api-contract.md` (§3/§11/§15). Out-of-scope tôn trọng: không đụng UI DS-015, không đụng mobile.
>
> Trạng thái: **partially_verified** — mọi issue đều trace được trong code và có bước tái hiện
> bằng tay, nhưng chưa chạy app để xác nhận hành vi runtime.

## Tóm tắt severity

| Severity | Số lượng |
|---|---|
| Critical | 1 |
| High | 7 |
| Medium | 5 |
| Low | 2 |
| **Tổng** | **15** |

---

## Critical

### C1. Credential mặc định seed (`admin/Admin@123`, `staff01/Staff@123`) + không bắt đổi lúc đăng nhập lần đầu
- **File + dòng:** `src/main/db.ts:386-392` (`seedBcryptPlaceholders`, `defaults = { admin: 'Admin@123', staff01: 'Staff@123' }`).
- **Vấn đề:** mật khẩu mặc định nằm cứng trong source (ai đọc repo/installer đều biết), và grep toàn `src/` không có bất kỳ luồng "bắt đổi mật khẩu lần đầu" nào (`Admin@123` chỉ xuất hiện ở đúng dòng seed). Admin thật vào quán dùng tiếp pass mặc định = chiếm quyền toàn hệ thống từ xa mặt xã hội (social engineering) dễ dàng.
- **Tái hiện bằng tay:** cài mới → mở app → đăng nhập `admin` / `Admin@123` → vào thẳng, không bị hỏi đổi pass.
- **Gợi ý sửa (1 câu):** thêm cờ `must_change_password` (hoặc ép dialog đổi pass khi phát hiện hash trùng seed) trước khi cho vào app.

---

## High

### H1. Admin KHÔNG thể tự đổi mật khẩu của chính mình qua màn Nhân viên
- **File + dòng:** backend `src/main/ipc-handlers.ts:1240-1253` (tự sửa + `hasPassword` → bắt buộc `current_password`);
  frontend `src/renderer/pages/UsersPage.tsx:876-912` (dialog Sửa chỉ có Mật khẩu mới + Xác nhận, **không có ô Mật khẩu hiện tại**).
- **Vấn đề:** admin mở Nhân viên → Sửa chính mình → nhập mật khẩu mới → Lưu → backend luôn ném `ValidationError(current_password)` vì field đó không bao giờ được gửi; frontend cũng không map `fields.current_password` (chỉ map `phone`, `permissions` — dòng 371/383) nên user chỉ thấy toast chung, không có đường nào nhập cho đúng.
- **Tái hiện bằng tay:** đăng nhập admin → Nhân viên → Sửa tài khoản của chính mình → nhập Mật khẩu mới + Xác nhận khớp → Lưu → toast "Vui lòng nhập mật khẩu hiện tại." → bế tắc (không có ô để nhập).
- **Gợi ý sửa (1 câu):** thêm ô "Mật khẩu hiện tại" trong dialog khi `editing.id === userId` và gửi kèm `current_password`.

### H2. `users:list` cho phép mọi staff đọc toàn bộ danh sách tài khoản (guard sai)
- **File + dòng:** `src/main/ipc-handlers.ts:1151` (`register(db, 'users:list', 'staff', …)`); ma trận quyền `api-contract.md §11` chốt "Quản lý users = admin-only".
- **Vấn đề:** frontend (`UsersPage.tsx:110`) chỉ gọi khi `role === 'admin'`, nhưng guard IPC là `'staff'` nên staff mở devtools gọi `users:list` là đọc được username/họ tên/SĐT/địa chỉ/ngày vào làm của toàn bộ user (chỉ `notes` bị strip — dòng 1159-1161). Ma trận quyền bị vượt qua ở tầng IPC.
- **Tái hiện bằng tay:** đăng nhập staff → devtools → `callApi(a => a.listUsers())` → nhận full danh sách user.
- **Gợi ý sửa (1 câu):** đổi guard `users:list` sang `'admin'`.

### H3. `users:toggle-active` backend không chặn tự khóa mình / khóa admin cuối cùng
- **File + dòng:** `src/main/ipc-handlers.ts:1319-1329` (update thẳng, không check `isSelf`, không đếm admin còn lại);
  frontend có guard (`UsersPage.tsx:419`, `486-491`, `614`) nhưng chỉ ở UI.
- **Vấn đề:** gọi IPC trực tiếp (devtools) với `id` của chính mình hoặc admin active duy nhất → khóa xong không còn ai mở được → lockout toàn hệ thống, chỉ cứu bằng sửa DB tay.
- **Tái hiện bằng tay (cần devtools):** đăng nhập admin → gọi `toggleUserActive(myOwnId, 0)` → đăng xuất → không đăng nhập lại được, và không còn admin nào để mở khóa.
- **Gợi ý sửa (1 câu):** backend từ chối khi `input.id === me.id` hoặc khi target là admin active duy nhất còn lại.

### H4. Khôi phục: file user chọn ở renderer bị backend bỏ qua (2 picker, 1 sự thật)
- **File + dòng:** `src/renderer/pages/ManagementSafety.tsx:113-121` (picker renderer) + `:146-150` (`handleRestore` gọi `a.restoreFromFile()` **không tham số**);
  `src/main/ipc-handlers.ts:2299-2312` (không có `source_path` → mở `showOpenDialog` riêng ở main).
- **Vấn đề:** admin chọn file A (UI hiện tên/size của A, dialog xác nhận cũng ghi "Nguồn: A"), nhưng backend mở dialog khác để chọn file B — xác nhận "Khôi phục" thực chất khôi phục B (hoặc user hủy ở dialog main sau khi đã tick checkbox + gõ tên bãi). Nguy cơ ghi đè nhầm file + trải nghiệm rối ở đúng thao tác nguy hiểm nhất.
- **Tái hiện bằng tay:** Quản lý → An toàn → chọn file `.db` A → tick + gõ tên bãi → Khôi phục → dialog xác nhận hiện tên A → Xác nhận → **xuất hiện thêm 1 hộp thoại chọn file của hệ thống** (chọn B hoặc Hủy) → khôi phục B, không phải A.
- **Gợi ý sửa (1 câu):** truyền đường dẫn file renderer đã chọn vào `restoreFromFile({ source_path })`, chỉ mở dialog main khi chưa có file.

### H5. Tab Cấu hình: 1 card lỗi kéo sập cả tab (trái spec per-card)
- **File + dòng:** `src/renderer/pages/ManagementConfig.tsx:70-79` (`if (!zRes.ok) { setError…; return; }` chặn trước khi render);
  spec `./specs/management-area.md §M2.4` yêu cầu "banner + retry **per-card** (giá fail không chặn thông tin bãi)".
- **Vấn đề:** chỉ cần `zones:list` lỗi (DB bận, view lỗi) là admin mất luôn cả Quy tắc phí + Thông tin bãi + Máy chủ dù 3 card sau độc lập.
- **Tái hiện bằng tay:** (giả lập `zones:list` fail) → mở Quản lý → Cấu hình → chỉ thấy RetryPanel toàn trang, không sửa được tên bãi/SĐT/quy tắc phí.
- **Gợi ý sửa (1 câu):** render từng card với error state riêng, chỉ card giá báo lỗi khi `zRes` fail.

### H6. "Lần sao lưu cuối" chỉ nằm ở localStorage — auto-backup 03:00 vô hình với admin
- **File + dòng:** `src/renderer/pages/ManagementSafety.tsx:19-33` (`readLastBackup`/`writeLastBackup` qua `LAST_BACKUP_KEY` localStorage);
  `handleBackup` (`:107-110`) là nơi duy nhất ghi; auto-job main-process không thể chạm localStorage renderer.
- **Vấn đề:** job 03:00 chạy ở main xong UI vẫn hiện "Chưa sao lưu lần nào" + banner Warning, admin không có cách nào kiểm chứng auto-backup có chạy; xóa cache/cài lại máy là mất lịch sử.
- **Tái hiện bằng tay:** bấm "Sao lưu ngay" → thấy dòng trạng thái → xóa site data / đổi máy → mở lại tab An toàn → banner "Chưa có bản sao lưu nào" dù file backup vẫn nằm trên đĩa.
- **Gợi ý sửa (1 câu):** main ghi `last_backup` vào `app-config.json` (hoặc file cạnh DB) sau mỗi lần backup (tay + auto), renderer đọc từ đó.

### H7. Bộ lọc Loại vé / Phương thức / Tìm kiếm không tác động KPI + biểu đồ (nhìn như lọc chung)
- **File + dòng:** `src/renderer/pages/ManagementReports.tsx:127-135` (chỉ tab Chi tiết dùng `kind`/`method`/`search`);
  `:113` (`composeAggregate(rA.data.daily, rA.data.sessions, passes, from, to, zoneChecks)` — không truyền kind/method/search).
- **Vấn đề:** filter đặt trong toolbar chung nhưng đổi Loại vé/Phương thức/Search xong KPI + chart đứng yên (views `v_revenue_daily` không có chiều đó) — admin tưởng đã lọc khi đối soát, dễ chốt số sai.
- **Tái hiện bằng tay:** Báo cáo nâng cao → chọn Phương thức "Thẻ" → KPI Tổng doanh thu và biểu đồ không đổi (chỉ tab Chi tiết đổi).
- **Gợi ý sửa (1 câu):** ghi rõ phạm vi filter trong UI ("áp dụng tab Chi tiết + Xuất") hoặc lọc client-side cho aggregate.

---

## Medium

### M1. Thiếu bảng tổng hợp + toggle "Xem dạng bảng" ở chế độ Tổng hợp
- **File + dòng:** `src/renderer/pages/ManagementReports.tsx:308-364` (chế độ `agg` chỉ render KPI + bar-chart);
  spec `./specs/management-area.md §M1.1` yêu cầu toggle "Xem dạng bảng" cho aggregate.
- **Vấn đề:** admin không xem được breakdown theo ngày/tuần ở chế độ Tổng hợp, phải sang tab Chi tiết (chi tiết từng GD, không phải tổng hợp) — thiếu 1 view spec đã chốt.
- **Tái hiện bằng tay:** Báo cáo nâng cao → chế độ Tổng hợp → không có bảng số liệu theo kỳ, chỉ có biểu đồ cột.
- **Gợi ý sửa (1 câu):** render bảng aggregate từ `aggA`/`aggB` (đã có sẵn trong state) kèm toggle bảng/biểu đồ.

### M2. Nút granularity Tuần/Tháng/Năm không thay đổi gì ở aggregate
- **File + dòng:** `src/renderer/pages/ManagementReports.tsx:208-212` (seg granularity) + `:113` (aggregate không dùng `granularity`).
- **Vấn đề:** bấm Tuần/Tháng/Năm → chart vẫn vẽ theo ngày (`mergedDays` từ `aggA` day-level), nút bấm thành placebo ở chế độ Tổng hợp.
- **Tái hiện bằng tay:** chọn Kỳ A 90 ngày → bấm granularity "Tuần" → biểu đồ không gom tuần, số cột không đổi.
- **Gợi ý sửa (1 câu):** gom bucket client-side theo `granularity` trước khi vẽ chart (hoặc disable seg khi ở tab không hỗ trợ).

### M3. Không chặn range > 5 năm ở granularity Năm (spec yêu cầu chặn)
- **File + dòng:** `src/renderer/pages/ManagementReports.tsx:245-249` (chỉ Warning khi 3–5 năm, không chặn > 5 năm);
  spec `./specs/management-area.md §M1.3` yêu cầu "vượt → chặn + message".
- **Vấn đề:** query views không giới hạn trên máy quầy yếu có thể treo UI; quan trọng hơn là spec-compliance.
- **Tái hiện bằng tay:** Kỳ A Tùy chọn from 2015 → to 2026 + granularity Năm → không bị chặn, app vẫn query.
- **Gợi ý sửa (1 câu):** thêm `invalidRange` khi granularity Năm và span > 5 năm + message chặn như spec.

### M4. Inline-edit giá: blur chuột ra ngoài là mất input đang gõ (im lặng)
- **File + dòng:** `src/renderer/pages/ManagementConfigPrices.tsx:92` (`onBlur={() => setPriceCell(null)}` — hủy, không lưu, không hỏi).
- **Vấn đề:** admin gõ giá mới rồi lỡ click ra ngoài → công sức mất, không toast/confirm; kết hợp `markDirty`/dirty-guard ở `ManagementConfig` không cover price (lưu ngay) nên càng khó đoán.
- **Tái hiện bằng tay:** Cấu hình → bấm vào giá giờ → gõ số mới → click ra ngoài bảng → giá quay về cũ, không thông báo gì.
- **Gợi ý sửa (1 câu):** blur thì commit (hoặc giữ editor + hiện hint "Enter lưu · Esc hủy") thay vì hủy im lặng.

### M5. Dialog xác nhận khôi phục thiếu tóm tắt dữ liệu hiện tại (spec yêu cầu)
- **File + dòng:** `src/renderer/pages/ManagementSafety.tsx:396-406` (dialog chỉ có tên file + tên pre-restore);
  spec `./specs/management-area.md §M3.1` yêu cầu bước 1 tóm tắt "dữ liệu hiện tại sẽ mất: N sessions + M passes".
- **Vấn đề:** admin bấm "Xác nhận khôi phục" mà không thấy mình sắp mất bao nhiêu vé/pass — đúng chỗ cần tỉnh táo nhất thì thiếu thông tin.
- **Tái hiện bằng tay:** (khi không còn xe đỗ) tick + gõ tên bãi → Khôi phục → dialog chỉ hỏi chung chung, không có con số N sessions/M passes.
- **Gợi ý sửa (1 câu):** gọi `reports:transactions` summary (hoặc count sessions/passes) và hiện trong dialog trước nút xác nhận cuối.

---

## Low

### L1. Nhãn "SĐT *" ghi bắt buộc nhưng bỏ trống vẫn lưu được
- **File + dòng:** `src/renderer/pages/ManagementConfig.tsx:266` (label `SĐT *`) vs `:124-126` (`phone.trim() === ''` vẫn `infoValid`).
- **Vấn đề:** nhãn sai (hoặc validation thiếu) so với spec `§M2.3` "SĐT trống → inline Danger + disable Lưu"; admin bối rối không biết SĐT có bắt buộc không.
- **Tái hiện bằng tay:** Cấu hình → xóa trắng SĐT → nút "Lưu thông tin" vẫn bấm được.
- **Gợi ý sửa (1 câu):** thống nhất 1 phía: hoặc `infoValid` yêu cầu SĐT non-empty, hoặc bỏ dấu `*`.

### L2. Search chi tiết không escape ký tự `%`/`_`
- **File + dòng:** `src/main/ipc-handlers.ts:2207-2213` (`const like = \`%${search}%\`` đưa thẳng vào `LIKE`).
- **Vấn đề:** gõ `%` ra toàn bộ bảng (read-only nên chỉ gây nhầm, không mất mát).
- **Tái hiện bằng tay:** Báo cáo nâng cao → tab Chi tiết → tìm `%` → trả về tất cả giao dịch.
- **Gợi ý sửa (1 câu):** escape `\%`/`\_` (thêm `ESCAPE '\\'`) trước khi LIKE.

---

## Ghi nhận tốt (không tính issue)

- Guards phân quyền chi tiết (`requireRole` + `requirePerm` đọc fresh từ DB, `S4`) bao phủ đúng các IPC nhạy cảm: check-in/out, passes, reports, shifts, attendance, transactions, config, backup/restore.
- Check-out là 1 transaction duy nhất + whitelist `payment_method` trước khi chạm DB + `discount_reason` tách khỏi `payments.note` (giữ `kind=adjust` sạch).
- Restore chặn xe đang đỗ + auto pre-restore + validate header/integrity/schema + khóa UI overlay + yêu cầu restart — đúng spec M3.
- UsersPage có guard last-admin + chống tự khóa ở UI (chỉ thiếu ở backend — xem H3).
- Export Excel đã cap 10.000 dòng + PDF tóm tắt như spec.

## Đề xuất thứ tự sửa cho @leader

1. C1 (credential seed) — làm trước mọi thứ.
2. H4 (restore nhầm file) + M5 (thiếu tóm tắt restore) — cùng flow nguy hiểm nhất.
3. H1 (tự đổi pass) + H3 (toggle-active backend) + H2 (`users:list` guard) — cụm users.
4. H6 (last-backup) + H5 (config per-card) — độ tin cậy vận hành hằng ngày.
5. H7, M1–M4, L1–L2 — báo cáo/UX, làm theo đợt.

---

## §QA — Nghiệm thu DS-017: BE-026 + FE-032 (Phase 3, nối RV-002)

> Phương pháp: QA tĩnh trên code (KHÔNG chạy app, KHÔNG sửa code).
> Đã đọc TRỰC TIẾP: `src/renderer/pages/MustChangeDialog.tsx` (126 dòng),
> `UsersPage.tsx` (~1018 dòng), `ManagementConfig.tsx` (366 dòng),
> `ManagementConfigPrices.tsx` (129 dòng), `ManagementConfigServer.tsx` (228 dòng),
> `ManagementReports.tsx` (457 dòng), `ManagementSafety.tsx` (444 dòng),
> `store/auth.tsx` (193 dòng), `components/ui.tsx` (`Dialog` 100–159),
> `lib/api.ts` (login/currentUser/meFull), `lib/management.ts`
> (`composeAggregate`/`bucketAggregate`), `App.tsx` (Root gate);
> grep `src/main/ipc-handlers.ts` (C1 gate/H2/H3/L2/H6) + `specs/schema.sql`
> (cột v010). Soi kỹ theo yêu cầu: dialog bắt đổi pass, per-card error,
> M5 best-effort, note H7, blur-commit M4.
> Trạng thái: **partially_verified** (trace tĩnh đầy đủ, chưa chạy runtime).

### Kết quả từng issue RV-002

| # | Verdict | Căn cứ code |
|---|---|---|
| C1 | **PASS ✅** | Backend gate `mustChangeFresh` + whitelist login/resume/me/update (`ipc-handlers.ts:343-378`, self-pass-only `1241`, clear/set cờ `1348-1350`, create→1 `1212`); cột `schema.sql:91`. Frontend: `App.tsx:134` chặn toàn app; `MustChangeDialog onClose=no-op` + `Dialog` Esc→`closeRef` (no-op) + overlay-click→`onClose` (no-op) (`ui.tsx:116-119,152`) → **Esc/click-ngoài/task-switch trong app đều không thoát**; chỉ có Đăng xuất. Validate ≥6/khớp/khác-cũ + lỗi field backend inline. |
| H1 | **PASS ✅** | Ô "Mật khẩu hiện tại *" chỉ khi `editing.id === userId` (`UsersPage.tsx:899-917`); `editPatch` gửi `current_password` chỉ khi tự-sửa + có pass mới (`:331`); `canEditSave` bắt nhập (`:347,359`); lỗi backend `fields.current_password` → inline (`:398`), clear khi gõ lại/mở dialog/lưu (`:911`,`:297`,`:409`). Hết bế tắc. |
| H2 | **PASS ✅** | Backend guard `'admin'` (`ipc-handlers.ts:1191`); frontend chỉ gọi khi `role === 'admin'` (`UsersPage.tsx:116`). Hai lớp khớp. |
| H3 | **PASS ✅** | Backend chặn self (`ipc-handlers.ts:1378`) + last-admin (`1390-1393`, đếm trừ target — bắt cả session stale). Frontend: nút toggle `disabled={isSelf}` (`:632`) + dialog guard `confirmIsSelf/confirmLastAdmin` (`:437,976-981,990`). |
| H4 | **PASS ✅** | `filePath` từ `File.path` (Electron) → `restoreFromFile({source_path})` (`ManagementSafety.tsx:143-144,174-177`); chỉ khi rỗng (browser-dev) mới gọi không tham số (main mở dialog). Dialog xác nhận hiện đúng `fileName` của file A (`:428`). |
| H5 | **PASS ✅** | Xóa early-return; `zoneErr/cfgErr/shiftsErr` độc lập (`ManagementConfig.tsx:80-82`); card Giá lỗi → banner+retry trong card (`:197-206`), Ca lỗi → inline+retry (`:211-217`), fee/thông tin lỗi → warning + vẫn sửa trên cache (`:231-238`). `EmptyState` chỉ khi `zoneErr === ''` (`:357`). (Retry gọi full `load()` — chấp nhận được.) |
| H6 | **PASS ✅** | `load()` đọc `getAppConfig` best-effort + defensive cast `last_backup_at` (`ManagementSafety.tsx:87-95`); fail → fallback localStorage; note auto-03:00 dưới card (`:249-252`). Backend `recordLastBackup` sau backup tay (`ipc-handlers.ts:2371-2375`) — xem NEW-L1. |
| H7 | **PASS ✅** | Note phạm vi ngay dưới toolbar (`ManagementReports.tsx:322-325`), chữ rõ "chỉ áp dụng cho tab Chi tiết + Xuất Excel/PDF — KPI và biểu đồ Tổng hợp giữ nguyên". Đúng phương án 1 đã chọn. Xem note a11y ở NEW-L5. |
| M1 | **PASS ✅** | `aggView` + seg "Biểu đồ / Xem dạng bảng" (`:363-366`); bảng dùng `bucketA/bucketB` + nhãn `fmtBucket` theo granularity (`:401-434`). |
| M2 | **PASS ✅** | `bucketAggregate` cộng entries/exits/casual/monthly + `total = casual+monthly` (khớp quy tắc `composeAggregate`) (`management.ts:104-118`); chart + bảng dùng buckets; tiêu đề động `GRAN_LABEL` (`ManagementReports.tsx:361`). Seg hết placebo. |
| M3 | **PASS ✅** | `yearTooWide = granularity==='year' && span > 5*365` → `blockedRange` → chặn query (`load` early-return `:114`), Alert danger (`:255`), disable Xuất (`canExport` false `:186`). Giữ warning 3–5 năm (`:266`). Xem NEW-L4 (stale chart). |
| M4 | **PASS ✅** | `onBlur → commitPrice()` (`ManagementConfigPrices.tsx:94`); nhập sai → toast + giữ editor (`:35-38`); hint đã cập nhật (`:66`). Blur sau Enter/Esc vô hại (cell null / confirm mở). Xem NEW-L3 (fail backend mất draft). |
| M5 | **PASS ✅** | Dialog hiện "**N xe đang đỗ + M vé tháng**" (`ManagementSafety.tsx:427-431`); `passesTotal` từ `listPasses` best-effort (`:85,106`). Xem NEW-L2 (fail → hiện 0). |
| L1 | **PASS ✅** | `infoValid` yêu cầu `isValidVNPhone(phone)` (`ManagementConfig.tsx:129-131`); submit trống → `errs.phone` (`:138`); live inline "SĐT là bắt buộc." (`:310-313`); nút Lưu disable. Khớp label `SĐT *` + spec M2.3. |
| L2 | **PASS ✅** | `escapeLike` + `ESCAPE '\\'` cho search transactions (`ipc-handlers.ts:2285-2289`). |

### Issue mới (không chặn, đề nghị backlog)

- **NEW-M1 (medium) — boot/resume bỏ qua cờ must-change, không dựng dialog.**
  `store/auth.tsx` boot luôn `mustChange: false` (`:149` me, `:159` resume);
  `api.ts currentUser()` (`:568-573`) và `resume()` (`:353-365`) không đọc
  `must_change` (chỉ `login()` đọc — `:339-346`). Kịch bản: remember-token +
  tài khoản bị admin reset pass (cờ=1) → mở app → resume OK → vào thẳng app,
  backend chặn mọi IPC bằng "Vui lòng đổi mật khẩu…" nhưng UI không hiện
  `MustChangeDialog` mà hiện lỗi rời rạc khắp màn (UX dead-end, không phải lỗ
  hổng bảo mật — backend vẫn gate). Sửa: `currentUser/resume` đọc defensive
  `must_change` như `login()`, boot dựng `mustChange` từ đó.
- **NEW-L1 (low) — `last_backup_at` ISO hiện thô sau reload.**
  Sau backup tay: `note = path + formatted` (`ManagementSafety.tsx:127-129`);
  sau reload: ISO raw từ server (`:239` render trực tiếp). Hai format khác nhau
  cùng một dòng. Sửa: `formatDateTime()` khi ISO parse được, fallback raw.
- **NEW-L2 (low) — M5 fail best-effort → dialog khẳng định "0 vé tháng".**
  `passesTotal` khởi tạo `0`, chỉ set khi `pRes.ok` (`:53,106`) → fail mạng/DB
  hiện "…+ 0 vé tháng" như sự thật. Sửa: `passesTotal: number | null` (null →
  hiện "không xác định" hoặc ẩn cụm M).
- **NEW-L3 (low) — `savePrice` xóa editor trước khi biết kết quả.**
  `setPriceConfirm(null); setPriceCell(null)` chạy trước check `res.ok`
  (`ManagementConfigPrices.tsx:51-56`) → backend fail = mất draft vừa gõ
  (kết hợp blur-commit M4 càng dễ mất). Sửa: chỉ clear khi `res.ok`.
- **NEW-L4 (low) — M3 chặn nhưng chart cũ vẫn hiện dưới banner.**
  `load` early-return khi `blockedRange` (`ManagementReports.tsx:114`) giữ
  `status='ready'` + dữ liệu kỳ cũ → user có thể đọc nhầm số kỳ cũ là số bị
  chặn. Sửa: khi `blockedRange`, clear `aggA/aggB` hoặc phủ overlay lên chart.
- **NEW-L5 (info) — lỗi `new_password` backend chỉ ra toast chung.**
  `handleEditSave` chỉ inline `phone/current_password/permissions`
  (`UsersPage.tsx:386-400`); vd "Mật khẩu mới phải khác mật khẩu hiện tại."
  (backend BE-008) rơi vào toast. Nên map `fields.new_password` inline dưới ô
  Mật khẩu mới như `current_password`.
- **NEW-L6 (info/a11y) — note H7 12px + `var(--color-text-60)`.**
  (`ManagementReports.tsx:322-325`) Cỡ 12px xám 60% khó đạt 4.5:1 trên nền
  card. Nên 13px hoặc màu text-80. Không chặn (nội dung đúng, vị trí tốt).

### Verdict

**PASS ✅ — toàn bộ 15/15 issue RV-002 đã được sửa đúng spec, đối chiếu được
tới file + dòng cụ thể.** Backend (BE-026) và frontend (FE-032) khớp contract:
C1 gate 2 lớp, H2/H3/L2 ở backend, H1/H4–H7/M1–M5/L1 ở renderer, không phát
hiện rò rỉ state cũ hay đường vòng nào qua mặt được gate C1 phía UI (Esc,
click-ngoài, focus-trap đều no-op đúng thiết kế).
Follow-up không chặn: NEW-M1 (medium, 1 file `store/auth.tsx` + `lib/api.ts`)
+ 4 low + 2 info cho đợt polish tiếp theo.

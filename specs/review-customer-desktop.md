# RV-004 — Review luồng Khách hàng desktop (nối RV-003)

Scope: đọc tĩnh, không sửa code, không chạy app.
Files đọc: `src/main/ipc-handlers.ts` (customer:register/login, reserve/cancel, passes, vehicles, profile, notify E1/E2, qr-payload, guest map),
`src/renderer/pages/GuestPage.tsx`, `MyReservationsPage.tsx`, `MyVehiclesPage.tsx`,
`PassesPage.tsx` (đối soát staff), `MyPassesPage.tsx`, `MyHistoryPage.tsx`, `ProfilePage.tsx`,
`BuyPassDialog.tsx`, `LoginPage.tsx`, `src/main/auth.ts`, `notifications.ts`, `session-store.ts`,
`qr-ticket.ts`, `store/auth.tsx`, `lib/format.ts`, `lib/api.ts`, `./specs/customer-area.md`, `api-contract.md`.

Out-of-scope: mobile, sửa UI audit cũ. Không đụng code.

## Kết luận nhanh

- Chức năng đúng hướng (mine-only, quota 2, pending→active, E1/E2 scheduler), nhưng còn **lỗ hổng phiên/khóa tài khoản,
  lệch giờ UTC↔local, sweep hết hạn thiếu, và khoảng trống hiển thị vé pending/QR**.
- Khách dùng thật sẽ gặp: đặt được giờ đã qua (bypass), countdown/E2 sai ~7h quanh múi giờ,
  vé hết hạn treo `pending` mãi, đổi pass xong phiên cũ vẫn sống, máy dùng chung tự đăng nhập vào tài khoản người trước.

---

## Issue list (ưu tiên theo hành trình khách: sơ đồ → đăng ký → đặt chỗ → trả tiền/vé → hủy → thông báo; tối đa 15)

### RV04-01 [High] Tài khoản bị khóa vẫn dùng được mọi kênh customer cho tới khi tự logout
- File: `src/main/auth.ts:230-235` (`requireCustomer()` chỉ check `role_name`, không đọc fresh `is_active`);
  `src/main/ipc-handlers.ts:1625,1652,1710,1815,1886,1914` (mọi `customer:*` tin session cache).
- Tái hiện tay: (1) Khách A đang login desktop. (2) Admin mở Users → khóa tài khoản A (`users:toggle-active 0`).
  (3) Trên máy A (chưa logout) vào Xe của tôi / Lịch sử / Đặt chỗ / Đăng ký vé — vẫn load và đặt/hủy thành công, không bị văng.
- Gợi ý 1 câu: đọc fresh `is_active` từ DB trong `requireCustomer()` như `requirePerm()` đã làm cho staff.

### RV04-02 [High] Đổi mật khẩu không thu hồi remember-token — "phiên khác đã đăng xuất" là sai
- File: `src/main/ipc-handlers.ts:1436-1501` (nhánh `users:update` tự đổi pass chỉ set `must_change_password=0`,
  không gọi `revokeRememberToken`); `src/main/session-store.ts:167-181` (chỉ revoke 1 token lúc logout);
  `src/renderer/pages/ProfilePage.tsx:182` (toast "phiên khác đã đăng xuất").
- Tái hiện tay: (1) Khách tick remember trên máy 1 + máy 2 (tối đa 5 token/user). (2) Đổi mật khẩu ở máy 1.
  (3) Restart app ở máy 2 → vẫn `auth:resume` vào được bằng token cũ, không bị bắt login lại.
- Gợi ý 1 câu: khi tự đổi pass thành công thì xóa hết `sessions.json` rows của `user_id` đó rồi mới báo toast.

### RV04-03 [High] Remember-me cất token ở localStorage plaintext + boot tự resume — máy quầy dùng chung lộ phiên
- File: `src/renderer/store/auth.tsx:25,41-47,86,155-168` (`parking:remember-token-v1` JSON plaintext, boot resume im lặng);
  `src/main/session-store.ts:29-56` (file `sessions.json` cạnh DB, mode 0o600 best-effort).
- Tái hiện tay: (1) Khách A tick "Ghi nhớ" rồi tắt app không logout. (2) Người sau mở app → vào thẳng tài khoản A,
  thấy SĐT/xe/lịch sử/vé; DevTools → Application → localStorage đọc được token thô.
- Gợi ý 1 câu: mặc định OFF đã đúng — cộng thêm nút "Quên thiết bị này", TTL ngắn hơn cho role customer, và cảnh báo
  khi tick remember trên máy dùng chung.

### RV04-04 [High] Lệch UTC↔local khiến đặt giờ đã qua / E2 bắn sai ~7h (khách VN)
- File: `src/main/ipc-handlers.ts:1842-1846` (`nowTime = sqliteNow()` = UTC, so với `start` do khách nhập giờ local);
  `src/main/ipc-handlers.ts:1878` (`gapMin` từ `nowTime` UTC); `src/renderer/pages/MyReservationsPage.tsx:29-33,231`
  (frontend dùng `nowHHMM()` local) — hai đầu khác nhau 7h.
- Tái hiện tay: (1) Ở VN 15:00 (UTC 08:00), gọi trực tiếp `customer:reserve {start 14:00}` qua IPC/devtools
  (frontend chặn nhưng backend cho qua vì `14:00 > 08:00-15p`). (2) Đặt muộn <20p theo giờ VN nhưng backend tính
  `gapMin` theo UTC nên E2 hẹn sai (30s-sau-giữ vs 20p-trước-giờ sai nhánh).
- Gợi ý 1 câu: thống nhất một nguồn giờ tường (local quầy) cho validate đặt chỗ và `scheduleReservationReminder`.

### RV04-05 [High] `customer:reservations` không sweep hết hạn — vé quá hạn treo `pending` mãi, countdown nói dối
- File: `src/main/ipc-handlers.ts:1886-1912` (không gọi `sweepExpiredReservations`, khác `reservations:today:1947`
  và `sessions:check-in:602` có sweep); `src/renderer/pages/MyReservationsPage.tsx:563-571`
  (hiện "Đã quá giờ hẹn — hệ thống sẽ tự hủy" nhưng status không đổi).
- Tái hiện tay: (1) Giữ chỗ tới 10:00 (`expires_at` 10:20). (2) Để máy/tab Đặt chỗ mở qua 10:20, chỉ poll `myReservations`
  (60s) mà không check-in/không mở màn staff. (3) Card vẫn `pending` + countdown âm, quầy `reservations:today` đã `expired`.
- Gợi ý 1 câu: gọi `sweepExpiredReservations(d)` đầu handler `customer:reservations` (và/hoặc `customer:reserve` đã có thì giữ).

### RV04-06 [High] Khách không bao giờ thấy lý do staff từ chối vé — vé pending biến mất không lời giải thích
- File: `src/main/ipc-handlers.ts:1297-1300` (reject persist `cancel_reason`); `src/renderer/pages/PassesPage.tsx:401-403,456-458`
  (staff thấy lý do); `src/renderer/pages/MyPassesPage.tsx:139-195`, `MyVehiclesPage.tsx:207-233`,
  `ProfilePage.tsx:380-398` (khách chỉ thấy badge "Đã hủy"/mất banner, không render `cancel_reason`).
- Tái hiện tay: (1) Khách đăng ký vé → pending. (2) Staff Từ chối + lý do "Khu đã hết chỗ vé tháng".
  (3) Khách mở Vé tháng/Xe của tôi/Hồ sơ → vé biến mất hoặc "Đã hủy", không thấy lý do, phải ra quầy hỏi.
- Gợi ý 1 câu: render `cancel_reason` của vé `cancelled` trong `MyPassesPage` (và tooltip ở banner `MyVehiclesPage`).

### RV04-07 [High] Khách không có chỗ xem QR vé — luồng "QR vé sai/không verify được" cụt từ phía khách
- File: `src/main/ipc-handlers.ts:871-897` (`tickets:qr-payload` guard `staff`, customer gọi bị chặn);
  `src/renderer/pages/MyPassesPage.tsx`, `MyVehiclesPage.tsx`, `MyHistoryPage.tsx` (không chỗ nào gọi QR);
  `src/main/qr-ticket.ts:71-81` (key lazy trong `app-config.json`, restore `.db` lẻ mất key → QR cũ invalid).
- Tái hiện tay: (1) Khách login, mở Vé tháng/Lịch sử tìm nút "Hiện QR vé" → không có.
  (2) Chụp QR ở màn staff đem ra cổng quét sau khi restore DB lẻ → `INVALID_SIGNATURE`, phải ký lại.
- Gợi ý 1 câu: thêm IPC `customer:ticket-qr {ticket_code}` mine-only (verify xe của mình) + render QR ở Lịch sử/Vé của tôi.

### RV04-08 [High] Countdown + E2 so `expires_at` (UTC) với giờ local — sai ~7h, quá hạn vẫn push hoặc bỏ push
- File: `src/renderer/pages/MyReservationsPage.tsx:61-65` (`new Date(expires_at.replace(' ','T'))` parse local);
  `src/main/notifications.ts:463-467` (`nowStr = localDateTime(now)` so với `r.expires_at` từ `sqliteNow` UTC);
  `src/main/notifications.ts:174-182` (local day) vs `src/main/ipc-handlers.ts:305-315` (`addMinutesToDateTime` trên date UTC).
- Tái hiện tay: (1) Giữ chỗ 15:00–17:00 VN (`expires_at` backend `... 10:20:00` UTC). (2) Card countdown hiện "Hết hạn sau Np"
  lệch ~7h so với giờ thật; E2 `scanE2Due` bỏ qua hoặc bắn bù sai vì so chuỗi khác múi giờ.
- Gợi ý 1 câu: chuẩn hóa mọi so sánh `expires_at` về cùng hệ (epoch ms hoặc UTC string) ở cả renderer và `scanE2Due`.

### RV04-09 [Medium] Chặn SĐT trùng che mất trường hợp "SĐT đã thuộc tài khoản staff" — khách kẹt vòng lặp đăng ký→login
- File: `src/main/auth.ts:278-299` (`registerCustomer` bắt mọi `UNIQUE` thành "SĐT đã được đăng ký");
  `src/renderer/pages/LoginPage.tsx:175-177` (gợi ý "Đăng nhập hoặc dùng số khác").
- Tái hiện tay: (1) Staff có `phone = 0901234567`. (2) Khách đăng ký đúng số đó → báo trùng → bấm "Đăng nhập ngay"
  → login ra tài khoản staff/hoặc sai pass mãi, không bao giờ tạo được tài khoản customer.
- Gợi ý 1 câu: khi `username` trống nhưng `phone` đụng, trả lỗi riêng ("SĐT này đang gắn với tài khoản nhân viên — ra quầy").

### RV04-10 [Medium] `customer:pass-request` nhận `start_date` quá khứ/tương lai xa — vé backdate lọt vào duyệt
- File: `src/main/ipc-handlers.ts:1720-1724` (chỉ check format `YYYY-MM-DD`, không chặn quá khứ);
  `src/renderer/pages/BuyPassDialog.tsx:31,119-128` (`todayLocal()` local + input date cho chọn quá khứ);
  backend `sqliteNow` UTC vs `todayLocal()` local lệch ngày quanh nửa đêm.
- Tái hiện tay: (1) Khách mở Đăng ký vé, sửa ngày bắt đầu về 2020-01-01 (devtools hoặc nhập tay). (2) Gửi → pending
  backdate qua được; staff Duyệt → active đã qua nửa hiệu lực nhưng vẫn thu đủ tiền.
- Gợi ý 1 câu: backend ép `start_date >= today` (UTC/local thống nhất) và chặn quá xa (VD ≤60 ngày).

### RV04-11 [Medium] Vé all-zone (`zone_id NULL`) cho xe máy dùng được ở khu ô-tô — sai phạm vi ưu đãi
- File: `src/main/ipc-handlers.ts:1734-1741` (zone NULL bỏ qua check `vehicle_type_allowed`);
  `src/main/ipc-handlers.ts:318-331` (`findValidPass` cho NULL khớp mọi zone);
  `src/renderer/pages/BuyPassDialog.tsx:25-28` (lọc compatible nhưng vẫn cho chọn "Mọi khu vực").
- Tái hiện tay: (1) Khách có xe máy mua vé "Mọi khu vực". (2) Dùng xe ô-tô khác (hoặc đổi loại) check-in khu ô-tô —
  `findValidPass` vẫn miễn phí vì vé NULL-zone khớp mọi khu.
- Gợi ý 1 câu: khi `zone_id NULL` thì khóa vé vào `vehicle_id` đã đăng ký và đối soát `vehicle_type` lúc check-in.

### RV04-12 [Medium] Quota "2 chỗ" đếm `pending|active` nhưng `active` không bao giờ tồn tại — filter `active` mồ côi + nhãn sai
- File: `src/main/ipc-handlers.ts:1851-1854` (COUNT `pending|active`); `sessions:check-in:708-709`
  (`pending → completed`, không qua `active`); `api-contract.md:527` (ghi `pending → active → completed`);
  `src/renderer/pages/MyReservationsPage.tsx:534` (`active` rơi vào nhãn "Đã hủy").
- Tái hiện tay: (1) Đặt 2 chỗ pending → quota chặn đúng. (2) Check-in 1 mã → thành `completed` (không phải `active`).
  (3) Lọc `status=active` qua IPC → luôn rỗng; nếu DB cũ có `active`, card hiện "Đã hủy" sai.
- Gợi ý 1 câu: thống nhất `pending → completed` (sửa contract) hoặc đi `pending → active → completed` thật + sửa nhãn UI.

### RV04-13 [Medium] Guest ẩn danh thấy hết biển số đang đỗ — lộ dữ liệu không cần login
- File: `src/main/ipc-handlers.ts:573-577` (`spots:list` guard `none` trả `occupying_plate`);
  `src/renderer/pages/GuestPage.tsx:344-363` (grid public hiện `occupying_plate` khi `occupied`).
- Tái hiện tay: (1) Không login, bấm "Vào xem chỗ trống (Khách)". (2) Mở Sơ đồ từng khu → đọc được toàn bộ biển số
  xe đang đỗ mà không cần tài khoản.
- Gợi ý 1 câu: với guest ẩn danh chỉ trả trạng thái ô (`available/occupied/...`), ẩn `occupying_plate` (giữ cho staff/customer).

### RV04-14 [Medium] Lịch sử: tổng lượt đếm cả xe đang đỗ nhưng tổng tiền loại trừ — footer tự mâu thuẫn + `from>to` im lặng
- File: `src/renderer/pages/MyHistoryPage.tsx:254-257` ("Tổng cộng: X lượt · Y₫");
  `src/main/ipc-handlers.ts:1684,1698-1703` (`total` đếm mọi status, `total_spent` thêm `AND status='completed'`);
  `src/main/ipc-handlers.ts:1656-1661` (không check `from<=to` như `activity:list`).
- Tái hiện tay: (1) Khách đang có 1 xe đỗ chưa ra + 2 lượt đã xong, mở Lịch sử 30 ngày → footer "3 lượt · tiền 2 lượt".
  (2) Chọn Tùy chọn `từ > đến` → trả 0 dòng im lặng, không báo lỗi khoảng ngày.
- Gợi ý 1 câu: tách "X lượt đã xong · Y₫ (chưa tính N xe đang đỗ)" và backend chặn `from>to` như kênh staff.

### RV04-15 [Low] Countdown tick 30s nhưng poll danh sách 60s — trạng thái hết hạn giật, E1 deep-link trỏ nhầm tab cũ
- File: `src/renderer/pages/MyReservationsPage.tsx:99-160` (tick 30s, poll reload 60s);
  `src/renderer/pages/GuestPage.tsx:83-88` (E1 `tab=passes` đã sửa sang Vé tháng nhưng comment cũ còn ghi "E1 vé → Xe của tôi");
  `src/renderer/pages/MyVehiclesPage.tsx:92-97` (comment "backend chưa có IPC list" đã lỗi thời sau BE-010).
- Tái hiện tay: (1) Mở Đặt chỗ lúc còn 1p tới `expires_at` → countdown chuyển "Đã quá giờ hẹn" nhưng badge vẫn
  "Giữ chỗ" tới 60s sau mới reload. (2) Click Toast E1 cũ (deep-link `passes`) → đúng tab mới nhưng QA theo comment cũ đi nhầm.
- Gợi ý 1 câu: khi countdown chạm 0 thì `loadMine(true)` ngay + dọn comment cũ tránh QA nhầm.

---

## Ghi chú kiểm tra chéo (không tính vào 15)

- `passes:cancel` customer chỉ cho `pending` của mình + normalize phone — đúng; staff `pending/active` + hoàn tiền — đúng.
- `sessions:check-in` verify `owner_phone` kể cả xe chưa từng vào bãi + consume mã đúng spot — đúng ý BE-027 M2.
- `users:update` customer chặn đổi `username/phone` + verify `current_password` — đúng spec P1.
- E2 miễn quiet-hours nhưng silent + `state.e2` 1/reservation — đúng spec; lỗi còn lại là lệch múi giờ (RV04-04/08).

## Verification

- Phương pháp: đọc tĩnh toàn bộ file hợp đồng (không sửa code, không chạy app theo delegation).
- Trạng thái: **partially_verified** — mọi issue có bước tái hiện tay viết từ code path thật, chưa chạy runtime/E2E để xác nhận.
- Đếm severity: **High 8 (RV04-01→08), Medium 6 (RV04-09→14), Low 1 (RV04-15)**. Không có Critical đơn lẻ
  (RV04-02+RV04-03 cộng hưởng thành rủi ro chiếm phiên cao trên máy dùng chung — nên ưu tiên như Critical khi lập kế hoạch sửa).

---

## §QA — Nghiệm thu DS-020 (Phase 3, nối RV-004 + FE-037 + BE-029/BE-030)

Phạm vi: đọc tĩnh code thật (KHÔNG sửa code, KHÔNG chạy app), đối chiếu
`./specs/review-customer-desktop.md` (15 issue) với `./specs/backend-summary.md`
§BE-029/§BE-030 + `./specs/implementation-summary.md` §FE-037 + `api-contract.md`
§13/§17 + code trực tiếp (`src/main/*`, `src/renderer/*`).

### Kết quả từng issue (PASS/FAIL)

- **RV04-01 — FAIL (partial).** 8/9 kênh `customer:*` đã `requireCustomer(d)` đọc
  fresh `is_active` (`auth.ts:234-248`; call-site `ipc-handlers.ts:1662,1689,
  1752,1836,1867,1944,1975,2009`) — khóa là văng ở thao tác tiếp theo. NHƯNG
  nhánh customer của `passes:cancel` (`ipc-handlers.ts:1176-1197`) vẫn dùng
  `getCurrentUser()` thô, KHÔNG check fresh `is_active` — tài khoản vừa bị khóa
  vẫn hủy được vé `pending` của mình tới khi tự logout. Cần `requireCustomer(d)`
  (hoặc check `is_active` fresh) cho nhánh này.
- **RV04-02 — PASS.** `users:update` tự đổi pass → `revokeAllUserSessions`
  (`session-store.ts:189-205`, hook `ipc-handlers.ts:1548-1555`, best-effort
  không phá kết quả) + message/flag `'Đã đổi mật khẩu — các máy khác đã đăng
  xuất.'`; toast FE (`ProfilePage.tsx:182`) đã khớp câu mới. Phiên hiện tại
  (in-memory `currentUser`) được GIỮ — đúng yêu cầu (chỉ revoke remember-token
  file, không đá người vừa đổi pass).
- **RV04-03 — PASS.** Default OFF giữ nguyên; tick remember → cảnh báo inline
  máy dùng chung (`LoginPage.tsx:356-360`); nút "Quên thiết bị này"
  (`LoginPage.tsx:361-380` + `store/auth.tsx:128` `forgetThisDevice` best-effort
  revoke server) + `hasRememberToken`. Đúng hướng fix.
- **RV04-04 — PASS.** `customer:reserve` validate/so sánh bằng
  `localNowStr()/localTodayStr()` (`ipc-handlers.ts:1896-1902`); sweep/E2 dùng
  local wall (`localtime.ts`, `notifications.ts:467-471`). `sqliteNow` còn lại
  (`profile start_date:204`, `preview-fee:766`, `attendance:2501+`) KHÔNG thuộc
  luồng reservation: preview/check-in đều UTC–UTC nhất quán (`check_in_at` ghi
  bằng `toUtcInput`), attendance không phải giờ khách — không tính là sót UTC.
- **RV04-05 — PASS.** `customer:reservations` gọi `sweepExpiredReservations`
  đầu handler (dòng ~1947, như `reservations:today`) — không còn treo `pending`
  khi chỉ poll kênh này.
- **RV04-06 — PASS.** `MyPassesPage.tsx:180-187` render `cancel_reason` dưới
  badge + `title`; `MyVehiclesPage.tsx:89-97,217-219` banner danger mỗi vé
  cancelled có lý do; mock seed `MT-2026-0003` (`mockApi.ts:115-121`) để QA tay.
- **RV04-07 — FAIL (mismatch FE↔BE, xem NEW-QA-D1).** Kênh
  `customer:ticket-qr` mine-only đã có (BE-029) + nhánh `pass_code` (BE-030) +
  `TicketQrDialog` + nút QR ở Lịch sử (ticket_code thật → PASS). NHƯNG nút ở
  "Vé của tôi" gửi `p.pass_code` vào prop `ticketCode` (`MyPassesPage.tsx:195`)
  → `api.ticketQr` chỉ gửi `{ticket_code: <pass_code>}` (`lib/api.ts:717`);
  backend thấy `ticketCode` non-empty thì rẽ nhánh vé lượt → lookup
  `parking_sessions.ticket_code = 'MT-…'` → miss → `"Không tìm thấy vé"`, KHÔNG
  bao giờ tới nhánh `pass_code` (BE-030 cần `{pass_code}`). Cần FE gửi
  `{pass_code}` riêng (mở rộng `ticketQr` hoặc kênh mới) rồi QA lại bấm QR từ
  Vé của tôi.
- **RV04-08 — PASS.** E2/schedule so local–local (BE-029 contract chung);
  countdown FE parse `expires_at.replace(' ','T')` là local — nay `expires_at`
  đã là wall local nên hai đầu KHỚP (trước đây UTC vs local mới lệch ~7h).
  `refreshReservationTimers` parse `created_at + 'Z'` là ĐÚNG (audit UTC, có
  comment chống "fix" nhầm — `notifications.ts:539`).
- **RV04-09 — PASS.** `auth.ts:319` lookup UNIQUE → staff/admin đụng SĐT báo
  riêng `"SĐT này đang gắn với tài khoản nhân viên…"`, customer trùng giữ
  message chung.
- **RV04-10 — PASS.** `customer:pass-request` ép `start_date ∈ [today,
  today+60]` wall local (`ipc-handlers.ts:1761-1774`, default
  `localTodayStr()`).
- **RV04-11 — PASS.** `findValidPass` (`ipc-handlers.ts:326-345`) đối soát
  `vehicle_type` vs `zone.vehicle_type_allowed` — vé NULL-zone vẫn khóa
  `vehicle_id`, xe sai loại lúc check-in mất ưu đãi (thu phí thường).
- **RV04-12 — PASS (có lưu ý).** Quota còn `status='pending'` + migration-012
  convert `active→completed` + contract/types sửa flow `pending→completed`.
  Nhãn FE `MyReservationsPage.tsx:549` vẫn map `active` → `"Đã hủy"` — là dead
  code sau migration (không còn row `active`), vô hại nhưng nên sửa thành
  `"Đã dùng"`/ẩn để DB cũ chưa migrate không hiện sai (xem NEW-QA-D3).
- **RV04-13 — PASS.** `spots:list` guest ẩn danh (`getCurrentUser()===null`)
  → `occupying_plate: null` (`ipc-handlers.ts:591-599`); staff/customer giữ
  nguyên. FE `showPlate = role!=='guest'` + `plateOf` fallback số ô
  (`GuestPage.tsx:198-200`) — backend cũ cũng bị che ở UI, layout không vỡ,
  `aria-label`/`title` không lộ biển số.
- **RV04-14 — PASS.** Footer tách `"X lượt đã xong · Y₫ (chưa tính N xe đang
  đỗ)"` (`MyHistoryPage.tsx:293`, `parkedCount` best-effort trang hiện tại) +
  chặn `from>to` early-return + Alert (`rangeInvalid`).
- **RV04-15 — PASS.** Effect countdown chạm 0 refetch 1 lần/mã qua
  `expiredFired` (`MyReservationsPage.tsx:162-175`); comment cũ E1/`backend
  chưa có IPC` đã dọn.

### Issue mới phát hiện

- **NEW-QA-D1 [High] — FE gửi sai field QR vé tháng (nguyên nhân RV04-07 FAIL).**
  Tái hiện: vé tháng active + xe đang đỗ → Vé của tôi → "QR vé" → dialog báo
  "Không tìm thấy vé" (backend log nhánh ticket miss). Fix: `api.ticketQr`
  nhận thêm `passCode?` và gửi `{pass_code}` khi gọi từ Vé của tôi; giữ
  `{ticket_code}` cho Lịch sử. File: `lib/api.ts:185,713-717`,
  `MyPassesPage.tsx:195`, `TicketQrDialog.tsx:27`.
- **NEW-QA-D2 [Medium] — `passes:cancel` nhánh customer sót fresh-lock
  (nguyên nhân RV04-01 FAIL).** Fix 1 dòng: dùng `requireCustomer(d)` thay
  `getCurrentUser()` ở `ipc-handlers.ts:1176` (guard `none` giữ nguyên).
- **NEW-QA-D3 [Low] — nhãn `active` mồ côi.** `MyReservationsPage.tsx:549`:
  `active` → `"Đã hủy"`; sau migration-012 không còn row nhưng DB cũ chưa
  restart vẫn sai. Fix: map `active` → `"Đã dùng"` (hoặc filter khỏi list).

### Verdict tổng: ❌ FAIL

13/15 PASS, 2 FAIL (RV04-01 partial + RV04-07 mismatch — đều có fix 1–3 dòng đã
ghi rõ). Chưa đủ điều kiện đóng đợt khách desktop; sửa NEW-QA-D1/D2 rồi QA lại
2 luồng: khóa tài khoản giữa chừng + bấm QR từ Vé của tôi (vé tháng có/không xe
đang đỗ + vé người khác).

- Verification QA này: **partially_verified** (đọc tĩnh code trực tiếp, chưa
  chạy runtime/E2E).

---

## §QA3 — Phúc tra NEW-QA-D1/D2/D3 + M1 (nối BE-031/FE-038/MO-021)

Phạm vi: đọc tĩnh, KHÔNG viết code. Đối chiếu `./specs/review-customer-desktop.md`
§QA + `./specs/backend-summary.md` §BE-031 + `./specs/implementation-summary.md`
§FE-038 + `mobile/specs/implementation-summary.md` §MO-021 + code trực tiếp
(`passes:cancel` nhánh customer, `lib/api.ts` ticketQr signature,
`MyReservationsPage.tsx:549` nhãn, `customer_repo.dart` sweep predicate).

### Kết quả từng mục (PASS/FAIL)

- **NEW-QA-D1 [High] — PASS.** `RendererApi.ticketQr` đã nhận
  `CustomerTicketQrInput` (`lib/api.ts:186` interface + `:716-718` forward
  `{...input}` sang `customer:ticket-qr`), không còn signature string.
  `TicketQrDialog` nhận `{ticketCode?; passCode?}` (`:11-13`), build input
  `passCode ? {pass_code} : {ticket_code}` (`:29`), deps `[passCode,
  ticketCode]` (`:41`). `MyPassesPage.tsx:284` gửi `passCode={qrCode}`;
  `MyHistoryPage.tsx:323` giữ `ticketCode={qrCode}`. `mockApi.ticketQr`
  mirror backend: ưu tiên `ticket_code` khi gửi cả hai, thiếu cả hai →
  "Mã vé là bắt buộc" — khớp BE-030. RV04-07 FAIL cũ được đóng.
- **NEW-QA-D2 [Medium] — PASS.** Nhánh customer của `passes:cancel`
  (`ipc-handlers.ts:1180-1182`) gọi `requireCustomer(d)` đầu nhánh sau khi
  xác định `role_name === 'customer'` (guard kênh `none` giữ nguyên `:1165`,
  `getCurrentUser()` null-check `:1176-1177` giữ). Đọc fresh `is_active`
  như 7 call-site customer:* khác — tài khoản vừa bị khóa văng ngay ở thao
  tác hủy vé pending, không chờ logout. RV04-01 partial được đóng.
- **NEW-QA-D3 [Low] — PASS.** `MyReservationsPage.tsx:549-552` map
  `completed || active → "Đã dùng"`, comment ghi rõ dead code sau
  migration-012 + contract §13 (`pending → completed`). DB cũ chưa migrate
  có row `active` không còn hiện "Đã hủy" sai. Type `ReservationStatus` giữ
  `active` nên không vỡ typecheck.
- **M1 (NEW-QA-M1 cross-check desktop) — PASS (không hồi quy).**
  Desktop giữ sweep local-wall (`sweepExpiredReservations(db, nowLocal?)`,
  BE-029): validate/so sánh `expires_at` bằng chuỗi local, `created_at`
  audit giữ UTC (parse `+ 'Z'` đúng). Không phát hiện `datetime('now')`
  UTC nào còn sót trong luồng reservation desktop. Mobile MO-021 sửa tương
  đương bằng `stampOf(DateTime.now())` param — hai đầu nay cùng quy ước
  local–local, hết lệch ~7h kiểu RV04-04/08.

### Verdict tổng §QA3: ✅ PASS

4/4 PASS. Đợt khách desktop đủ điều kiện đóng: RV04-01 + RV04-07 đã đóng
bằng BE-031/FE-038 (BE-030), nhãn D3 đã sửa, sweep desktop/mobile cùng
quy ước local-wall.

- Verification QA này: **partially_verified** (đọc tĩnh code trực tiếp
  4 file/đoạn nêu trên, chưa chạy runtime/E2E).

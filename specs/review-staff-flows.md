# RV-003 — Soi luồng nhân viên: lỗi chức năng khi trực quầy (nối RV-002)

- Phạm vi: đọc tĩnh `src/main/ipc-handlers.ts`, `src/renderer/pages/{SessionsPage,PassesPage,MyReservationsPage,AttendancePage,DashboardPage}.tsx`, `src/renderer/store/auth.tsx`, `./specs/staff-area.md`, `./specs/customer-area.md`, `api-contract.md`. KHÔNG sửa code, KHÔNG chạy app.
- Thứ tự ưu tiên: vào ca → check-in → thu phí → vé tháng → giữ chỗ → chốt ca.
- Tổng: **15 issue** — Critical 0 · High 7 · Medium 7 · Low 1.

---

## HIGH

### H1 — Copy "Miễn phí ≤30 phút" sai với cách tính phí thật (thu 1 giờ)
- File/dòng: `src/renderer/pages/SessionsPage.tsx:90-92` (`feeRuleText`); `src/main/fee-calculator.ts:62-64` (`minutes <= grace ? 1`).
- Kịch bản tái hiện: vào ca → tab Check-out → chọn xe mới đỗ 10 phút → cột "Quy tắc tính phí" hiện "Miễn phí ≤30 phút đầu" → thu thực tế vẫn tính 1 giờ (`billedHours = 1`, `grossFee = 1 × hourly_rate`).
- Gợi ý: sửa copy thành "≤30 phút tính 1 giờ" cho khớp công thức, hoặc đổi công thức về miễn phí thật rồi báo lại quầy.

### H2 — Ô "Mã vé tháng" ở form check-in là dead field (nhập nhưng backend bỏ qua)
- File/dòng: `src/renderer/pages/SessionsPage.tsx:33-34,157,174-191,308-310`; `src/main/ipc-handlers.ts:567-580` (check-in chỉ đọc `license_plate/vehicle_type/zone_id/spot_id?/reservation_code?`).
- Kịch bản tái hiện: check-in → chọn "Vé tháng" → nhập `MT-2026-0001` → bấm Check-in → request `checkIn` không hề gửi `passCode` (backend tự `findValidPass` theo biển số) → vé nhập sai vẫn check-in "thành công", vé đúng của xe khác cũng không được kiểm tra.
- Gợi ý: xóa ô nhập mã khỏi form check-in (giữ auto-link + hiện pass đã áp trong phiếu xem trước), hoặc gửi mã lên backend đối soát và báo lỗi khi không khớp.

### H3 — Nhân viên chỉ có quyền check-in bị chặn cả Sơ đồ/chỗ trống vì dashboard gộp doanh thu
- File/dòng: `src/main/ipc-handlers.ts:1173-1184` (`reports:dashboard` + `requirePerm('report_self')`); `src/renderer/pages/DashboardPage.tsx:37-44`.
- Kịch bản tái hiện: admin set staff A `{checkin:1, report_self:0}` (đúng ma trận ví dụ staff-area.md S4.2) → A đăng nhập → Dashboard gọi `reports:dashboard` → `FORBIDDEN NO_PERMISSION:report_self` → cả trang lỗi, mất luôn `availability`/`active_sessions` cần để điều phối xe lúc đông.
- Gợi ý: tách `availability + active_sessions` ra kênh nhẹ không cần `report_self`, chỉ giữ guard cho `revenue_today/passes_expiring_soon`.

### H4 — Quầy không có màn hình/danh sách giữ chỗ hôm nay (mù mã R-…, sweep cũng chỉ chạy khi có check-in)
- File/dòng: vắng mặt — `src/main/ipc-handlers.ts` chỉ có `customer:reserve(-cancel)` + `customer:reservations` (mine-only customer), không có `reservations:list` cho staff; sweep `sweepExpiredReservations` chỉ gọi trong `sessions:check-in:571`.
- Kịch bản tái hiện: khách báo "em đặt chỗ rồi nhưng quên mã" → nhân viên không có chỗ tra cứu (Pan `v_spot_map` chỉ thấy `reserved`, không thấy mã/biển số/SĐT) → nếu ca đó ít check-in, chỗ hết hạn vẫn treo `reserved`, khách khác bị báo "hết chỗ giữ", quota 2 chỗ của khách cũng kẹt vì row chưa sweep.
- Gợi ý: thêm `reservations:list {date=today}` cho staff (kèm `reservation` perm) + gọi sweep trong `attendance:check-in` hoặc timer main-process.

### H5 — Giờ cao điểm 2 quầy check-in cùng lúc có thể rớt lỗi chung chung vì mã sinh bằng COUNT
- File/dòng: `src/main/ipc-handlers.ts:250-269` (`ticketCode/passCode/reservationCode` đếm COUNT rồi +1); `register:380-385` (lỗi lạ → `fail('Đã xảy ra lỗi — vui lòng thử lại')`).
- Kịch bản tái hiện: 2 nhân viên bấm check-in cùng 1 giây → cùng `COUNT` → cùng `T-<ngày>-NNNN` → 1 bên dính `UNIQUE(ticket_code)` → message chung chung, không biết là trùng mã hay lỗi mạng, bấm lại thì được nhưng lúc đông xe gây hoang mang.
- Gợi ý: sinh mã trong transaction với retry khi UNIQUE, hoặc dùng suffix ngẫu nhiên, và map lỗi trùng mã sang message Việt "trùng mã vé — bấm lại".

### H6 — Bán thẳng + duyệt vé pending cùng xe/khu tạo 2 vé active chồng nhau (thu tiền 2 lần)
- File/dòng: `src/main/ipc-handlers.ts:969-977` (clash chỉ chặn `status='active'`, pending không chặn bán); `1116-1159` (`passes:confirm` approve không kiểm tra active chồng); `src/renderer/pages/PassesPage.tsx:488-521`.
- Kịch bản tái hiện: khách đăng ký online tạo pending → ra quầy, nhân viên A bấm "Đăng ký vé mới" bán thẳng (không bị chặn vì pending) → nhân viên B thấy pending vẫn còn, bấm "Duyệt + thu tiền" (cũng không kiểm tra) → xe có 2 vé active chồng hiệu lực, khách bị thu 2 lần.
- Gợi ý: `sellPass` chặn thêm pending chồng cùng xe+khu, và `passes:confirm` approve kiểm tra lại active chồng trong cùng transaction.

### H7 — Hủy vé active đã thu tiền không có hoàn tiền/bút toán điều chỉnh, vẫn cho hủy vé hết hạn
- File/dòng: `src/main/ipc-handlers.ts:1095-1104` (staff cancel: UPDATE mọi status, không phân biệt active/expired, không ghi payment); `src/renderer/pages/PassesPage.tsx:380-385,470-486`.
- Kịch bản tái hiện: vé tháng active vừa thu 600k hôm qua → khách đổi ý → nhân viên bấm thùng rác → "Xác nhận hủy" → vé `cancelled`, tiền đã thu nằm nguyên trong `payments`, không có bản ghi hoàn/bù → ca sau đối soát lệch, khách khiếu nại không có căn cứ.
- Gợi ý: chặn hủy active đã thu (hoặc bắt ghi payment điều chỉnh âm + lý do bắt buộc), ẩn nút Hủy với vé expired/suspended.

## MEDIUM

### M1 — Vé tháng hết hạn giữa lượt gửi: vào free, ra bị thu tiền
- File/dòng: `src/main/ipc-handlers.ts:661` (`findValidPass` lúc check-in) vs `701-719` (preview/check-out validate lại pass tại giờ checkout).
- Kịch bản tái hiện: xe vào 23:30 bằng vé còn hạn đến hết hôm nay → đỗ qua 00:05 → check-out: pass hết hạn theo ngày → `total_fee` tính đủ theo giờ/ngày → khách "có vé tháng mà vẫn bị thu".
- Gợi ý: chốt quy tắc (ưu tiên giữ `monthly_pass_id` lúc check-in = free cả lượt) và ghi rõ trong message hóa đơn khi pass hết hạn giữa chừng.

### M2 — Check-in bằng mã giữ chỗ bỏ qua đối soát SĐT khi xe chưa từng vào bãi
- File/dòng: `src/main/ipc-handlers.ts:596-605` (xe chưa tồn tại → bỏ qua verify phone); `631-639` (upsert xe bằng SĐT staff gõ tay, rồi consume mã).
- Kịch bản tái hiện: khách A giữ chỗ bằng SĐT A → khách B đọc được mã (để lộ màn hình/nhắn nhầm) → B ra quầy trước bằng đúng biển số đó (xe mới, SĐT B) → backend bỏ qua check phone → consume mã của A, B chiếm ô giữ.
- Gợi ý: khi dùng `reservation_code` mà xe chưa tồn tại, bắt buộc `owner_phone` trùng `customer_phone` của reservation mới cho check-in.

### M3 — Gia hạn vé đang `pending` tạo vé thứ hai thay vì báo trùng
- File/dòng: `src/main/ipc-handlers.ts:1034-1065` (renew chỉ chặn `cancelled`, pending vẫn cho qua); `969-977` (clash chỉ xét `active`).
- Kịch bản tái hiện: vé pending chờ duyệt → nhân viên mở row đó bấm "Gia hạn" → hệ thống bán thêm 1 vé active mới, vé pending cũ vẫn treo → khách có 2 dòng hiệu lực chồng nhau, quầy duyệt nhầm thu tiền tiếp.
- Gợi ý: `passes:renew` từ chối khi vé gốc đang `pending` (message "vé đang chờ xác nhận"), clash check thêm `pending`.

### M4 — Lý do hủy/từ chối vé chỉ echo trong toast, ca sau không tra lại được
- File/dòng: `src/main/ipc-handlers.ts:1067-1074` (`passes:cancel` "reason KHÔNG persist"), `1149-1158` (reject reason không lưu); `src/renderer/pages/PassesPage.tsx:534-537` (hint "không lưu vào vé").
- Kịch bản tái hiện: ca sáng từ chối vé pending vì "khu hết chỗ vé tháng" → ca chiều thấy vé `cancelled` nhưng không biết vì sao → khách quay lại khiếu nại, không ai đối soát được.
- Gợi ý: thêm cột `cancel_reason TEXT NULL` cho `monthly_passes` (migration nhỏ) để audit, tối thiểu hiện trong drawer chi tiết.

### M5 — Quên bấm "Vào ca" hôm qua thì không có cách bù (chỉ có "Chốt bù")
- File/dòng: `src/main/ipc-handlers.ts:2089-2139` (`attendance:check-in` luôn suy `workDate` từ giờ hiện tại, không nhận ngày bù); `src/renderer/pages/AttendancePage.tsx:184-186`.
- Kịch bản tái hiện: nhân viên trực cả ngày nhưng quên bấm vào ca → hôm sau bảng chấm công trống 1 ngày → `attendance:check-out` báo "Bạn chưa vào ca" → mất công, S2 hiệu suất thiếu số liệu ca đó.
- Gợi ý: cho admin tạo bù `attendance:check-in {staff_id, work_date}` (gắn badge "Bù" như chốt bù) thay vì chỉ staff tự bấm ca hiện tại.

### M6 — `sessions:active/history` và `vehicles:find` không kiểm tra flag `checkin`
- File/dòng: `src/main/ipc-handlers.ts:900-906,907-928,931-934` (guard `staff` nhưng không `requirePerm('checkin')`, `sessions:history` cũng không ép mine-only).
- Kịch bản tái hiện: thu hết quyền `checkin` của staff vi phạm → người đó vẫn gọi `sessions:active/history`, `vehicles:find` xem được toàn bộ xe đang đỗ + lịch sử (devtools hoặc màn còn mở), đi ngược ý định thu quyền.
- Gợi ý: thêm `requirePerm(d,'checkin')` cho 3 kênh (riêng history cân nhắc ép khoảng ngày + mine-only như `activity:list` nếu muốn chặt).

### M7 — Tìm kiếm vé/lịch sử với `%` trả về cả bảng (không escape như màn giao dịch)
- File/dòng: `src/main/ipc-handlers.ts:946-950` (`passes:list` LIKE trực tiếp), `1832,1855-1860` (`activity:list` LIKE trực tiếp) vs `2285-2292` (`reports:transactions` đã escape + `ESCAPE '\\'` — BE-026 L2).
- Kịch bản tái hiện: lúc đông xe nhân viên gõ nhầm `%` vào ô tìm vé tháng/nhật ký → trả về toàn bộ bảng (tưởng là bug "mất filter"), cuộn mỏi tay mới thấy vé cần tìm.
- Gợi ý: tái dùng `escapeLike` + `ESCAPE '\\'` cho cả 2 kênh như `reports:transactions`.

## LOW

### L1 — Nút "In vé" sau thu phí chỉ là toast giả, không in thật
- File/dòng: `src/renderer/pages/SessionsPage.tsx:457-458` (`pushToast('Đã gửi lệnh in vé')`, không gọi IPC in).
- Kịch bản tái hiện: thu phí xong → dialog "Thu phí thành công" → bấm "In vé" → toast xanh nhưng không có giấy in ra → khách đứng đợi, nhân viên phải viết tay.
- Gợi ý: hoặc đấu nối lệnh in thật qua main-process, hoặc đổi nút thành "Đóng" để khỏi tạo kỳ vọng sai.

---

## Ghi chú đã kiểm tra nhưng KHÔNG tính là lỗi
- Double-submit check-out: đã an toàn — transaction kiểm tra `status='parked'` (ipc-handlers.ts:786-788), bấm đúp lần 2 rớt "Vé đã được check-out".
- Check-in trùng biển số: đã chặn + UI có nút "Chuyển sang Check-out" (SessionsPage.tsx:196-197,264-277).
- Giảm giá bắt buộc lý do: đã ép cả 2 đầu (`normalizeDiscountReason` backend + validate frontend SessionsPage.tsx:224-229).
- Quota giữ chỗ COUNT trong transaction (ipc-handlers.ts:1697-1720) — race hiếm, chấp nhận được ở app single-writer.
- `passes:confirm` đã đúng khi KHÔNG miễn phí vé pending (`findValidPass` chỉ nhận `active`).

## Verification
- `verified` cho mapping code (mọi issue dẫn file + dòng + bước tái hiện bằng tay).
- `partially_verified` tổng thể: review tĩnh 100%, chưa chạy app/E2E (không khởi động Electron, không thao tác quầy thật). Cần chạy tay các kịch bản H1–H7 trước khi merge fix.

---

## QA — Nghiệm thu BE-027 + FE-034 (DS-018, Phase 3, nối RV-003)

- Phạm vi: QA tĩnh trên code (KHÔNG chạy app, KHÔNG viết code). Đối chiếu `./specs/review-staff-flows.md` (15 issue) + `./specs/backend-summary.md` §BE-027 + `./specs/implementation-summary.md` §FE-034 với code thật: `src/renderer/pages/SessionsPage.tsx`, `DashboardPage.tsx`, `PassesPage.tsx`, `AttendancePage.tsx`, `src/renderer/lib/fee.ts`, `src/renderer/lib/api.ts`, `src/renderer/index.css` (print).
- Phương pháp: `/impeccable critique` + `audit` + `clarify` + `harden` (tĩnh, không runtime).

### Kết quả từng điểm hợp đồng

- **H2 (gỡ ô vé tháng, hint rõ không): PASS ✅** — `SessionsPage.tsx:34-36` đã xóa `ticketType/passCode` + seg ô mã; `351` còn hint "Xe có vé tháng còn hiệu lực được tự áp lúc check-in — không cần nhập mã vé." Copy dễ hiểu, đúng bản chất backend auto-link theo biển số (BE-027 không có `pass_code` trong `CheckInInput`).
- **H3 (mất report_self, đủ chỗ trống + alert dễ hiểu không): PASS ✅** — `DashboardPage.tsx:28,47-65` mất quyền → KHÔNG gọi `reports:dashboard` (tránh FORBIDDEN cả trang), chỉ tải `availability:list` + `sessions:active` (đếm xe đang đỗ), ẩn KPI doanh thu/chart/vé sắp hết/hoạt động (`235` guard `canReport`); `179-183` Alert "Bạn không có quyền xem doanh thu — liên hệ quản lý. Sơ đồ chỗ trống bên dưới vẫn xem được." Đủ ý, tone đúng, không lộ số liệu qua caption/tooltip. Lưu ý nhỏ (không trừ điểm): `canReport = !perms || …` nên lúc `perms=null` (đang tải) nháy full 1 nhịp — chấp nhận được.
- **H4 (giữ chỗ hôm nay, nút xác nhận/hủy nhanh): PASS với 1 ngoại lệ ❌ (xem NEW-QA1)** — `SessionsPage.tsx:378-423` có card "Giữ chỗ hôm nay" (guard `canUseReservation`), search mã/SĐT/biển số (server-side qua `todayReservations`), badge Đang giữ/Đã dùng/Hết hạn/Đã hủy (`408-410`), nút "Dùng mã" điền vào form + toast hướng dẫn (`414`), nút "Hủy" mở Dialog xác nhận (`425-435`: "Chỗ giữ sẽ được trả về bãi" + [Giữ lại]/[Xác nhận hủy]). Luồng xác nhận/hủy nhanh đủ. Ngoại lệ duy nhất là wiring nút Hủy (NEW-QA1).
- **H7 (dialog hoàn tiền, chặn số tiền > giá vé): PASS ✅** — `PassesPage.tsx:238-275` lý do bắt buộc + cap 200 ký tự (`243-250`); vé active + chọn hoàn → validate số nguyên `0–price` (`254-258`), vượt giá chặn inline `Số tiền hoàn phải là số nguyên 0–X`; seg Hoàn tiền/Không hoàn (`548-554`) + hình thức hoàn (`566-571`); gửi đúng `PassCancelInput` BE-027 (`262-265`); Alert cảnh báo "đã thu X — hủy sẽ ghi bút toán hoàn tiền" (`530-536`); nút thùng rác chỉ hiện với `active` (`435-437`), expired/suspended/cancelled ẩn (backend cũng từ chối). `api.ts:530-536` map `refund_amount/refund_method` đúng contract.
- **M1 (rule vào-còn-hạn-ra-free có giải thích không): FAIL ❌ (xem NEW-QA3)** — backend BE-027 đã chốt entry-rule (còn hạn lúc vào → miễn cả lượt) nhưng UI không có một dòng giải thích nào cho nhân viên (xem chi tiết NEW-QA3).
- **Receipt print CSS (ẩn đúng phần thừa không): PASS ✅** — dialog thu phí bung phiếu `.print-area` (vé/biển số/giờ ra/thực thu/thu ngân, `SessionsPage.tsx:553-561`), footer nút có `.no-print` (`562-565`), nút "In vé" gọi `window.print()` (`564`), không còn toast giả; `index.css:411-421` `@media print` ẩn toàn trang (`body * hidden`) chỉ hiện `.print-area`, ép chữ đen/nền trắng cho máy in nhiệt. Đúng pattern.
- **Các điểm còn lại (soi nhanh):** M4-UI (lý do persist + hiện lịch sử) PASS (`PassesPage.tsx:401-403,456-458` + hint `543,633`); M5-UI (nút "Bù vào ca" admin-only + dialog NV/ngày/ca/tiền đầu ca + validate tương lai) PASS (`AttendancePage.tsx:411-416,487-523`); H1-copy render từ settings PASS một nửa (copy lấy `fee_grace_minutes` từ `app-config`, `SessionsPage.tsx:134-138,165` — nhưng GIÁ TRỊ copy sai sau BE-027, xem NEW-QA2).

### Issue mới phát hiện (QA tĩnh)

- **NEW-QA1 [High] — Nút "Hủy" giữ chỗ hôm nay đấu nhầm kênh customer (staff bấm sẽ rớt "Không tìm thấy mã")** — File/dòng: `SessionsPage.tsx:68-79` (`handleCancelTodayRes` → `api.cancelReservation`) → `lib/api.ts:697-700` (`invoke('customer:reserve-cancel', {code})`, kênh mine-only `user_id = me.id`, BE-011); BE-027 §H4 chỉ thêm kênh đọc `reservations:today`, KHÔNG thêm kênh hủy cho staff. Kịch bản: khách quên mã → NV tìm thấy mã của khách trong card → bấm "Hủy" → backend lookup `code + user_id(NV)` → miss → toast "Không tìm thấy mã đặt chỗ của bạn", chỗ giữ không được giải phóng. Gợi ý: BE thêm `reservations:cancel {code}` (staff + flag `reservation`, sweep + trả spot về `available`, audit `cancelled_by`), FE chuyển `handleCancelTodayRes` sang kênh đó; tạm thời nếu chưa có BE thì ẩn nút "Hủy" ở card staff và ghi hint "ra quầy yêu cầu khách tự hủy / gọi admin".
- **NEW-QA2 [High] — Copy + preview phí FE-034 đã lỗi thời so với BE-027 H1 (backend miễn phí 0đ, frontend vẫn "tính 1 giờ")** — File/dòng: `lib/fee.ts:30-36` (`minutes <= grace → gross = hourlyRate, billedHours = 1`, label `≤ X phút — làm tròn 1 giờ`); `SessionsPage.tsx:130-138` comment "KHÔNG miễn phí" + `feeRuleText` `"≤X phút tính 1 giờ · từ Y giờ trở lên: áp giá ngày"`; header `fee.ts:1-3` còn rule line cũ. Trong khi BE-027 H1 đã đổi `fee-calculator.ts` thành `minutes <= grace → billedHours = 0, gross = 0` (verify 20p→0đ, 31p→1 giờ; `backend-summary.md:1052-1056`). Hậu quả: quầy báo khách "≤30p tính 1 giờ" nhưng `sessions:preview-fee` server trả 0đ → lệch copy, khách khiếu nại "báo một đằng thu một nẻo"; preview local (`previewFee`) lúc server lag còn hiện tiền sai. Gợi ý: đổi `previewFee` nhánh grace → `gross = 0, billedHours = 0`, label `"≤ X phút — miễn phí"`, `feeRuleText` → `"≤X phút miễn phí · từ Y giờ trở lên: áp giá ngày."`, cập nhật header `fee.ts` + comment `SessionsPage.tsx:132-133`; vẫn đọc grace từ settings như hiện tại.
- **NEW-QA3 [Medium] — Thiếu giải thích entry-rule M1 cho nhân viên (vé hết hạn giữa lượt vẫn free)** — File/dòng: vắng mặt — `SessionsPage.tsx:498-507` (serverFee `uses_monthly_pass` chỉ hiện "Vé tháng còn hiệu lực — 0đ"), `fee.ts:27-29` (preview local `isMonthlyPass → 0đ`), không chỗ nào nêu quy tắc BE-027 (`backend-summary.md:1047-1051`: gắn lúc check-in, còn hạn lúc vào → miễn cả lượt kể cả hết hạn lúc ra; `cancelled/suspended` → mất ưu đãi). Kịch bản: xe vào 23:30 bằng vé còn hạn → ra 00:05 vé hết hạn theo ngày → hóa đơn 0đ, khách sau hỏi "sao xe kia hết hạn vẫn free" NV không có căn cứ giải thích, dễ bị nghi "thu thiếu". Gợi ý: khi `uses_monthly_pass` (hoặc preview local vé tháng) thêm dòng hint 12px "Miễn cả lượt theo vé còn hạn lúc vào (dù hết hạn lúc ra). Vé bị hủy/khóa thì thu như thường." + tooltip cùng nội dung ở badge vé tháng.

### Verdict

- **FAIL ❌** — 2 High (NEW-QA1 wiring hủy giữ chỗ sai kênh; NEW-QA2 copy/preview phí trái backend miễn-phí-0đ) + 1 Medium (NEW-QA3 thiếu giải thích entry-rule M1). Các điểm hợp đồng H2/H3/H7/print/M4/M5 đạt.
- File cần sửa (gợi ý cho @leader → @frontend/@backend):
  - `src/renderer/lib/fee.ts` (NEW-QA2: nhánh grace → 0đ + label miễn phí + header).
  - `src/renderer/pages/SessionsPage.tsx` (NEW-QA2: `feeRuleText` + comment; NEW-QA1: chuyển hủy sang kênh staff mới hoặc tạm ẩn nút; NEW-QA3: hint entry-rule ở hóa đơn).
  - `src/renderer/lib/api.ts` (NEW-QA1: thêm `cancelTodayReservation` → kênh staff mới).
  - `src/main/ipc-handlers.ts` + `src/shared/types.ts` + `api-contract.md` (NEW-QA1: kênh `reservations:cancel` cho staff).
- Verification: `partially_verified` (QA tĩnh 100% file/dòng trên; chưa chạy Electron click-through: chưa bấm thật giữ-chỗ-hôm-nay/hủy/hoàn-tiền/bù-ca/in-giấy).

---

## QA2 — Phúc tra NEW-QA1/QA2/QA3 (nối DS-018, BE-028 + FE-035)

- Phạm vi: QA tĩnh trên code, KHÔNG viết code, KHÔNG chạy app. Đối chiếu `./specs/review-staff-flows.md` §QA (NEW-QA1/QA2/QA3) + `./specs/backend-summary.md` §BE-028 + `./specs/implementation-summary.md` §FE-035 với code thật: `src/shared/types.ts:898` (ApiMap), `src/renderer/lib/api.ts:712` (`cancelTodayReservation`), `SessionsPage.tsx` (`handleCancelTodayRes` + `feeRuleText` + receipt `.print-area`), `src/renderer/lib/fee.ts` (nhánh miễn phí), `src/renderer/lib/mockApi.ts` (mock khớp message BE), `src/renderer/index.css` (print).
- Phương pháp: `/impeccable critique` + `audit` + `clarify` + `harden` (tĩnh, không runtime).

### Kết quả từng mục

- **NEW-QA1 [High] — Nút "Hủy" giữ chỗ hôm nay qua kênh staff: PASS ✅** — `types.ts:898` ApiMap `reservations:cancel` tồn tại (BE-028 đã hợp nhất); `SessionsPage.tsx:73-84` `handleCancelTodayRes` gọi `cancelTodayReservation` cho cả backend + mock, không còn gọi kênh customer mine-only; mock `cancelTodayReservation` (`mockApi.ts:1277-1298`) guard `reservation` + sweep pending quá `expires_at` trước lookup + lookup theo code bất kỳ (không mine-only) + message khớp ý BE-028 (miss / completed "đã được dùng để check-in — không thể hủy" / expired "(quá 20 phút sau giờ kết thúc)" / cancelled "đã được hủy trước đó"). Lưu ý dọn dẹp (không trừ điểm, không chặn PASS): `api.ts:707-711` comment "shared chưa có entry ApiMap" đã SAI sau hợp nhất (entry có ở `types.ts:898`) + `cancelTodayReservation` (`api.ts:712-722`) vẫn gọi qua `rawBridge` ép kiểu `channel: string` thay vì `InvokeBridge` typed — chạy đúng nhưng mất type-safety; nhánh catch lỗi Việt thân thiện khi backend cũ thiếu kênh là defensive hợp lý, giữ lại.
- **NEW-QA2 [High] — Copy + preview phí miễn-phí-0đ khớp BE-027 H1: PASS ✅** — `fee.ts:32-36` nhánh `minutes <= grace` → `gross = 0, billedHours = 0`, label `"≤ X phút — miễn phí"`, header comment đã cập nhật rule mới; `SessionsPage.tsx:135-144` comment BE-027 H1 + `feeRuleText` `"≤X phút miễn phí · từ Y giờ trở lên: áp giá ngày."`, vẫn đọc grace/threshold từ settings; `mockApi.ts:764-769` preview mirror (`minutes <= grace → billed 0, gross 0`, grace từ `mockSettings`). Grep toàn `src/renderer`: không còn copy user-facing "tính 1 giờ" cho ≤grace (các hit còn lại là comment lịch sử "không tính 1 giờ như bản cũ" + ví dụ `ManagementConfig.tsx:264` cho 45 phút > grace nên tính 1 giờ là đúng).
- **NEW-QA3 [Medium] — Giải thích entry-rule M1 khi free-nhờ-vé: PASS ✅** — đủ 3 chỗ khi phiên đang free-nhờ-vé: preview server (`SessionsPage.tsx:507-511`, gate `uses_monthly_pass`, dòng 12px "Miễn cả lượt theo vé còn hạn lúc vào (dù hết hạn lúc ra). Vé bị hủy/khóa thì thu như thường."); preview local fallback (`:541-543`, gate `monthly_pass_id !== null`, cùng copy); hóa đơn in thật (`:576-578`, gate `receipt.session.monthly_pass_id !== null`, "Vào lúc vé còn hạn → miễn phí cả lượt ra."). Receipt `.print-area` (`:567`), footer nút `.no-print` (`:580`), nút "In vé" `window.print()` (`:582`), `index.css:411-421` `@media print` chỉ hiện `.print-area`, ép chữ đen/nền trắng — đúng pattern in thật, không còn toast giả.

### Verdict

- **PASS ✅** — cả 3 mục NEW-QA1/QA2/QA3 đạt. BE-028 + FE-035 đã đóng đúng các lỗi QA vòng trước. Việc còn lại là dọn dẹp không chặn: sửa stale comment `api.ts:707-711` + chuyển `cancelTodayReservation` sang `InvokeBridge` typed (entry đã có trong ApiMap).
- Verification: `partially_verified` (QA tĩnh 100% file/dòng trên; chưa chạy Electron click-through: chưa bấm thật Hủy giữ chỗ quầy / preview ≤grace 0đ / hóa đơn 0đ-nhờ-vé + in giấy).

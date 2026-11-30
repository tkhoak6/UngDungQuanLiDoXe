# Tổng kiểm giao diện Desktop + Mobile — Design Audit 02 (DS-015)

> Chuẩn bị nộp đồ án. Phạm vi: audit UI/UX, KHÔNG code. Tokens đối chiếu `DESIGN.md` §2–§10.
> Đọc trực tiếp: `DESIGN.md`, `specs/customer-area.md`, `specs/staff-area.md`,
> `specs/management-area.md`, `specs/mobile-app.md`, `specs/notifications.md` +
> code thật `src/renderer/pages/*.tsx`, `components/*.tsx`, `layout/AppShell.tsx`,
> `index.css`, `mobile/lib/screens/*.dart`, `mobile/lib/widgets/*.dart`.
> Quy ước severity: **High** = hội đồng thấy ngay / sai dữ liệu / chặn flow;
> **Medium** = sai token/a11y/copy rõ rệt; **Low** = polish, làm khi còn giờ.

## A. Desktop — Login (`src/renderer/pages/LoginPage.tsx`, `index.css`)

- **[Medium] A1 — Hint mật khẩu register mâu thuẫn validation.** `LoginPage.tsx:435`
  hint "Nên ≥8 ký tự, có số và chữ hoa." nhưng `validateRegister` (`:146-147`)
  chỉ bắt `≥6 ký tự`. Sửa: đổi hint thành "Mật khẩu phải ≥6 ký tự." cho khớp rule thật.
- **[Low] A2 — Căn giữa header login bằng CSS child-selector giòn.**
  `index.css:317-319` (`.login-card > div:first-child`, `h2:first-of-type + p`)
  vỡ nếu JSX thêm wrapper. Sửa: đặt class `.login-brandrow`/`.login-head` cho 3 khối và căn giữa theo class.
- **[Low] A3 — Nút "Đăng nhập ngay" trong lỗi SĐT (`LoginPage.tsx:400`) dùng**
  `btn-ghost btn-sm` ghi đè `height:auto; padding:0 4px` → target <24px.
  Sửa: bỏ inline style, giữ nguyên `btn-ghost btn-sm`.
- **[Low] A4 — Checkbox "Ghi nhớ…" bọc trong label `field-hint` 12px**
  (`LoginPage.tsx:337-345`). Sửa: nâng label lên 14px (đồng nhất `field > label`).

## B. Desktop — Guest / Sơ đồ (`GuestPage.tsx`, `index.css`)

- **[Medium] B1 — Typo ngay màn đầu tiên hội đồng mở.** `GuestPage.tsx:232`
  `{refreshing ? 'Đang mới…' : 'Làm mới'}`. Sửa: `'Đang làm mới…'`.
- **[Medium] B2 — Topbar Guest quá tải, tràn ở cửa sổ hẹp.**
  `GuestPage.tsx:213-237` nhồi 7 cụm (logo/title/tên/Đăng xuất/clock/hint/Làm mới/Kiosk)
  trong 1 flex không wrap; `topbar` (`index.css:161-165`) không có `flex-wrap`.
  Sửa: thêm `flex-wrap:wrap` + ẩn clock/hint 30s dưới 900px.
- **[Medium] B3 — Banner "Bãi đã đầy" chứa gợi ý bịa.**
  `GuestPage.tsx:298` "khu vực lân cận còn chỗ trong 15 phút tới" — không có
  dữ liệu nào chứng minh "15 phút". Sửa: thay bằng "Chọn khu còn chỗ bên dưới." kèm nút cuộn tới zone chips.
- **[Medium] B4 — Legend Dashboard thiếu 2 trạng thái so với Guest map.**
  `DashboardPage.tsx:112-117` chỉ có trống/đang đỗ/sắp hết/đầy; `GuestPage.tsx:315-320`
  có thêm đang-giữ + bảo trì. Vi phạm `DESIGN.md` §10.1 (legend bắt buộc, nhất quán).
  Sửa: copy đủ 6 mục legend Guest sang Dashboard.
- **[Medium] B5 — Ô slot là `div[role=gridcell][tabIndex]` nhưng không bấm được.**
  `GuestPage.tsx:329-341`: ô `available` focus được nhưng Enter/Space không làm gì
  (màn chỉ xem). Sửa: bỏ `tabIndex` ở ô read-only, chỉ giữ `aria-label` (+ giữ focus cho ô tương tác nếu sau này thêm action).
- **[Low] B6 — Chữ biển số trong slot 11px, dưới scale token.**
  `index.css:291` (`.slot` font-size 11px; scale tối thiểu 12).
  Sửa: nâng lên 12px (kiosk giữ 13px).
- **[Medium] B7 — E1 "Vé tháng sắp hết" deep-link về tab "Xe của tôi".**
  `GuestPage.tsx:80` (`passes → setTab('vehicles')`) trong khi tab ghi "Xe của tôi",
  copy thông báo lại nói "Vé". Sửa (1 trong 2): đổi tên tab thành "Xe & Vé của tôi",
  hoặc tách tab "Vé tháng" riêng theo `customer-area.md` P3 (xem thêm B8).
- **[High] B8 — Không có tab "Vé tháng" trong khi spec P3 yêu cầu.**
  `CUSTOMER_TABS` (`GuestPage.tsx:21-27`) chỉ có Sơ đồ/Xe/Lịch sử/Đặt chỗ/Hồ sơ —
  thiếu tab Vé tháng của `customer-area.md` §0.3/P3 (gồm Section A "Vé của tôi" +
  Section B "Đăng ký vé mới"). Nếu UI vé đang nhét trong tab Xe thì flow đăng ký/giá
  preview/gói radio cards khó thấy khi demo. Sửa: thêm tab "Vé tháng" thứ 6,
  chuyển Section A/B của P3 vào đó; E1 deep-link trỏ sang tab mới.

## C. Desktop — Check-in/out (`SessionsPage.tsx`)

- **[High] C1 — Tiêu đề receipt lộ từ ngữ nội bộ.** `SessionsPage.tsx:364`
  "Hóa đơn — fee preview (bắt buộc)". Sửa: "Hóa đơn — xem trước phí".
- **[Medium] C2 — Copy "Quy tắc tính phí" hard-code, lệch khi admin đổi cấu hình.**
  `SessionsPage.tsx:310` ghi cứng "≤30 phút… Qua đêm: áp giá ngày" trong khi
  `ManagementConfig` (M2) cho sửa grace/threshold. Sửa: render từ `ParkingSettings`
  (`fee_grace_minutes`/`fee_day_threshold_hours`) hoặc viết chung chung "Theo quy tắc giá của bãi".
- **[Low] C3 — Nút "Chuyển sang Check-out" là `<button>` style tay.**
  `SessionsPage.tsx:249-255` (underline, inherit font, không token).
  Sửa: dùng `btn btn-ghost btn-sm`.
- **[Low] C4 — Giảm giá không có ô "Lý do".** Check-out (`SessionsPage.tsx:346`)
  chỉ có số tiền giảm, không bắt buộc lý do khi >0 → khó đối soát ca.
  Sửa: thêm field "Lý do giảm giá" bắt buộc khi giảm >0.
- **[Low] C5 — `title` trên nút disabled (`SessionsPage.tsx:300`).**
  Nút disabled không hover/focus ổn định → tooltip vô hình với keyboard/SR.
  Sửa: bổ sung `aria-describedby` cạnh nút giải thích điều kiện.

## D. Desktop — Vé tháng (`PassesPage.tsx`)

- **[Medium] D1 — Giá gói hard-code.** `PassesPage.tsx:15`
  `BASE_MONTHLY = 300000`. Sửa: lấy giá preview từ zone/config đang chọn
  (cùng công thức staff §e / `customer-area.md` P3.2).
- Điểm tốt: badge "Chờ xác nhận" (Warning) đúng token §10.1; drawer Esc + trả focus đúng spec.

## E. Desktop — Đặt chỗ (`MyReservationsPage.tsx`)

- Không phát hiện lỗi hiển thị mới (quick chips 1–4h, qua đêm, countdown 30s đúng BE-019/FE-023).
- **[Low] E1 — Countdown tick 30s nhưng `expires_at` precision phút** có thể hiện
  "Hết hạn sau 0p" ~1 phút. Sửa: khi <1p hiện "Sắp hết hạn".

## F. Desktop — Chấm công (`AttendancePage.tsx` + `AppShell.tsx`)

- **[High] F1 — Topbar ghi cứng ca làm việc giả trên MỌI màn hình.**
  `AppShell.tsx:143-145` hiển thị "Ca sáng · 07:00–15:00" tĩnh, bất chấp ca cấu hình
  được (S3) và ca đêm. Hội đồng mở màn nào cũng thấy dòng này.
  Sửa: gọi `attendance:today` lấy ca hiện tại thật, fallback "Chưa vào ca"; không có dữ liệu thì ẩn hẳn.
- **[Low] F2 — Nút Đăng xuất trong sidebar-role (`AppShell.tsx:134`)**
  `paddingLeft:0`, text 13px sát lề. Sửa: giữ padding token 12px, font 14px.

## G. Desktop — Dashboard (`DashboardPage.tsx`)

- **[High] G1 — KPI "+12% so với hôm qua" là số bịa.** `DashboardPage.tsx:87`
  delta hard-code, không tính từ API. Màn hội đồng nhìn đầu tiên.
  Sửa: tính Δ thật từ `reports:revenue` 2 kỳ, chưa có API thì gỡ badge Δ.
- **[High] G2 — Chart "Doanh thu theo giờ" vẽ từ weights giả.**
  `DashboardPage.tsx:12,93` (`HOUR_WEIGHTS` tự đặt, comment thừa nhận "no hourly API").
  Biểu đồ trông như dữ liệu thật → mất uy tín khi bị hỏi.
  Sửa (1 trong 2): thêm caption "Phân bổ minh họa theo doanh thu hôm nay",
  hoặc ẩn chart tới khi có API theo giờ.
- **[Low] G3 — Sub-line "cập nhật 1 phút trước" tĩnh.** `DashboardPage.tsx:86`.
  Sửa: tính từ `lastUpdated` thật.
- **[Medium] G4 — `.kpi-grid` 4 cột cứng, không responsive.**
  `index.css:239` thiếu media query (chỉ `.two-col` có). Cửa sổ 1024–1279: 4 card bóp méo.
  Sửa: `@media (max-width:1023px){.kpi-grid{grid-template-columns:repeat(2,1fr)}}`.
- **[Low] G5 — Mọi bullet "Hoạt động gần đây" đều xanh lá.**
  `DashboardPage.tsx:170` (`●` success cho mọi action).
  Sửa: check-in = Primary, check-out/thu phí = Success, vé tháng = Secondary.

## H. Desktop — Quản lý (`ManagementPage.tsx`, `ManagementConfig*.tsx`, `ManagementSafety.tsx`)

- **[Medium] H1 — Nút "Đăng nhập lại" thực chất là Đăng xuất.**
  `ManagementPage.tsx:44-51` guard gọi `logout()` nhưng nhãn "Đăng nhập lại".
  Sửa: nhãn "Đăng xuất & đăng nhập lại".
- **[Low] H2 — Tabs Quản lý thiếu Home/End (GuestPage có).**
  `ManagementPage.tsx:77-83` chỉ xử lý ArrowLeft/Right.
  Sửa: copy handler `onTabKeyDown` của Guest (thêm Home/End).
- Chưa đọc sâu `ManagementReports` chart/export — đánh dấu partially (xem §M).

## I. Desktop — Thông báo (`NotifyBanner.tsx`, `NotifyRationaleDialog`)

- **[Medium] I1 — Copy "Chỉ 4 việc" nhưng chỉ liệt kê 3.**
  `NotifyBanner.tsx:101-107` (rationale: vé/giữ chỗ/ca) vs dòng "Chỉ 4 việc quan trọng".
  E3 bãi đầy là in-app only nên rationale đúng khi không liệt kê — sai ở con số.
  Sửa: "Chỉ 3 việc quan trọng…" (hoặc thêm dòng bãi đầy nếu muốn giữ số 4).
- **[Medium] I2 — Nút "Hướng dẫn bật" target quá nhỏ.**
  `NotifyBanner.tsx:36-43` (`padding:0; height:auto` → ~20px).
  Sửa: bỏ inline style, dùng `btn-ghost btn-sm` (≥32px, desktop pass 24px WCAG 2.5.8).
- Điểm tốt: `role="status"` (không giật SR), nút Đóng nhớ 7 ngày, link mở rộng đúng spec §5.2.

## J. Desktop — Quy ước chung (`index.css`, `ui.tsx`)

- **[Medium] J1 — `Field` sinh `id` từ label tiếng Việt.**
  `ui.tsx:33-34` (`field-${label}` chứa dấu cách/dấu tiếng Việt, dễ trùng).
  Sửa: slugify label (lowercase, bỏ dấu, `-` thay space) + hậu tố random khi trùng.
- **[Low] J2 — Skeleton `aria-label` không có `role`.**
  `ui.tsx:56-64` SR có thể bỏ qua nhãn "Đang tải".
  Sửa: thêm `role="status"` cho wrapper skeleton.
- **[Low] J3 — `.icon-btn` 32px sát nhau trong tables, `.btn-sm` 12px.**
  `index.css:93,198-203`. Desktop pass WCAG 24px nhưng nút kề nhau thiếu gap 8px.
  Sửa: thêm `gap:4-8px` cho cell chứa action; cân nhắc label 12→13px cho nút quan trọng.
- Điểm tốt: tokens gom 1 file (không hex lẻ — grep `#[0-9a-f]` trong `renderer/` trắng);
  focus-visible 2px Primary; dialog focus-trap + scroll-lock + trả focus;
  toast slice(-3)/4s; `prefers-reduced-motion` tắt animation.

## K. Mobile — Auth (`mobile/lib/screens/auth.dart`)

- **[Medium] K1 — Ô SĐT/username không tắt autocorrect.**
  `auth.dart:110-120,122-140`: `TextField` thiếu `autocorrect:false` +
  `enableSuggestions:false` → Gboard có thể sửa username/SĐT lúc gõ.
  Sửa: thêm 2 flag cho cả 2 ô (+ `textCapitalization.none` cho ô user).
- **[Low] K2 — Nhớ đăng nhập mobile default ON vs desktop default OFF.**
  `auth.dart:32` (MO-018, máy cá nhân) ngược desktop (máy quầy dùng chung).
  Đây là quyết định có chủ ý — **giữ nguyên**, chỉ ghi chú để hội đồng khỏi hỏi:
  đảm bảo slide thuyết trình nêu "mobile máy cá nhân / desktop máy quầy".
- Điểm tốt: TextButton bọc `SizedBox(height:48)` đủ 48dp; resume-fail banner 1 lần; server-settings ngay AppBar.

## L. Mobile — Customer 5 tabs (`map_screen.dart`, `customer_main.dart`, `customer_vehicles.dart`, `customer_profile.dart`, `customer_more.dart`)

- **[High] L1 — `SpotUiState` thiếu `reserved`, map render sai xe giữ chỗ.**
  `tokens.dart:63` enum chỉ free/occupied/maintenance trong khi repo đã có
  `status:'reserved'` (`customer_repo.dart:361,409`) và desktop đã có slot Warning.
  Sửa: thêm `reserved` → fill `warningTint`, border `warning`, label "đang giữ chỗ" + legend.
- **[Medium] L2 — Viền bảo trì màu đỏ gây hiểu nhầm.**
  `tokens.dart:79-87` (`maintenance → AppColors.danger`) trong khi đỏ = đầy/lỗi.
  Sửa: viền maintenance dùng xám `Color(0xFF9AA0AA)` + nền hatch (đồng nhất desktop).
- **[Medium] L3 — `highContrast` là nhánh chết.**
  `tokens.dart:70-71` cả 2 nhánh trả cùng `successTint` → toggle "Tương phản cao" không đổi gì.
  Sửa: nhánh highContrast trả fill đậm hơn/viền 2dp.
- **[Medium] L4 — Map refetch mỗi rebuild, không dùng RetainedFuture.**
  `map_screen.dart:94` (`future: repo.zones()` tạo mới mỗi build) trong khi
  `customer_vehicles.dart`/`staff_ops.dart` đã chốt pattern RetainedFuture (MO-013)
  để tránh nháy/mất focus. Sửa: bọc zones/avail bằng `RetainedFuture` + nút refresh tường minh.
- **[Medium] L5 — State logged-out không có CTA.**
  `customer_vehicles.dart:52-54` chỉ text "Đăng nhập để xem xe."
  Sửa: thêm `PrimaryButton('Đăng nhập')` → `/login` (pattern empty-state mobile-app §5).
- Điểm tốt: lifecycle pause timer khi background; AppBar 56dp; PlateField + ANPR 48dp;
  SegmentedButton Xe/Lịch sử; countdown `aria-live off` + text tĩnh.

## M. Mobile — Staff 4 tabs (`staff_ops.dart`, `staff_attendance.dart`, + checkout/QR)

- **[Medium] M1 — Chưa xác minh CTA sticky + prefill tiền đầu ca.**
  `staff_ops.dart` mới đọc tới dòng 150 (CTA sticky-bottom chưa thấy);
  `staff_attendance.dart` `_opening` khởi tạo `'0'` (`:28`) — spec S3 yêu cầu prefill
  từ `closing_cash` ca trước. Sửa: kiểm tra 2 điểm này, prefill closing→opening kèm note "Két bàn giao".
- **[Low] M2 — `ColorScheme.fromSeed(seedColor: primary)`.**
  `app.dart:364,398` sinh cả bảng màu Material không khớp tokens (switch/progress/snackbar
  có thể lọt hue lạ). Sửa: override `colorScheme` từ tokens hoặc fix từng component theme.
- **[Low] M3 — Font Plus Jakarta Sans / JetBrains Mono chưa xác minh bundle.**
  `tokens.dart:40-60` khai báo nhưng nếu thiếu trong `pubspec.yaml` + file font thì
  máy chấm offline rớt về Roboto/monospace hệ thống. Sửa: kiểm tra `flutter pub get`
  + mở app chế độ máy bay đối chiếu 2 font.
- Điểm tốt: QR success sheet + haptic; offline strip + queue count; quota/deep-link
  `?code=` cho reservations; `resolvePerm` ẩn field mã đặt chỗ đúng S4.

## N. Mobile — ANPR sheet + QR scan (`anpr_sheet.dart`, `qr_scanner_sheet.dart`)

- **[Low] N1 — `showModalBottomSheet` thiếu `useSafeArea`.**
  `anpr_sheet.dart:19-29` + QR sheet tương tự: đáy sheet có thể chạm gesture-bar
  máy tai thỏ. Sửa: thêm `useSafeArea:true`.
- Điểm tốt (giữ nguyên): rationale app-dialog trước system prompt; từ chối 1 lần →
  về nhập tay (không loop); vĩnh viễn → nút Mở Cài đặt; ảnh tạm xóa trong `finally`;
  QR timeout 30s + haptic + đóng camera ngay; `kIsWeb` unsupported.

## O. Mobile — Tokens & widgets (`tokens.dart`, `ui.dart`, `qr_views.dart`, `plate_field.dart`)

- **[High] O1 — `AppBadge.danger` dùng đỏ tươi làm chữ trên nền nhạt.**
  `ui.dart:27-28` (text `#DC2626` trên `dangerTint`) contrast ~4.0:1 < 4.5:1,
  desktop đã có `danger-strong #B91C1C` cho đúng việc này (`index.css:18`).
  Sửa: thêm `AppColors.dangerText = Color(0xFFB91C1C)` + dùng cho `AppBadge.danger`
  (mirror `successText`/`warningText` sẵn có).
- **[Low] O2 — `Colors.white` trong `qr_views.dart:38,44,108,114,163,169`.**
  QR cần nền trắng để quét — **giữ nguyên** (functional, không phải token drift).
- Điểm tốt: badge luôn có text; `PrimaryButton` min 48dp + spinner `onPrimary`;
  `PlateText` uppercase + softWrap; skeleton `liveRegion` + label; money mono tabular.

## P. Top 5 ưu tiên trước giờ nộp (lý do: hội đồng nhìn thấy đầu tiên)

1. **G1 + G2 — Dashboard số bịa (+12% & chart weights giả).** Màn mở đầu demo;
   bị hỏi "12% tính sao?" là mất điểm uy tín ngay. Tính Δ thật hoặc gỡ.
2. **F1 — Topbar "Ca sáng · 07:00–15:00" giả trên mọi màn.** Dòng chữ sai hiện diện
   100% thời gian demo desktop. Lấy ca thật từ `attendance:today` hoặc ẩn.
3. **B1 + A1 — Typo/copy mâu thuẫn ở 2 màn đầu (Guest "Đang mới…", Register hint ≥8 vs rule ≥6).**
   Hội đồng đọc từng chữ màn login/guest. Sửa 2 dòng, 5 phút.
4. **L1 + O1 — Mobile: map thiếu trạng thái reserved + badge danger contrast.**
   Demo đặt chỗ → mở map không thấy ô "đang giữ" là lỗi nghiệp vụ visible;
   contrast là câu hỏi a11y tủ của hội đồng.
5. **B8 — Thiếu tab "Vé tháng" / E1 deep-link lạc sang "Xe của tôi".**
   Luồng vé tháng (P3, nguồn doanh thu) không có nhà riêng → demo đăng ký vé lúng túng.

## Q. Điểm tốt — giữ nguyên, cấm sửa lan man

1. Token 1 file (`index.css` :root / `tokens.dart`): grep hex lẻ trong `renderer/` trắng tinh.
2. Dialog/drawer: focus-trap + scroll-lock + trả focus đầy đủ cả 2 nền tảng.
3. Permission flows (camera/thông báo): rationale Việt trước system prompt, không loop, fallback nhập tay/banner.
4. Dirty-guard (Profile, ManagementConfig), confirm hủy 2 nút, toast queue max 3/4s.
5. ANPR: ảnh tạm xóa `finally`, không upload, OCR thô cho sửa tay, `kIsWeb` fallback.
6. Mobile offline-first: strip + queue count + nút "Đồng bộ ngay", staff vẫn check-in được.
7. Mono cho biển số/mã/tiền/timestamp + tabular figures; badge luôn có text, không màu-only.
8. Countdown/quota/deep-link (`?code=`, `pass_code` highlight param) đã đi dây đúng spec E1–E4.
9. `prefers-reduced-motion` + nút Kiosk tương phản cao ở Guest.
10. Remember-me ON (mobile) / OFF (desktop) là quyết định có chủ ý theo thiết bị — đừng "thống nhất" cho đẹp.

## Verification

- Desktop: Login ✅ / Guest ✅ / Check-in-out ✅ / Passes ⚠️ (đọc 120 dòng đầu + grep toàn file) /
  Reservations ⚠️ (đọc sâu form + states, countdown/list pattern) / Attendance ✅ (page + shell) /
  Management ⚠️ (page + guard + tabs; chart/export `ManagementReports` chưa đọc sâu) /
  NotifyBanner ✅.
- Mobile: auth ✅ / map ✅ / customer tabs ⚠️ (vehicles/reservations/attendance đọc sâu;
  profile/more + nửa sau staff checkout + QR options chưa đọc hết) / staff tabs ⚠️ (check-in nửa đầu,
  attendance nửa đầu + prefill chưa xác minh) / ANPR ✅ / QR ✅ (flow quyền + timeout + detect) /
  tokens + widgets ✅.
- Mỗi finding có severity + file + dòng + cách sửa 1 câu. Thống kê:
  **High 7** (B8, C1, F1, G1, G2, L1, O1), **Medium 20**
  (A1, B1, B2, B3, B4, B5, B7, C2, D1, G4, H1, I1, I2, J1, K1, L2, L3, L4, L5, M1),
  **Low 19** (A2, A3, A4, B6, C3, C4, C5, E1, F2, G3, G5, H2, J2, J3, K2, M2, M3, N1, O2).
- **Status: partially_verified** — đủ 2 nền tảng + severity cho mọi finding đã nêu;
  partial vì `PassesPage` (nửa sau), `ManagementReports` (chart/export),
  `staff_ops` (nửa sau checkout), mobile register/profile/more chỉ đọc mẫu —
  frontend đối chiếu dòng chính xác khi sửa nếu code đã đổi sau audit.

## R. QA nghiệm thu FE-030 + MO-019 (DS-016, Phase 3 — đối chiếu code trực tiếp, KHÔNG chạy app)

> Phạm vi: đọc code thật `src/renderer/**` (FE-030) + `mobile/lib/**` (MO-019),
> đối chiếu từng finding §A–§Q. Medium/Low kiểm theo nhóm (抽查 = kiểm mẫu đọc code).
> Lệnh critique/audit/polish thuộc về bước chạy tay của designer — ở đây chỉ QA tĩnh.

### R1. High — 7/7 PASS ✅

- **B8 + B7 PASS** — `GuestPage.tsx:23,28` có tab `passes` "Vé tháng" thứ 6;
  `MyPassesPage.tsx` đủ Section A (table mine-only qua `myPasses()` → IPC
  `customer:passes` có sẵn, `data-pass-code` highlight `:84,167`) + Section B
  (list xe + `BuyPassDialog` `:197-233`); deep-link E1 trỏ `setTab('passes')`
  (`:82-87`), truyền `highlightPassCode` (`:279-281`).
- **C1 PASS** — `SessionsPage.tsx:395` đã là "Hóa đơn — xem trước phí".
- **F1 PASS** — `AppShell.tsx:80-99` fetch `attendance:today`, đang trực hiện
  "Tên ca · giờ", chưa vào ca hiện "Chưa vào ca", lỗi/không role staff-admin
  (customer/guest) giữ `null` → ẩn hẳn (`:166-170`).
- **G1 PASS** — `DashboardPage.tsx:58-79` tính Δ thật từ `revenue(today)` vs
  `revenue(yesterday)`; fail (staff bị chặn admin-only) hoặc hôm qua = 0 →
  `null` → badge trung tính "Hôm nay" (`:131`), không bịa %.
- **G2 PASS** — giữ chart + caption "Phân bổ minh họa… chưa có số liệu từng giờ"
  (`:203-205`), `aria-label` + table `sr-only` có caption (`:197,206-213`).
- **L1 PASS** — `tokens.dart:70,82-83,97-98,111-112` có `reserved`
  (fill warningTint, viền warning, semantic "đang giữ chỗ");
  `map_screen.dart:321-324` map status `reserved` (không rớt free), legend
  "Đang giữ chỗ" (`:285-287`), tap ô reserved mở sheet giải thích.
- **O1 PASS** — `tokens.dart:27` `dangerText = 0xFFB91C1C`;
  `ui.dart:27-33` `AppBadge.danger` dùng `dangerText` trên tint (mirror success/warning).

### R2. Medium — 20/20 PASS ✅ (kiểm mẫu theo nhóm)

- Copy/typo (A1, B1, B3, C1-phụ, H1, I1): A1 hint "Mật khẩu phải ≥6 ký tự."
  (`LoginPage.tsx:436`, khớp rule `:147`); B1 "Đang làm mới…"
  (`GuestPage.tsx:238`); B3 bỏ "15 phút", copy mới + nút cuộn tới
  `#guest-zone-chips` (`:308-312`); H1 "Đăng xuất & đăng nhập lại" đủ 14 chỗ
  (Management + Attendance + 8 guard/forbidden + Users); I1 "Chỉ 3 việc"
  (`NotifyBanner.tsx:68,107`).
- Layout/responsive (B2, G4): B2 `.guest-topbar{flex-wrap:wrap}` + ẩn
  clock/hint dưới 900px (`index.css:169-175`); G4 `.kpi-grid` 2 cột ≤1023px
  (`index.css:251`).
- Legend/a11y (B4, B5, I2, J1): B4 Dashboard đủ 6 mục (thêm đang-giữ + bảo trì,
  `DashboardPage.tsx:156-163`); B5 bỏ `tabIndex` ô read-only, giữ `aria-label`
  (`GuestPage.tsx:347-356`); I2 nút "Hướng dẫn bật" dùng `btn-ghost btn-sm`,
  không inline style (`NotifyBanner.tsx:38-42`); J1 slugify + `useId`
  (`ui.tsx:33-47`).
- Data thật (C2, D1): C2 copy phí từ `ParkingSettings`
  (`SessionsPage.tsx:87-92,111-120`), fallback "Theo quy tắc giá của bãi.";
  D1 bỏ `BASE_MONTHLY`, giá = `price_per_day × 30` theo zone + dòng ghi nguồn
  (`PassesPage.tsx:15-17,163,461`).
- Mobile (K1, L2, L3, L4, L5, M1): K1 `autocorrect:false` + `enableSuggestions:false`
  cả 4 ô (`auth.dart:114-117,130-132,289-291,303-305`) + `textCapitalization.none`
  ô user; L2 `maintenance = 0xFF9AA0AA` + hatch (`map_screen.dart:360-363`) +
  legend xám; L3 highContrast hết nhánh chết (fill đậm/viền 2dp,
  `tokens.dart:78-88`, `map_screen.dart:351`); L4 `RetainedFuture` ở map
  (`:33-35`) + customer_main/more/vehicles + refresh tường minh;
  L5 logged-out có `PrimaryButton('Đăng nhập') → /login`
  (`customer_vehicles.dart:53-62`); M1 `lastClosingCash` (`staff_repo.dart:147`) +
  prefill 1 lần không ghi đè user + note "Két bàn giao" (`staff_attendance.dart:142-178`).

### R3. Low — 18/18 PASS + M3 chốt quyết định ✅ (kiểm mẫu theo nhóm)

- PASS: A2 (class `login-brandrow`/`login-head`), A3 (bỏ inline style nút
  "Đăng nhập ngay", `LoginPage.tsx:401`), A4 (nhãn remember 14px, `:338`),
  B6 (`.slot` 12px qua `--scale-12`, `index.css:303`), C3
  (`btn-ghost btn-sm`, `SessionsPage.tsx:271`), C5 (`aria-describedby`
  `#ci-ready-hint`, `:322-323`), E1 (`mins<1` → "Sắp hết hạn",
  `MyReservationsPage.tsx:565-570`), F2 (font 14px, giữ padding token,
  `AppShell.tsx:157`), G3 (`loadedAt` thật, `DashboardPage.tsx:96-100`),
  G5 (dot theo action, `:221-225`), H2 (Home/End, `ManagementPage.tsx:78-86`),
  J2 (`role="status"`, `ui.tsx:70-72`), J3 (`.row-actions` gap 8px/btn-sm 13px,
  dùng ở PassesPage), K2 + O2 giữ nguyên theo quyết định (ghi chú slide:
  mobile máy cá nhân / desktop máy quầy; nền trắng QR là functional),
  M2 (`colorScheme.copyWith` từ tokens, `app.dart:366-372,406-409` —
  các role còn lại vẫn seed-derived, không lọt hue lạ ở switch/progress/snackbar),
  N1 (`useSafeArea:true` cả 3 sheet: `ui.dart:301`, `anpr_sheet.dart:23`,
  `staff_ops.dart:303`).
- **C4 PASS (UI) + follow-up BE đã biết** — field "Lý do giảm giá" bắt buộc khi
  giảm >0 (`SessionsPage.tsx:226-229,369-377`); IPC `sessions:check-out` hiện
  không có field reason nên mới gate ở UI (đúng như summary FE-030 đã ghi;
  BE bổ sung song song).
- **M3 QUYẾT ĐỊNH: dùng font hệ thống, KHÔNG bundle font** — xác minh:
  `mobile/pubspec.yaml` không có `fonts:`, không thư mục fonts/assets;
  code chỉ reference `'JetBrains Mono'` đúng 1 chỗ (`tokens.dart:59`) và đã có
  `fontFamilyFallback: ['monospace']` + tabularFigures; **không chỗ nào
  reference Plus Jakarta Sans**. Trên máy chấm offline chữ rớt về
  Roboto/monospace hệ thống — chấp nhận được, không rủi ro license.
  Cleanup đề xuất cho MO-020 (1 dòng, không chặn PASS): xóa
  `fontFamily: 'JetBrains Mono'` giữ lại fallback, hoặc ghi chú DESIGN.md §9
  "mobile dùng font hệ thống".

### R4. Issue mới phát sinh — 1 (Medium)

- **[Medium] R-NEW1 — `MyPassesPage.pushToast` gán sai field, toast tab mới hiện rỗng.**
  `MyPassesPage.tsx:53-55`: `setToasts((t) => [...t.slice(-2), { id, tone: text }])` —
  gán `text` (string) vào `tone`, thiếu `text`; `Toasts` render `{t.text}`
  (`ui.tsx:167-172`) → toast rỗng + sai tone. Khả năng `tsc` cũng phải báo
  (`string` ≠ `'success'|'danger'`) — mâu thuẫn "tsc pass" trong summary FE-030,
  cần chạy lại typecheck khi sửa. Sửa 1 dòng: `{ id, tone, text }`.

### R5. Verdict tổng: PASS ✅ (có điều kiện 1 fix)

- High 7/7 PASS · Medium 20/20 PASS · Low 18/18 PASS + M3 đã chốt.
- Điều kiện duy nhất trước giờ nộp: sửa **R-NEW1** (`MyPassesPage.tsx:54`
  `{ id, tone: text }` → `{ id, tone, text }`) + chạy lại `npx tsc --noEmit`
  trong FE-031. C4-persist (field reason ở IPC/BE) là việc BE song song,
  không chặn demo.
- **Status: verified** (static-only: đọc code trực tiếp, không chạy app theo contract).

### Files cần sửa cho FE-031/MO-020 (tóm tắt cho @leader)

1. `src/renderer/pages/MyPassesPage.tsx:54` — R-NEW1 (Medium): `{ id, tone: text }` → `{ id, tone, text }`.
2. `mobile/lib/core/tokens.dart:59` — M3 cleanup (Low, optional): xóa `fontFamily: 'JetBrains Mono'`, giữ `fontFamilyFallback` + tabular; hoặc ghi chú font hệ thống vào DESIGN.md §9.

# MO-004 — Web DB + build hoàn chỉnh (implementation summary)
## Vấn đề
Guest map trên web (`/#/map`) hiện banner đỏ "Không tải được sơ đồ." + grid trống.
Nguyên nhân: `sqflite` (plugin native) KHÔNG hỗ trợ web → `AppDb.db` ném lỗi
ngay `getDatabasesPath()`/`openDatabase` → `ParkingRepo.zones()` fail.

## Cách sửa (đã chọn)
**Chuẩn theo upstream `sqflite_common_ffi_web` v1.2.2** — KHÔNG fallback
in-memory seed riêng (giữ 1 code path SQLite duy nhất, seed zones A/B/C +
spots demo + poll 30s giữ nguyên):

1. `pubspec.yaml`: thêm `sqflite_common_ffi_web: ^1.2.2` (mobile giữ
   nguyên plugin `sqflite`).
2. Mới `lib/db/db_factory_init_web.dart`: `databaseFactory =
   databaseFactoryFfiWeb` (SQLite/WASM trong SharedWorker, lưu IndexedDB,
   cross-tab safe).
3. Mới `lib/db/db_factory_init_stub.dart`: no-op cho mobile/desktop/VM.
4. Sửa `lib/db/app_db.dart`: conditional import
   `db_factory_init_stub.dart if (dart.library.js_interop)
   db_factory_init_web.dart` + gọi `await initDatabaseFactory()` 1 lần
   trong getter `db` trước mọi `openDatabase`. Không đụng màn nào,
   không đụng Electron, poll 30s trong `map_screen.dart` giữ nguyên.
5. Chạy `dart run sqflite_common_ffi_web:setup` → sinh
   `web/sqlite3.wasm` (748 KB) + `web/sqflite_sw.js` (268 KB); tool tự
   thêm `web/**` vào `analysis_options.yaml` excludes.

## Lưu ý vận hành web
- IndexedDB tính theo origin (port): giữ cố định `--web-port` khi dev
  (vd `flutter run -d chrome --web-port 8099`), đổi port = DB trống mới.
- Thiếu 2 file `web/sqlite3.wasm` / `web/sqflite_sw.js` khi deploy →
  lỗi worker đầu tiên trong console. 2 file đã có trong `web/`.
- `singleInstance: false` không hỗ trợ DB persistent trên web (giữ mặc
  định `true` — code hiện tại đã đúng).

## Verification
- `flutter analyze`: **No issues found** (0 errors/warnings/infos)
- `flutter test`: **14/14 passed** (fee, validators, widget)
- `flutter build web --release`: **√ Built build\web** — `main.dart.js`
  (3.1 MB), `sqlite3.wasm` + `sqflite_sw.js` đã copy vào `build/web`;
  release mode nên mất banner DEBUG
- `flutter build apk --debug`: **BỎ QUA — không có Android SDK**
  (không ANDROID_HOME/SDK trên máy, không cài thêm theo scope)

---

# FE-022 — Màn cấu hình server (nối BE-017)

## Section "Máy chủ PocketBase" (tab Cấu hình, sau card Giá theo khu)

- File mới `src/renderer/pages/ManagementConfigServer.tsx` (~200 dòng):
  badge Trạng thái (Online success / Local warning + lý do Việt: chưa cấu
  hình URL / chưa cấu hình mã bãi / mất kết nối) — lấy từ `pb:status`
  lúc mount; ô URL server (default `DEFAULT_PB_URL` từ `lib/management`,
  placeholder hiển thị URL mặc định, để trống = local-only); ô Parking lot
  ID (mono + nút "Copy hướng dẫn lấy ID": `navigator.clipboard` copy text
  "Collections → parking_lots → copy id", toast xác nhận) + hint inline;
  nút Kiểm tra (gọi `pb:test` với URL đang gõ — override tạm, KHÔNG lưu —
  hiện latency `180ms` / "Không kết nối được"); nút Lưu máy chủ (qua
  `app-config:set {pb_url, pb_parking_lot}`, validate client URL http(s) +
  lot `[A-Za-z0-9_-]{1,100}`, map `fields` server thành inline error).
- Thiếu lot → banner Warning (không chặn): "app vẫn chạy local-only, xin ID
  từ system_admin". Sau lưu → refresh badge local (không đoán online).
- `ManagementConfig.tsx`: thêm state `pbUrl/pbLot` (cache → server),
  render section; dirty-guard tab hiện có tự bao phủ (via `onDirty`).

## Types + adapter + mock (mirror `src/shared/types.ts`, BE-016/017)

- `renderer/types.ts`: `ParkingSettings` + `pb_url/pb_parking_lot`;
  `AppConfigSetInput` nhận 2 key; mới `PbMode/PbStatus/PbTestInput/PbTestResult`.
- `lib/api.ts`: `RendererApi.pbStatus()/testPbConnection(url?)` + impl
  backend (`pb:status` guard none, `pb:test` admin-only).
- `lib/management.ts`: `DEFAULT_PB_URL` export + `DEFAULT_SETTINGS` đủ 2 key
  (cache cũ thiếu key → merge defaults, không vỡ).
- `lib/mockApi.ts`: `mockSettings` đủ 2 key; `setAppConfig` validate mirror
  backend (URL http(s)+dot ≤500, strip slash, rỗng→null; lot regex,
  rỗng→null); mock `pbStatus` (luôn local-only, browser dev không ping được)
  + `testPbConnection` (validate định dạng, reachable demo latency 180ms).

## States / a11y

- Loading: badge "Đang kiểm tra…" + skeleton; error: toast danger, giữ form;
  empty (= chưa cấu hình): banner hướng dẫn, không chặn local.
- `<section aria-labelledby>`, `<label>` đầy đủ, hint/error qua
  `aria-describedby`, kết quả test `role="status"`, nút `aria-busy`.

## Verification

- `npx tsc --noEmit` → **pass**. Không `console.log`. Không đụng main/DB.
- Chưa chạy: click-through GUI (Electron/vite) — cần reviewer QA tay.

---

# FE-023 — Đặt nhanh 1 chạm (sửa form P4 desktop)

## Vấn đề (screenshot user 21:09)

Form cũ bắt nhập tay Từ/Đến giờ trong khung 06:00–22:00 — tối muộn gần như
không đặt được, sai là báo đỏ. Khó dùng.

## Cách sửa (chỉ `src/renderer/pages/MyReservationsPage.tsx`, KHÔNG đụng main/DB/IPC)

- Mode mặc định **"Đặt nhanh"** (`quick=true`): Khu vực (select như cũ) +
  Biển số (prefill xe đầu tiên từ `customer:vehicles`; >1 xe → dropdown +
  option "Biển số khác…" mở ô nhập tay) + chips Thời lượng **1h/2h/3h/4h**
  (default 2h) + dòng read-only "Bắt đầu: ngay bây giờ (HH:MM) → kết thúc
  dự kiến HH:MM (X giờ)" + nút **"Giữ chỗ ngay"**. Không có ô nhập giờ.
- Giờ bắt đầu = now (chốt lúc bấm nút), kết thúc = now + duration, kẹp
  `22:00`: vượt → **tự rút vừa khung** + note vàng
  "Đã rút còn X phút vì bãi đóng cửa 22:00." (vẫn Giữ chỗ được, không báo đỏ).
- Hết room (< 30p tới 22:00, tức từ 21:30, hoặc ngoài 06:00–22:00) → note đỏ
  "Hôm nay bãi sắp đóng cửa, quay lại sáng mai nhé." + **disable nút**
  (không cho submit rồi mới lỗi).
- Link **"Chỉnh giờ chi tiết"** (btn-ghost, `.link` không tồn tại trong
  index.css) mở form Từ/Đến cũ — validate cũ giữ nguyên (`handleReserve`
  không đổi). Link "Về đặt nhanh" để quay lại.
- Giữ nguyên: quota 2 (chặn mềm + banner), countdown "Hết hạn sau Np" tick
  30s, Hủy + Dialog xác nhận, poll 60s, My reservations list, success card
  + Copy mã. `refill` ("Đặt lại") mở mode chi tiết với giờ của vé cũ.
- Hằng số khung giờ: `OPEN_MIN=360`, `CLOSE_MIN=1320`, `MIN_KEEP_MIN=30`
  (local trong file, không phát minh field IPC mới).

## States / a11y

- Loading/error/empty của list giữ nguyên. Note vàng `role="status"`,
  note đỏ `role="alert"` (qua `Alert`). Chips `aria-pressed`, group có
  `aria-labelledby`. Dòng giờ dự kiến `aria-live="polite"`. Nút disable khi
  `busy || quickTooLate`.

## Verification

- `npx tsc --noEmit` → **pass** (EXIT:0). Không `console.log`.
- `npm run build:renderer` (vite) → **built in 8.53s**, không restart app.
- Logic đã self-review theo hợp đồng: 21:09 đặt 2h → end kẹp 22:00
  (rút còn 51p + note vàng, vẫn Giữ chỗ được); ≥21:30 → disable + note đỏ;
  giờ hành chính → đặt thẳng không note (validate server giữ nguyên chốt).
- Chưa chạy: click-through GUI thật (Electron/vite) — cần designer QA tay.
# FE-024 — Desktop đặt chỗ 24/24 (nối BE-019 + FE-023)
## Thay đổi (chỉ `src/renderer/*`, KHÔNG đụng main/DB/mobile)

- `pages/MyReservationsPage.tsx`:
  - XÓA `OPEN_MIN/CLOSE_MIN/MIN_KEEP_MIN`, `quickTooLate/quickTrimmed/
    quickEffective/quickEndMin`, note "bãi đóng cửa 22:00", note đỏ "quay lại
    sáng mai", `min/max 06:00–22:00` trên 2 ô `time`, mọi message chứa
    `06:00–22:00`.
  - Quick mode: `start = now` (chốt lúc bấm nút), `end = now + duration`
    (helper `addMinutesHHMM` tràn qua 0h) — KHÔNG clamp, KHÔNG disable theo
    giờ; nút disable chỉ khi `busy`. Dòng dự kiến hiện
    `Bắt đầu … → kết thúc … (X giờ)` + `(qua đêm)` khi tràn ngày.
    Chips 1h/2h/3h/4h giữ nguyên (server cho 15p–4h nhưng chips đủ dùng).
  - Detail mode: nhập tay mọi giờ, `end <= start` = qua đêm
    (`isOvernight`/`durationMin` helpers, ngày picker = ngày bắt đầu);
    validate mới — trùng giờ → `"Giờ kết thúc phải sau giờ bắt đầu."`;
    duration ngoài 15p–4h → `"Mỗi lượt giữ chỗ từ 15 phút đến 4 giờ."`;
    quá khứ >15p giữ nguyên. Hint live dưới 2 ô giờ:
    `Qua đêm: 23:00 hôm nay → 01:00 hôm sau (2 giờ).`
  - Countdown/hết hạn theo `expires_at` server (giờ kết thúc +20p, có thể
    sang hôm sau) — logic `minutesToExpiry` giữ nguyên, đã đúng cả qua đêm.
  - Success card + từng row hiện `(qua đêm)` khi `end <= start`; success ghi
    `Tự hủy lúc HH:MM (20 phút sau giờ kết thúc)` lấy từ `expires_at`.
  - Subtitle `Giữ chỗ 24/24`, hint ngày
    `khung qua đêm (VD 23:00→01:00) tính sang hôm sau`, EmptyState bỏ chữ
    "trong hôm nay". `refill` ("Đặt lại") vẫn mở detail với giờ vé cũ.
- `types.ts`: comment `Reservation` đồng bộ BE-019 (24/24, qua đêm,
  `expires_at` = kết thúc +20p).
- `lib/mockApi.ts` (`reserve`): mirror BE-019 — bỏ check 06–22, `start===end`
  lỗi, duration qua đêm (+24h) 15p–4h, `expires_at` = end +20p với **ngày**
  tràn đúng (`expDay` từ `Date`, không còn hardcode `day`).

## States / a11y

- Loading/error/empty, quota 2, Dialog hủy, poll 60s, tick 30s giữ nguyên.
- Hint qua đêm `field-hint` + `aria-describedby`; lỗi validate `field-error`
  `id="rsv-time-err"`; chips `aria-pressed`; giờ dự kiến `aria-live="polite"`.

## Verification

- `npx tsc --noEmit` → **pass** (EXIT:0). Không `console.log`.
- `npm run build:renderer` (vite) → **built in 11.47s**, không restart app.
- Logic overnight verify bằng node: `23:00 + 120p = 01:00`,
  `durationMin(23:00→01:00) = 120`, `isOvernight = true` → đặt được,
  countdown theo `expires_at` 01:20 hôm sau.
- Chưa chạy: click-through GUI thật + runtime qua đêm cần DB đã
  migration-008 (BE-019 note: DB cũ CHECK cũ vẫn chặn INSERT qua đêm —
  chờ @database).

---

# FE-025 — Desktop notify UI (nối BE-021, spec notifications.md DS-014 V1)

## Đấu dây renderer với scheduler có sẵn (chỉ `src/renderer/*`, KHÔNG main/DB/FCM)

- Mới `src/renderer/lib/notify.ts` (~120 dòng): `subscribeNotifyDeepLink(cb)`
  (thử bridge mở rộng `window.api.onNotifyDeepLink` + window CustomEvent cùng
  kênh `notify:deep-link` — mock `testNotify({sample})` dispatch event này nên
  QA click-through được ngay trên bản web/vite), `dispatchNotifyDeepLink`,
  `notifyPermission/requestNotifyPermission` (chỉ gọi SAU rationale), rationale
  §5.1 (`shouldShowNotifyRationale` — permission default + tối đa 2 lần),
  banner §5.2 (`shouldShowFallbackBanner/dismiss` — nhớ 7 ngày), `FALLBACK_COPY`.
- Mới `src/renderer/components/NotifyBanner.tsx`: `NotifyFallbackBanner`
  (`role="status"` Warning strip + "Hướng dẫn bật" Settings→System→Notifications
  + "Để sau 7 ngày") và `NotifyRationaleDialog` (bullets 3 dòng + [Để sau] /
  [Bật thông báo], focus-trap/Esc qua `Dialog` có sẵn).
- `types.ts`: mirror `NotifyEvent/Tab/DeepLink/FireMode/FireItem/TestInput/Output`
  từ `src/shared/types.ts` (ApiMap `notify:test`). `lib/api.ts` +
  `lib/mockApi.ts`: `testNotify(sample?)` — mock dry-run trả 4 item demo
  (E1 MT-2026-0001, E2 R-code, E3 khu A, E4 att 101) + dispatch CustomEvent khi
  có sample để App điều hướng + highlight như click Toast thật.
- `App.tsx`: subscribe 1 lần → map tab (passes→Vé tháng, attendance→Chấm công,
  map→Sơ đồ, reservations của staff → ở yên + toast mã để đối soát tại quầy;
  customer luôn ở GuestPage nên GuestPage tự map tab con) + toast success xác
  nhận điều hướng (tự tắt 5s). Truyền highlight props xuống các màn.
- Highlight row: PassesPage (`highlightPassCode`, `tr.row-flash` có sẵn trong
  index.css + scrollIntoView), AttendanceTable (`highlightId`, `tr.row-flash`
  + auto về tab Chấm công), MyReservationsPage (`highlightCode`, outline
  primary + scroll), MyVehiclesPage pending alert (`highlightPassCode`,
  outline + scroll), GuestPage (E3 preselect zone theo `zone_code` sau khi
  zones load; E4 không có màn customer → bỏ qua).
- Banner fallback cắm đúng 3 màn spec: Vé tháng (surface passes, staff +
  customer qua MyVehiclesPage), Đặt chỗ (surface reservations), Chấm công
  (surface attendance). Rationale cắm đúng 3 trigger spec: giữ chỗ thành công
  (MyReservationsPage), đăng ký vé (MyVehiclesPage buy success), vào ca
  (AttendancePage check-in success).
- `ManagementSafety.tsx`: card "Thông báo desktop (thử nghiệm)" — badge quyền
  (`notifyPermissionLabel`), nút "Quét ngay (dry-run)" + 4 nút "Gửi thử E1–E4"
  (gọi `notify:test`), list kết quả `fired/deferred` + mode VN + hint click
  Toast → đúng tab.

## Lưu ý cho @leader/BE (ngoài scope FE-025)

- Preload hiện chỉ expose `api.invoke` (contextIsolation+sandbox) nên renderer
  Electron thật CHƯA nhận được `webContents.send(notify:deep-link)` — cần BE
  bổ sung ~3 dòng `onNotifyDeepLink` vào `src/preload/index.ts` (subscribe của
  FE đã thử bridge này trước, tương thích xuôi). Bản web/vite + dry-run đã QA
  được qua CustomEvent fallback.

## Verification

- `npx tsc --noEmit` → **pass** (EXIT:0). Không `console.log`.
- `npm run build:renderer` (vite) → **built in 12.53s**, không restart app.
- Chưa chạy: click Toast thật trong Electron (cần preload `on` + DB có data
  mẫu E1–E4) — chờ designer QA tay.

## FE-026 — Ghi nhớ đăng nhập + nút Đăng xuất (nối BE-023)

- `lib/api.ts`: `RendererApi.login(username, password, remember?)` → gửi
  `auth:login {remember}` + bóc `remember_token` (có khi remember=true) vào
  `data.rememberToken`; mới `resume(token)` → `auth:resume` (nhận token đã
  xoay); `logout(token?)` → `auth:logout {token}` (không gửi = flow cũ).
- `lib/mockApi.ts`: mock đủ 3 IPC — login remember cấp token demo
  (`mock-remember-<uid>-…`, lưu localStorage cùng key thật để browser-dev
  reload vẫn resume được); resume single-use + xoay token mới; logout thu hồi
  (xóa khi token khớp). Token lạ → fail như backend.
- `store/auth.tsx`: kho token `parking:remember-token-v1` (localStorage —
  QUYẾT ĐỊNH: renderer Electron không có secure storage riêng; desktop
  single-operator + token single-use/xoay vòng/thu hồi khi logout nên rủi ro
  thấp). `loginAs(u, p, remember=false)`: chỉ cất token khi tick remember.
  Boot: `auth:me` (flow cũ giữ nguyên) → null + có token → `auth:resume`
  (cất đè token xoay) → vào thẳng app; resume fail → xóa token + form login
  bình thường (KHÔNG banner đỏ — boot im lặng). Thêm cờ `ready` để App chờ.
  `logout()`: 1 click KHÔNG confirm (quyết định — đăng nhập lại rẻ, tránh ma
  sát ở quầy) → thu hồi token server (best-effort) + xóa kho + cờ
  sessionStorage cho toast "Đã đăng xuất." ở LoginPage. Áp dụng MỌI role
  (admin/staff/customer/guest-preview).
- `pages/LoginPage.tsx`: checkbox "Ghi nhớ đăng nhập trên máy này" —
  QUYẾT ĐỊNH default OFF (máy quầy dùng chung, tránh phiên cũ tự vào app khi
  đổi ca). Register auto-login gọi `loginAs(phone, pw)` không remember.
  Flash success "Đã đăng xuất. Hẹn gặp lại!" 1 lần sau logout (khác banner đỏ
  lỗi đăng nhập — tone success riêng).
- `layout/AppShell.tsx`: topbar avatar → dropdown (Tên + badge vai trò +
  Đăng xuất) cho MỌI role (admin trước đây thiếu ở topbar, chỉ có nút
  sidebar — giữ nguyên nút sidebar, thêm dropdown). Đóng khi click ngoài /
  Esc (focus trả về avatar), `aria-haspopup/menu`, `role=menu/menuitem`.
  Customer vẫn dùng nút Đăng xuất sẵn có trong GuestPage header.
- `App.tsx`: cổng boot `ready` — skeleton "Đang mở phiên làm việc…" thay vì
  nháy màn Login khi resume thành công.
- Đổi mật khẩu/SĐT ở Hồ sơ: KHÔNG làm gì thêm (ghi rõ theo contract — BE-023
  chỉ xoay token theo phiên resume, không có IPC thu hồi các token khác; đợi
  BE hỗ trợ endpoint revoke-all mới làm FE).

## Verification (FE-026)

- `npx tsc --noEmit` → **pass**. Không `console.log`.
- `npm run build:renderer` (vite) → **built in 9.14s**, không restart app.
- Chưa chạy: tắt/mở app thật trong Electron (cần DB + better-sqlite3 native
  binding) — QA tay: tick remember → login → tắt app → mở lại → vào thẳng;
  resume fail → login thường không banner đỏ; logout mọi role → token thu hồi.

---

## FE-027 — Căn giữa form đăng nhập (nối FE-025/FE-026)

## QUYẾT ĐỊNH layout: giữ 2 cột, center khối tổng

- Layout hiện tại là **2 cột** (brand xanh 480px + form) — KHÔNG gộp 1 cột.
  Giữ nguyên 2 cột nhưng căn giữa **khối tổng** trong viewport desktop rộng;
  card form (cả mode Đăng nhập + Đăng ký, cùng 1 `<form class="login-card">`)
  center ngang + dọc trong cột form.
- Nguyên nhân lệch trái: `.login-wrap` giữ `min-width: 1280px` (copy từ
  `.shell`) → cửa sổ desktop hẹp hơn 1280 bị scroll ngang, form bị đẩy lệch.
  Không đụng `LoginPage.tsx` (không cần đổi JSX), không đụng flow auth/modal.

## Thay đổi (chỉ `src/renderer/index.css`, 2 rule)

- `.login-wrap`: bỏ `min-width: 1280px`; thêm `justify-content: center`,
  `background: var(--color-bg)`, `min-height: 100dvh` (song song 100vh).
- `.login-form-col`: `flex: 0 1 720px` (thay `flex: 1`) + `padding: 32px 24px`
  + `min-width: 0`; bỏ `align-items: center`.
- `.login-card`: `width: 100%; max-width: 460px` (thay `width: 400px`).
- Mới `.login-form-col > .card { margin: auto; }` — center dọc kiểu
  safe-center (form Đăng ký cao hơn viewport vẫn cuộn được, không kẹp đỉnh);
  bao luôn skeleton boot "Đang mở phiên làm việc…" trong `App.tsx` (dùng
  chung `.login-wrap` / `.login-form-col`).
- Cửa hẹp <1279px: media query cũ giữ nguyên (ẩn brand, `min-width: 0`) —
  form-col tối đa 720px, card co theo `width: 100%`, không vỡ.

## Verification (FE-027)

- `npx tsc --noEmit` → **pass** (EXIT:0). Không `console.log` (không đổi TS).
- `npm run build:renderer` (vite) → **built in 8.77s**, không restart app.
- Chưa chạy: nhìn tay trên Electron cửa sổ rộng/hẹp + mode Đăng ký
  (form cao, kiểm tra cuộn) — cần designer QA tay.

---

## FE-028 — Login 1 thẻ căn giữa (nối FE-027 chưa đạt)

## QUYẾT ĐỊNH layout: bỏ 2 cột brand-split ở màn login

- User chê 2 lần: 2 cột (brand xanh trái + form phải) khiến form luôn lệch
  phải màn hình. FE-027 chỉ căn giữa khối tổng nên vẫn lệch. Lần này BỎ
  2 cột ở màn login → 1 card duy nhất căn giữa viewport ngang + dọc.
- Logic auth giữ nguyên 100% (2 mode, validation, link guest, remember,
  flash logout, caps-lock, phone-taken) — chỉ đổi JSX khung ngoài + CSS.

## Thay đổi (chỉ `src/renderer/pages/LoginPage.tsx` + `src/renderer/index.css`)

- `LoginPage.tsx`: xóa `.login-brand` (panel xanh 480px + 3 bullet) và
  wrapper `.login-form-col`; `<form class="login-card card">` thành con
  trực tiếp của `.login-wrap`. Đầu card: badge `login-logo` 44px nền
  Primary chữ "B" + tên "Bãi Xe Thông Minh" màu Primary + dòng version
  (gọn, không bê panel brand vào). Phần còn lại của form giữ nguyên.
- `index.css`: `.login-wrap` → flex center 2 chiều, `min-height 100dvh`,
  `padding 24px 16px`, nền `var(--color-bg)` + pattern chấm radial từ
  `var(--color-border)` 22px (rất nhẹ, không màu mới). `.login-card`
  `width:100%; max-width:460px; margin:auto` (safe-center: form đăng ký
  cao vẫn cuộn được). Mới `.login-logo` (token primary/radius/scale).
  Xóa mọi rule `.login-brand` (kể cả `display:none` trong media <1279px).
  `.login-form-col { display:contents }` giữ lại cho skeleton boot trong
  `App.tsx` (không sửa App.tsx theo scope) — card thành flex-item trực
  tiếp, vẫn căn giữa.

## Verification (FE-028)

- `npx tsc --noEmit` → **pass** (EXIT:0, không output). Không `console.log`.
- `npm run build:renderer` (vite) → **built in 8.16s**, không restart app.
- Chưa chạy: nhìn tay trên Electron 1280+ và cửa sổ hẹp/thấp + mode Đăng
  ký (form cao, kiểm tra cuộn) — cần designer QA (Phase 3).

---

## FE-030 — Sửa toàn bộ finding desktop DS-015 §A–§J (nối design-audit-02)

Chỉ `src/renderer/*`. Không thêm API mới — `myPasses()` bọc IPC `customer:passes`
sẵn có (BE-010); F1 dùng `attendance:today`, G1 dùng `reports:revenue` sẵn có.

### High (5/5 xong)

- **G1** (`DashboardPage.tsx`): bỏ "+12% bịa" → tính Δ thật từ
  `reports:revenue` hôm nay vs hôm qua (`dayOffset(1)`); fail (staff bị chặn
  admin-only) hoặc hôm qua = 0 → badge trung tính "Hôm nay", không bịa số.
- **G2**: giữ chart + caption "Phân bổ minh họa theo doanh thu hôm nay —
  chưa có số liệu từng giờ." (+ caption bảng sr-only, aria-label chart).
- **F1** (`AppShell.tsx`): bỏ "Ca sáng · 07:00–15:00" cứng → fetch
  `attendance:today`: đang trực hiện "Tên ca · giờ", chưa vào ca hiện
  "Chưa vào ca", lỗi/không role staff → ẩn hẳn.
- **C1** (`SessionsPage.tsx`): "Hóa đơn — fee preview (bắt buộc)" →
  "Hóa đơn — xem trước phí".
- **B8 + B7** (`GuestPage.tsx` + mới `MyPassesPage.tsx`): thêm tab "Vé tháng"
  thứ 6 (Section A table vé mine-only + Section B đăng ký qua BuyPassDialog,
  E1 highlight `data-pass-code`); deep-link E1 trỏ sang tab mới (B7 xong cùng).

### Medium (10/10 xong)

- **A1** hint → "Mật khẩu phải ≥6 ký tự." (khớp validate). **B1** typo →
  "Đang làm mới…". **B2** topbar guest `flex-wrap` + ẩn clock/hint <900px
  (class `guest-topbar/guest-clock/guest-hint`). **B3** bỏ "15 phút" bịa →
  copy "Chọn khu còn chỗ bên dưới." + nút cuộn tới `#guest-zone-chips`.
  **B4** legend Dashboard đủ 6 mục (thêm đang-giữ + bảo trì, mirror Guest).
  **B5** bỏ `tabIndex` ô read-only (giữ `aria-label`). **D1** (`PassesPage.tsx`):
  bỏ `BASE_MONTHLY` → giá từ zone đang chọn (`price_per_day × 30`, 12T −10%
  mirror backend `calculatePassPrice`, fallback 300k như server) + dòng ghi
  nguồn giá. **C2** copy quy tắc phí từ `ParkingSettings`
  (`fee_grace_minutes`/`fee_day_threshold_hours` qua `app-config:get`),
  lỗi → "Theo quy tắc giá của bãi." **G4** `.kpi-grid` 2 cột ≤1023px.
  **H1** "Đăng nhập lại" → "Đăng xuất & đăng nhập lại" (Management +
  Attendance + 8 màn guard/forbidden còn lại). **I1** "Chỉ 4 việc" → "Chỉ 3
  việc" (rationale + guide card — banner chỉ liệt kê 3). **I2** bỏ inline
  style nút "Hướng dẫn bật" (giữ `btn-ghost btn-sm`). **J1** (`ui.tsx` Field):
  slugify label (lowercase, bỏ dấu, `-` thay space) + hậu tố `useId` chống trùng.

### Low (11/11 xong)

- **A2** CSS căn giữa login theo class `.login-brandrow/.login-head` (bỏ
  child-selector giòn) + JSX gắn class. **A3** bỏ inline style nút
  "Đăng nhập ngay". **A4** nhãn remember 14px. **B6** `.slot` 11px → 12px
  (token scale). **C3** nút "Chuyển sang Check-out" → `btn-ghost btn-sm`.
  **C4** field "Lý do giảm giá" bắt buộc khi giảm >0 (validate client ở
  `handleCheckOut`; IPC `sessions:check-out` không có field reason nên chỉ
  gate UI — ghi rõ cho BE nếu muốn persist). **C5** `aria-describedby`
  `#ci-ready-hint` cạnh nút check-in disabled. **E1** countdown <1p →
  "Sắp hết hạn" (không "Hết hạn sau 0p"). **F2** nút Đăng xuất sidebar giữ
  padding token, font 14px. **G3** sub-line từ `loadedAt` thật ("vừa cập nhật"
  / "cập nhật N phút trước"). **G5** bullet hoạt động theo action (check-in
  Primary, check-out Success, vé tháng Secondary). **H2** tabs Quản lý thêm
  Home/End. **J2** skeleton `role="status"`. **J3** class `.row-actions`
  (gap 8px, `btn-sm` 13px) dùng ở PassesPage actions.

### API mới bọc IPC cũ (cho @reviewer/BE)

- `RendererApi.myPasses()` + mock (`lib/api.ts`, `mockApi.ts`): gọi IPC
  `customer:passes {}` sẵn có (BE-010) — KHÔNG thêm IPC/channel/DB.
- `MyPassesPage.tsx` (~200 dòng): Section A/B theo P3, states
  loading/error/empty/success, `role="form"` ngoài scope (dùng page-head).

### Verification (FE-030)

- `npx tsc --noEmit` → **pass**. Không `console.log`.
- `npm run build:renderer` (vite) → **built in 6.55s**, không restart app.
- Chưa chạy: click-through GUI thật (E1 deep-link sang tab Vé tháng, Δ G1
  với DB có 2 ngày doanh thu, ca thật F1, đăng ký vé customer) — chờ designer
  QA tay (Phase 3).

## FE-031 — Nối lý do giảm giá + fix toast Vé tháng (nối BE-025 + DS-016 R-NEW1)

Chỉ `src/renderer/*`. Không sửa validation (backend đã làm ở BE-025), không đổi UI.

- **R-NEW1** (`MyPassesPage.tsx:55`): `{ id, tone: text }` → `{ id, tone, text }`
  — toast tab Vé tháng hiện rỗng + sai tone (đúng như audit DS-016 §R4).
- **discount_reason** (`SessionsPage.tsx:233-234`): `handleCheckOut` gửi
  `discount_reason: discountReason.trim() || undefined` kèm `discount_amount`
  qua cả `api.checkOut` lẫn `mockApi` (backend BE-025 đã nhận + persist,
  IPC forward input as-is).
- **Types** (`renderer/types.ts`, mirror `src/shared/types.ts` BE-025):
  `CheckOutInput.discount_reason?`, `ParkingSession.discount_reason?`,
  `TxRow.discount_reason?` (optional để seed mock cũ không vỡ type).
- **Mock** (`mockApi.ts:checkOut`): lưu `discount_reason` vào session done
  (giảm >0 → giữ lý do, giảm =0 → `null` như backend).

### Verification (FE-031)

- `npx tsc --noEmit` → **pass**. Không `console.log` (grep 2 file đổi).
- `npm run build:renderer` (vite) → **built in 10.51s**, không restart app.
- Chưa chạy: click-through check-out giảm giá có lý do thật — chờ QA tay.

---

## FE-032 — Sửa issue frontend review-admin (nối RV-002, song song BE-026)

Chỉ `src/renderer/*`. Đọc `specs/review-admin-flows.md` + file/dòng ghi trong
đó TRỰC TIẾP. Không đụng main/DB/mobile, không restart app. BE-026 làm song
song (C1/H2/H3/L2 backend) — FE tin tưởng BE làm đúng, code defensive
(thiếu field mới = hành vi cũ).

### H1 — Tự đổi pass chính mình (UsersPage)

- `EditForm` + `currentPw`; dialog Sửa hiện ô **"Mật khẩu hiện tại *"** khi
  `editing.id === userId` (hint "Xác thực bạn chính là chủ tài khoản").
- `editPatch` gửi kèm `current_password` khi tự sửa + có nhập pass mới;
  `canEditSave` bắt nhập ô này (hết bế tắc "không có ô để nhập").
- Lỗi backend `fields.current_password` → inline dưới ô (state
  `editCurrentErr`, clear khi gõ lại / mở dialog / lưu xong).
- `RendererApi.updateUser` patch type += `current_password?: string`
  (mock accept-and-drop như `new_password` — backend thật enforce).

### H5 — Tab Cấu hình per-card (ManagementConfig)

- Xóa early-return `if (!zRes.ok) → full-tab RetryPanel`. Thay bằng
  `zoneErr/cfgErr/shiftsErr` độc lập: card Giá lỗi → banner danger + retry
  trong card; card Ca lỗi → inline alert + retry; fee/thông tin lỗi →
  warning "đang hiện bản lưu trên máy" + retry (vẫn sửa trên cache được).
- Xóa import `RetryPanel` (không còn dùng); EmptyState "Chưa có khu vực"
  chỉ khi `zoneErr === ''`.

### H7 — Phạm vi filter (ManagementReports, chọn phương án 1: ghi rõ)

- Thêm dòng 12px dưới toolbar: "Loại vé · Phương thức · Tìm kiếm chỉ áp
  dụng cho tab Chi tiết + Xuất Excel/PDF — KPI và biểu đồ Tổng hợp giữ
  nguyên theo Kỳ + Khu vực." Không đổi logic aggregate.

### M1 — Bảng tổng hợp + toggle (ManagementReports)

- State `aggView: 'chart' | 'table'` + seg "Biểu đồ | Xem dạng bảng" trong
  card So sánh (chế độ Tổng hợp). Bảng: Kỳ (nhãn theo granularity) |
  Doanh thu A | Doanh thu B | Δ% | Lượt xe A (dữ liệu `bucketA/bucketB` đã có).

### M2 — Gom bucket theo granularity (management.ts + ManagementReports)

- Mới `bucketLabel/bucketAggregate` (`lib/management.ts`): Tuần = thứ Hai
  đầu tuần, Tháng/Năm = ngày đầu kỳ; cộng entries/exits/casual/monthly.
- Chart + bảng tổng hợp dùng `bucketA/bucketB`; KPI tổng không đổi (cùng
  tổng). Seg hết placebo. Tiêu đề chart động ("theo tuần/tháng/năm").

### M3 — Chặn range > 5 năm ở granularity Năm (ManagementReports)

- `yearTooWide = granularity === 'year' && span > 5*365`;
  `blockedRange = invalidRange || yearTooWide` → chặn query + disable Xuất
  + Alert danger "Granularity Năm giới hạn 5 năm — thu hẹp kỳ A".
  Giữ warning 3–5 năm cũ.

### M4 — Blur commit giá (ManagementConfigPrices)

- `onBlur={() => void commitPrice()}` (trước đây hủy im lặng); nhập sai →
  toast + giữ editor. Hint cập nhật "Enter lưu · Esc hủy · click ra ngoài
  tự lưu". Lưu ý: blur sau Enter/Esc vô hại (cell đã null / confirm mở).

### M5 — Dialog restore hiện N + M (ManagementSafety)

- `load` thêm `listPasses` (best-effort) → `passesTotal`. Dialog xác nhận:
  "Dữ liệu hiện tại sẽ mất: **N xe đang đỗ + M vé tháng**".

### H4 — Restore đúng file (ManagementSafety)

- `handlePickFile` giữ `File.path` (Electron) vào `filePath`;
  `handleRestore` gọi `restoreFromFile({ source_path: filePath })`;
  chỉ khi chưa có file (browser dev) mới gọi không tham số (main mở dialog).

### H6 — last_backup_at từ IPC config (ManagementSafety)

- `load` thêm `getAppConfig` (best-effort, không chặn tab): đọc defensive
  `(data as { last_backup_at?: unknown })` — có string non-empty → nguồn
  chính + ghi đè localStorage; thiếu → fallback `readLastBackup()`.
  Chưa đụng `renderer/types.ts` (BE-026 sở hữu schema — tránh conflict).
- Note dưới card: bản auto 03:00 cũng hiện ở dòng trạng thái (đọc từ máy chủ).

### L1 — SĐT bắt buộc (ManagementConfig)

- Chọn phía validate (khớp label `SĐT *` + spec M2.3): `infoValid` yêu cầu
  `isValidVNPhone(phone)`; submit trống → `errs.phone = 'SĐT là bắt buộc.'`;
  live inline "SĐT là bắt buộc." ngay khi trống (nút Lưu disable).

### C1 — Ép đổi pass seed (auth + App + MustChangeDialog mới)

- `AuthUser.mustChange?`; `backendApi.login` đọc defensive `must_change`;
  `AuthState.mustChange` + `clearMustChange()`; `loginAs` trả `mustChange?`.
- `App.Root`: `mustChange → <MustChangeDialog/>` full-screen (Dialog
  `onClose` no-op — không Esc/không click-ngoài; nút Đăng xuất thoát).
- `MustChangeDialog.tsx` (~110 dòng): 3 ô (hiện tại/mới/xác nhận) + show/hide
  + validate (≥6, khớp, khác cũ) → `updateUser(id, {new_password,
  current_password})` → `clearMustChange()` + `refreshMe()`. Lỗi field
  backend inline. Browser-dev: mock `updateUser` accept (không check current
  như `updateProfile` customer) — QA sai-pass admin chờ backend thật.

### Fix ngoài contract (cùng file, 1 dòng)

- `UsersPage.tsx` thiếu `let toastSeq` (HEAD đã thiếu — `pushToast` sẽ
  ReferenceError lúc runtime): thêm `let toastSeq = 100;`. Không đụng logic.

### Verification (FE-032)

- `npx tsc --noEmit` → **pass** (EXIT:0; config project chỉ cover
  main/preload/shared — renderer ngoài include từ trước).
- Ad-hoc renderer tsc (strict + bundler, ngoài contract): lỗi còn lại đều
  pre-existing ở code không đụng (ZonesPage, mockApi duplicates, …) —
  grep 0 hit trên mọi identifier mới (`mustChange`, `bucketAggreg`,
  `aggView`, `blockedRange`, `filePath`, `passesTotal`, …).
- Không `console.log` (grep 10 file đổi). Không đụng main/DB/shared/mobile.
- `npm run build:renderer` (vite) → **built in 8.22s**, không restart app.
- Chưa chạy: click-through Electron (dialog must-change với DB seed,
  restore `source_path` thật, H1 sai current_password với backend thật,
  H6 với `last_backup_at` từ BE-026) — chờ designer QA tay (Phase 3).

---

## FE-033 — Boot/resume tôn trọng cờ bắt đổi pass (nối DS-017 NEW-M1)

Chỉ `src/renderer/lib/api.ts` + `src/renderer/store/auth.tsx`. Không đụng
backend, dialog, file khác. Không restart app.

- **Vấn đề (NEW-M1):** `login()` đã đọc defensive cờ bắt đổi pass, nhưng
  `currentUser()` (`api.ts:568-573`) và `resume()` (`:353-365`) bỏ qua, boot
  (`auth.tsx:149,159`) hardcode `mustChange: false`. Kịch bản: remember-token
  + tài khoản bị admin reset pass (cờ=1) → resume OK → vào thẳng app, backend
  vẫn chặn mọi IPC nhưng UI không hiện `MustChangeDialog` (UX cụt, không phải
  lỗ hổng bảo mật).
- **Phát hiện thêm khi sửa:** backend BE-026 trả `must_change_password: 0|1`
  trong UserDTO (shared types + `auth.ts:toUserDTO`), còn `login()` FE-032 chỉ
  đọc `must_change === true` (boolean legacy) → shape thật bị miss. Sửa bằng
  helper chung `readMustChangeFlag(raw)` đọc defensive **cả 2 dạng**
  (`must_change === true` HOẶC `must_change_password === 1|true`), thiếu = false.
- `api.ts`: helper mới + `login()` dùng helper (giữ hành vi cũ, mở rộng shape
  mới); `resume()` + `currentUser()` bóc cờ qua helper → `data.mustChange?`.
  Comment `AuthUser.mustChange` cập nhật theo.
- `auth.tsx`: boot `auth:me` và `auth:resume` dựng
  `mustChange: res.data.mustChange === true` (thay hardcode `false`) →
  `App.Root` (`mustChange → <MustChangeDialog/>`) chặn app như luồng login
  thường. `refreshMe` giữ nguyên (spread `...s` nên không mất cờ).

### Verification (FE-033)

- `npx tsc --noEmit` → **pass** (EXIT:0). Không `console.log` (grep 2 file đổi).
- `npm run build:renderer` (vite) → **built in 6.21s**, không restart app.
- Chưa chạy: remember-token + reset pass thật trong Electron (cần DB seed +
  admin reset) — chờ QA tay.

---

## FE-034 — Sửa issue frontend review-staff RV-003 (nối RV-003, tin tưởng BE-027)

Chỉ `src/renderer/*`. BE-027 đã có sẵn trong `src/shared/types.ts` (v011:
`reservations:today`, `PassCancelInput` + `cancel_reason` + `PassRefund`,
`work_date`) nên frontend dùng type chuẩn, không cast channel mới.
Không restart app.

### H1-copy — copy phí render từ settings (SessionsPage + fee.ts)

- `feeRuleText` đổi từ “Miễn phí ≤X phút đầu” → “≤X phút tính 1 giờ”
  (khớp công thức backend `minutes <= grace → 1 giờ`).
- `previewFee` thêm tham số `graceMinutes = 30`; SessionsPage truyền
  `feeRules?.grace ?? 30` → đổi config là preview + copy đổi theo.

### H2 — Gỡ ô “Mã vé tháng” dead field (SessionsPage, chọn gỡ + ghi chú)

- **Chọn gỡ ô** (ghi rõ): `CheckInInput` không có `pass_code`, backend chỉ
  auto-link vé theo biển số → không có IPC để đấu dây. Xóa seg Vé lượt/vé
  tháng + ô mã + state `ticketType/passCode`; thay bằng hint “Xe có vé tháng
  còn hiệu lực được tự áp lúc check-in — không cần nhập mã vé.”

### H3 — Dashboard staff-safe (DashboardPage, guard theo `report_self`)

- `canReport = !perms || perms.report_self === 1`. Mất quyền → KHÔNG gọi
  `reports:dashboard` (tránh cả trang rớt FORBIDDEN): chỉ tải
  `availability:list` + `sessions:active` (đếm xe đang đỗ), ẩn KPI doanh thu,
  chart giờ, vé sắp hết, hoạt động gần đây + Alert “không có quyền xem
  doanh thu — sơ đồ chỗ trống vẫn xem được”.

### H4 — Section “Giữ chỗ hôm nay” (SessionsPage, `reservations:today`)

- Card dưới form check-in (chỉ khi có quyền `reservation`): search mã/SĐT/
  biển (server-side qua `search`), badge Đang giữ/Đã dùng/Hết hạn/Đã hủy,
  nút “Dùng mã” (điền vào ô mã giữ chỗ trong form) + “Hủy” (dialog xác nhận
  → `customer:reserve-cancel`).
- `api.todayReservations(search?)` → `res.data.rows`; mock seed 2 giữ chỗ
  hôm nay (1 pending + 1 completed) + sweep pending quá hạn trước khi đọc.

### H7-UI — Hủy vé active: bắt hoàn tiền + lý do (PassesPage + BE-027)

- Dialog hủy mới: Alert cảnh báo khi vé active (đã thu giá vé); lý do text
  bắt buộc (≤200); seg Hoàn tiền/Không hoàn + số tiền (0–giá vé) + hình
  thức → gửi `passes:cancel {pass_code, reason, refund_amount?,
  refund_method?}` theo đúng `PassCancelInput` BE-027.
- Ẩn nút thùng rác với vé expired/suspended/cancelled (chỉ active được hủy
  kiểu hoàn tiền; backend cũng từ chối).

### M4-UI — Lý do hủy/từ chối persist + hiện lịch sử (PassesPage)

- `renderer/types.ts` `MonthlyPass.cancel_reason?: string | null` (backend
  cũ thiếu field → undefined → UI ẩn, không crash).
- Hàng vé cancelled hiện “Lý do: …” dưới badge; drawer chi tiết hiện dòng
  lý do; hint dialog từ chối đổi thành “được lưu vào vé để ca sau đối soát”.
- Mock: `cancelPass`/`confirmPass(reject)` lưu `cancel_reason`.

### M5-UI — Nút “Bù vào ca” (AttendancePage, admin-only)

- Thẻ ca hiện tại khi “Chưa vào ca”: thêm nút “Bù vào ca” (admin mới thấy).
  Dialog: chọn NV + ngày bù (≤ hôm nay) + ca (lazy `listShifts`) + tiền đầu
  ca → `attendance:check-in {staff_id, work_date, shift_id?, opening_cash}`
  (BE-027 v011). Mock: ép admin, `check_in_at` = giờ bắt đầu ca ngày bù,
  status luôn late.
- **Bỏ qua (ghi rõ):** badge “Bù” trên table — cần field BE (BE-027 không trả
  cờ bù trong `attendance:list`), row bù hiện như row thường.

### L1 — Nút “In vé” in thật (SessionsPage + index.css, chọn in thật)

- **Chọn in thật (ghi rõ):** dialog thu phí bung phiếu (tên bãi từ settings,
  vé, biển số, giờ ra, thực thu, thu ngân) với class `print-area`; nút “In
  vé” gọi `window.print()` (Electron mở dialog in hệ thống). CSS
  `@media print` chỉ hiện `.print-area`, ẩn `.no-print`/shell/toast.
- Không còn toast giả “Đã gửi lệnh in vé”.

### Mock IPC mới (`lib/mockApi.ts`)

- `todayReservations(search?)` (guard `reservation`, sweep, seed 2 hôm nay).
- `cancelPass` nhận `(reason, refund?)` + persist `cancel_reason`.
- `confirmPass` reject persist `cancel_reason`; `checkInShift` nhận
  `staff_id`/`work_date` (admin bù ca).

### Verification (FE-034)

- `npx tsc --noEmit` → **pass** (EXIT:0).
- Không `console.log` (grep file đổi). Không đụng main/DB/mobile/shared.
- `npm run build:renderer` (vite) → **built in 7.55s**, không restart app.
  (chunk >500kB warning có sẵn từ trước, không do FE-034.)
- Chưa chạy: click-through Electron với backend BE-027 thật (giữ chỗ hôm
  nay, hoàn tiền pass_refunds, bù ca work_date, in giấy thật) — chờ QA tay.

---

## FE-035 — Sửa 3 finding DS-018 QA staff (nối QA NEW-QA1/QA2/QA3 + BE-028 song song)

Chỉ `src/renderer/*`. Tin tưởng BE-028 song song (kênh `reservations:cancel`
`{code}`, guard staff + flag `reservation` — code đấu dây + mock y hệt contract).
Không đụng main/DB/shared/mobile, không restart app.

### NEW-QA1 [High] — Nút "Hủy" giữ chỗ hôm nay đấu sang kênh staff (SessionsPage + api + mock)

- `lib/api.ts`: `RendererApi` + `cancelReservation` (customer mine-only
  `customer:reserve-cancel` — giữ nguyên cho luồng customer) và mới
  `cancelTodayReservation(code)` → kênh staff `reservations:cancel {code}`.
  `src/shared/types.ts` chưa có entry ApiMap (BE-028 sở hữu, ngoài scope
  renderer-only) nên gọi qua bridge mở rộng + ép kiểu, thiếu kênh (backend
  cũ) → throw → bắt + trả lỗi Việt thân thiện. Backend trả message Việt khi
  mã đã check-in (completed) — UI hiện thẳng `res.error`.
- `SessionsPage.tsx:handleCancelTodayRes` chuyển từ `cancelReservation` sang
  `cancelTodayReservation` (cả backend + mock fallback).
- `mockApi.ts`: mới `cancelTodayReservation` mirror contract BE-028 — guard
  `reservation`, sweep pending quá `expires_at` → expired trước lookup, lookup
  theo code bất kỳ (không mine-only như customer): miss → "Không tìm thấy mã
  đặt chỗ …"; completed → "Mã … đã được dùng để check-in — không thể hủy.";
  expired → "đã hết hiệu lực (quá 20 phút sau giờ kết thúc)."; cancelled →
  "đã được hủy trước đó."

### NEW-QA2 [High] — Copy + preview phí về miễn-phí-0đ (fee.ts + mockApi + SessionsPage)

- `lib/fee.ts`: nhánh `minutes <= grace` → `gross = 0, billedHours = 0`,
  label `≤ X phút — miễn phí` (mock cũ/backend cũ tính 1 giờ là sai sau
  BE-027 H1). Header comment cập nhật rule mới + nguồn settings duy nhất.
- `SessionsPage.tsx`: `feeRuleText` → `≤X phút miễn phí · từ Y giờ trở lên:
  áp giá ngày.` + comment BE-027 H1 (vẫn đọc grace/threshold từ settings).
- `mockApi.ts:previewFee`: mirror BE-027 H1 — `minutes <= grace → billed 0,
  gross 0` (kể cả không vé tháng), grace đọc từ `mockSettings`
  (đổi config là mock đổi theo). Nút check-in 10 phút → preview local 0đ,
  khớp server `sessions:preview-fee` (không còn lệch "báo một đằng thu một nẻo").

### NEW-QA3 [Medium] — Giải thích entry-rule M1 khi free-nhờ-vé (SessionsPage)

- 3 chỗ khi phiên đang free-nhờ-vé (`uses_monthly_pass` server /
  `monthly_pass_id !== null` local / receipt):
  preview server: dòng 12px dưới "Vé tháng còn hiệu lực — 0đ";
  preview local (fallback khi server lag): cùng dòng dưới lines;
  hóa đơn `.print-area` (in thật): `Vào lúc vé còn hạn → miễn phí cả lượt ra.`
- Copy chốt: "Miễn cả lượt theo vé còn hạn lúc vào (dù hết hạn lúc ra).
  Vé bị hủy/khóa thì thu như thường." (mirror `backend-summary.md` §BE-027 M1:
  gắn lúc check-in, còn hạn lúc vào → miễn cả lượt; cancelled/suspended → thu
  như thường).

### Files

- `src/renderer/lib/fee.ts` (NEW-QA2: nhánh grace → 0đ + label + header).
- `src/renderer/lib/api.ts` (NEW-QA1: `cancelTodayReservation` → kênh staff).
- `src/renderer/lib/mockApi.ts` (NEW-QA1 mock staff-cancel + NEW-QA2 previewFee grace).
- `src/renderer/pages/SessionsPage.tsx` (NEW-QA1 wiring nút Hủy; NEW-QA2
  `feeRuleText`; NEW-QA3 3 hint entry-rule M1 ở preview server/local + receipt).

### Verification (FE-035)

- `npx tsc --noEmit` → **pass** (EXIT:0).
- Không `console.log` (grep `lib/` + `SessionsPage.tsx`).
- `npm run build:renderer` (vite) → **built in 6.52s**, không restart app.
  (chunk >500kB warning có sẵn từ trước, không do FE-035.)
- Chưa chạy: click-through Electron với backend BE-028 thật (hủy giữ chỗ quầy
  + mã đã check-in báo Việt; preview local ≤grace 0đ khớp server; hóa đơn
  0đ-nhờ-vé có dòng M1 + in giấy) — chờ designer QA tay (Phase 3).

---

## FE-037 — Sửa 7 issue UI khách-desktop (nối RV-004, song song BE-029)

Chỉ `src/renderer/*` (+ append file này). Đọc `specs/review-customer-desktop.md`
TRỰC TIẾP. Tin tưởng BE-029 song song theo CONTRACT: giờ local wall-clock,
`customer:ticket-qr {ticket_code}` mine-only, `spots:list` guest không còn
`occupying_plate`, đổi pass trả flag revoke-all. Không đụng main/DB/mobile,
không restart app.

### RV04-02-toast — Toast đổi pass (ProfilePage)

- Một dòng: `"Đổi mật khẩu thành công — phiên khác đã đăng xuất."` →
  `"Đã đổi mật khẩu — các máy khác đã đăng xuất."` (khớp flag revoke-all BE-029).

### RV04-03 — Remember-me máy dùng chung (auth + LoginPage)

- `store/auth.tsx`: mới `forgetThisDevice()` (xóa token local + thu hồi
  server-side best-effort qua `logout(token)`, dùng được cả khi chưa login)
  + export `hasRememberToken()` (hiện nút Quên khi còn token trên máy).
- `LoginPage.tsx`: tick remember → cảnh báo inline "Máy dùng chung/quầy:
  đừng tick — người mở app sau sẽ vào thẳng tài khoản của bạn.";
  còn token trên máy → nút ghost "Quên thiết bị này" (gọi `forgetThisDevice`,
  xóa cờ remember, toast-inline "Đã quên thiết bị này…"). Login remember
  thành công → nút Quên hiện ngay. Default OFF giữ nguyên.

### RV04-06 — Lý do staff từ chối vé (MyPassesPage + MyVehiclesPage)

- `MyPassesPage.tsx`: hàng vé `cancelled` có `cancel_reason` → dòng
  "Lý do: …" dưới badge + `title` tooltip (backend cũ thiếu field → ẩn).
- `MyVehiclesPage.tsx`: load thêm `myPasses()` best-effort → banner danger
  "Vé {code} đã bị từ chối — lý do: …" cho mỗi vé cancelled có lý do
  (kèm `title` tooltip). Dọn comment cũ "backend chưa có IPC list".
- `mockApi.ts`: seed vé cancelled demo `MT-2026-0003` (khách 0912345678,
  `cancel_reason` "Khu B đã hết chỗ…") để QA luồng từ chối ngay trên web.

### RV04-07-view — Nút "Hiện QR vé" (MyPassesPage + MyHistoryPage)

- Mới `components/TicketQrDialog.tsx` (~90 dòng): gọi `ticketQr` + mock
  fallback; states loading (skeleton) / error (Alert + Thử lại) / ready
  (qr_text mono + Sao chép + Đóng). Không thêm lib QR.
- `lib/api.ts`: `RendererApi.ticketQr(ticketCode)` → IPC
  `customer:ticket-qr {ticket_code}` typed qua shared ApiMap (BE-029 đã
  land `CustomerTicketQrInput` trong working tree — FE chỉ consume, không
  sửa shared). Backend cũ thiếu kênh → throw → lỗi Việt thân thiện.
- `mockApi.ts`: `ticketQr` mine-only theo SĐT — khớp `ticket_code` (Lịch sử)
  lẫn `pass_code` (Vé của tôi) của chính mình → qr_text demo
  `P1.{code}.{PLATE}.MOCK-SIG-DEMO`; vé lạ → "Không tìm thấy vé của bạn".
  LƯU Ý CHO BE-029/designer QA: nút ở Vé của tôi gửi `pass_code` vào field
  `ticket_code` — nếu backend strict chỉ nhận ticket lượt, backend sẽ báo
  lỗi inline (đúng hành vi mine-only); xác nhận contract khi QA.
- Hai bảng có thêm cột/btn "QR vé"/"QR" mở dialog (aria-label từng mã).

### RV04-13-UI — Guest ẩn danh không thấy biển số (GuestPage)

- `showPlate = role !== 'guest'` + helper `plateOf(c)`: có plate + được
  phép → biển số, ngược lại → số ô (backend mới strip plate, backend cũ
  vẫn che ở UI — không vỡ layout, `?? spot_number` giữ nguyên fallback).
  `aria-label`/`title` theo `slotLabel` (không lộ biển số).

### RV04-14-UI — Footer Lịch sử + chặn from>to (MyHistoryPage)

- Footer: `"Tổng cộng: {total - parked} lượt đã xong · {tiền}
  (chưa tính {parked} xe đang đỗ)"` (`parked` = dòng chưa check-out trên
  trang hiện tại, best-effort vì total server-side đếm mọi status).
- `rangeInvalid = from && to && from > to` → `load()` early-return (không gọi
  backend) + Alert danger "Ngày bắt đầu phải ≤ ngày kết thúc"; ẩn
  empty-state/table khi invalid (không còn "0 dòng im lặng").

### RV04-15 — Countdown chạm 0 refetch ngay (MyReservationsPage + comments)

- Mới effect: tick 30s phát hiện vé pending `expires_at <= now` → gọi
  `loadMine(true)` ngay (mỗi mã 1 lần qua ref `expiredFired`, không lặp).
- Dọn comment cũ: GuestPage "E1 vé → Xe của tôi" → "E1 vé → Vé tháng" (2 chỗ);
  MyVehiclesPage "backend chưa có IPC list" → "đọc server customer:passes".

### Files

- `src/renderer/pages/ProfilePage.tsx` (RV04-02-toast: 1 dòng).
- `src/renderer/store/auth.tsx` (RV04-03: `forgetThisDevice` + `hasRememberToken`).
- `src/renderer/pages/LoginPage.tsx` (RV04-03: cảnh báo + nút Quên).
- `src/renderer/components/TicketQrDialog.tsx` (mới, RV04-07-view).
- `src/renderer/lib/api.ts` (RV04-07-view: `ticketQr` typed).
- `src/renderer/lib/mockApi.ts` (seed cancelled + mock `ticketQr`).
- `src/renderer/pages/MyPassesPage.tsx` (RV04-06 reason + RV04-07-view QR).
- `src/renderer/pages/MyHistoryPage.tsx` (RV04-07-view QR + RV04-14-UI).
- `src/renderer/pages/MyVehiclesPage.tsx` (RV04-06 banner + comment).
- `src/renderer/pages/GuestPage.tsx` (RV04-13-UI + comments).
- `src/renderer/pages/MyReservationsPage.tsx` (RV04-15 refetch).

### Verification (FE-037)

- `npx tsc --noEmit` (project, cover main/preload/shared) → **pass**.
- Ad-hoc renderer strict tsc → 12 lỗi **y hệt baseline, đều pre-existing**
  ngoài dòng FE-037 đụng (mockApi duplicate imports, `cancelPass` 1-arg,
  `activeZone?.name`, `refreshMe` narrowing, `setAppConfig` fields,
  `meFull/myProfile` toResult, createPass `dup.end_date`); file mới
  `TicketQrDialog.tsx` + các dòng FE-037 **0 lỗi**; vite build không typecheck
  renderer nên không ảnh hưởng (cùng trạng thái FE-032 đã ghi nhận).
- Không `console.log` (grep pages + store + component mới).
- `npm run build:renderer` (vite) → **built in 7.08s**, không restart app
  (chunk >500kB warning có sẵn từ trước).
- Chưa chạy: click-through Electron (resume sau Quên thiết bị, QR vé với
  backend BE-029 thật, guest map ẩn biển số, footer Lịch sử, countdown chạm 0)
  — chờ designer QA tay (Phase 3).

---

## FE-038 — Gửi đúng field QR vé + nhãn active (nối DS-020 NEW-QA-D1/D3)

Chỉ `src/renderer/*` (+ append file này). Đọc `./specs/review-customer-desktop.md`
§QA TRỰC TIẾP. Không đụng main/DB/mobile, không restart app. Rebuild renderer.

### NEW-QA-D1 [High] — nút "QR vé" ở Vé-của-tôi gửi `{pass_code}`

- Nguyên nhân: `MyPassesPage` gửi `p.pass_code` vào prop `ticketCode` →
  `api.ticketQr` chỉ gửi `{ticket_code: <pass_code>}` → backend rẽ nhánh vé
  lượt → lookup `parking_sessions.ticket_code = 'MT-…'` miss → "Không tìm
  thấy vé", không bao giờ tới nhánh `pass_code` (BE-030).
- Fix: `RendererApi.ticketQr` đổi signature string →
  `CustomerTicketQrInput` (`{ticket_code?} | {pass_code?}`, import từ
  `shared/types`), forward nguyên object sang `customer:ticket-qr`.
- `TicketQrDialog` nhận `{ticketCode?; passCode?}` (đúng 1 cái được set):
  `passCode` → gửi `{pass_code}`, ngược lại `{ticket_code}`; title/label
  dùng `displayCode = passCode ?? ticketCode`.
- `MyPassesPage` → `<TicketQrDialog passCode={qrCode}>`; `MyHistoryPage`
  giữ `<TicketQrDialog ticketCode={qrCode}>` (nhánh vé lượt BE-029, không đổi).
- `mockApi.ticketQr` mirror backend: ưu tiên `ticket_code` khi gửi cả hai;
  thiếu cả hai → "Mã vé là bắt buộc" (y hệt `AppError` backend).

### NEW-QA-D3 [Low] — nhãn `active` mồ côi

- `MyReservationsPage.tsx`: `active` → `"Đã dùng"` (cùng nhóm `completed`)
  thay vì rơi vào `"Đã hủy"`; `ReservationStatus` type vẫn giữ `active` nên
  DB cũ chưa migrate-012 không hiện sai. Dead code sau migration, vô hại.

### Files

- `src/renderer/lib/api.ts` (signature + forward `CustomerTicketQrInput`).
- `src/renderer/lib/mockApi.ts` (`ticketQr` nhận object, 2 nhánh + guard rỗng).
- `src/renderer/components/TicketQrDialog.tsx` (props 2-kind + input builder).
- `src/renderer/pages/MyPassesPage.tsx` (`passCode={qrCode}`).
- `src/renderer/pages/MyReservationsPage.tsx` (nhãn `active` → "Đã dùng").
- `src/renderer/pages/MyHistoryPage.tsx` (không đổi — đã đúng `{ticket_code}`).

### Verification (FE-038)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Không `console.log` trong `src/renderer` (grep 0 match).
- `npm run build:renderer` (vite) → **built in 10.61s** (chunk >500kB
  warning có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron (bấm QR từ Vé của tôi với vé tháng
  có/không xe đang đỗ + vé người khác → lỗi mine-only; nhãn active trên DB
  cũ) — chờ designer QA tay (Phase 3).

---

## FE-039 — Đồng hồ live ở Sơ đồ (nối RV04-15)

Chỉ `src/renderer/pages/GuestPage.tsx` (+ append file này). Không đụng
main/DB/mobile, không restart app, không đổi poll dữ liệu.

- Vấn đề (screenshot user): đồng hồ topbar đứng yên 13:03:00. Nguyên nhân:
  hiện `lastUpdated` (chỉ đổi khi poll 30s), trong khi aria-label ghi
  "Giờ hiện tại" — sai ngữ nghĩa.
- Fix: thêm state `now` (init `new Date()`), tick 1s chung interval với
  `secondsAgo` (1 timer, cleanup khi unmount). Topbar `guest-clock` (class
  `mono guest-clock` giữ nguyên) render giờ máy local HH:MM:SS từ `now`,
  aria-label "Giờ hiện tại" nay đúng nghĩa; `title` tooltip ghi nguồn dữ
  liệu poll.
- Giữ thông tin làm mới riêng: hint "Tự động làm mới 30s" giữ nguyên +
  thêm span nhỏ cạnh nút Làm mới `Dữ liệu lúc HH:MM:SS` (render khi có
  `lastUpdated`, aria-label "Dữ liệu cập nhật lúc") — không nhồi topbar.
  Poll 30s + `load`/refresh giữ nguyên.

### Verification (FE-039)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- `npm run build:renderer` (vite) → **built in 10.46s** (chunk >500kB
  warning có sẵn từ trước), không restart app.
- Chưa chạy: nhìn tay đồng hồ tick mỗi giây + "Dữ liệu lúc" chỉ đổi khi
  poll/refresh — chờ designer QA tay (Phase 3).

---

## FE-040 — Viết hoa legend Dashboard (nối DS-015)

Chỉ `src/renderer/*` (+ append file này). Đọc `DashboardPage.tsx`
(legend ~6 mục) + `GuestPage.tsx` (legend map) TRỰC TIẾP. Không đụng
main/DB/mobile, không restart app. Rebuild renderer.

### Legend 6 mục chuẩn chữ (dùng chung 2 màn)

- Mới `src/renderer/components/StatusLegend.tsx`: component 6 mục —
  "Trống" · "Đang Đỗ" · "Đang Giữ" · "Sắp Hết (≥85%)" · "Đầy" · "Bảo Trì"
  (swatch bám token DESIGN.md §10.1, không thêm màu mới). Prop `ariaLabel`
  giữ nguyên aria-label cũ từng màn.
- `DashboardPage.tsx`: thay block legend inline (chữ thường) bằng
  `<StatusLegend ariaLabel="Chú thích trạng thái" />`.
- `GuestPage.tsx`: thay legend map 4 mục (thiếu Sắp Hết/Đầy) bằng
  `<StatusLegend ariaLabel="Chú thích" />` → 2 màn đồng nhất 6 mục.
- `slotLabel` (aria-label/title từng ô: "trống/đang đỗ/đang giữ chỗ/bảo trì")
  giữ nguyên — ngoài phạm vi contract (chỉ chuẩn hóa legend).

### Tên khu: fallback `vehicle_type_allowed`, không hard-code tên mới

- Mới `src/renderer/lib/zones.ts`: `zoneTypeLabel(t)` →
  `car → "Ô Tô"`, `motorbike → "Xe Máy"`, `both → "Hỗn Hợp"`;
  `zoneDisplayName(z)` → `zone_name` từ DB (BE migration sẽ đổi),
  DB chưa migrate (name rỗng) → `Khu {code} — {Ô Tô|Xe Máy|Hỗn Hợp}`.
- `DashboardPage.tsx`: tiêu đề card khu + `aria-label` progress dùng
  `zoneDisplayName(z)` (trước đây `z.zone_name` trần).
- `GuestPage.tsx`: chip khu `Khu {code} · còn {free}` →
  `Khu {code} · {Ô Tô|Xe Máy|Hỗn Hợp} · còn {free}` (label suy từ
  `vehicle_type_allowed`, không hard-code tên khu mới).

### Files

- `src/renderer/components/StatusLegend.tsx` (mới).
- `src/renderer/lib/zones.ts` (mới: `zoneTypeLabel` + `zoneDisplayName`).
- `src/renderer/pages/DashboardPage.tsx` (legend + tên khu fallback).
- `src/renderer/pages/GuestPage.tsx` (legend + chip khu có nhãn loại xe).

### Verification (FE-040)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Không `console.log` (grep 3 file mới/sửa: 0 match).
- `npm run build:renderer` (vite) → **built in 7.51s** (chunk >500kB
  warning có sẵn từ trước), không restart app.
- Chưa chạy: nhìn tay 2 legend 6 mục viết hoa đúng chuẩn + chip khu có
  nhãn Ô Tô/Xe Máy/Hỗn Hợp + fallback tên khi DB chưa migrate —
  chờ designer QA tay (Phase 3).

---

## FE-041 — VietQR + hóa đơn K80 + chốt ca (nối BE-038 payment-upgrade.md)

Chỉ `src/renderer/*` (+ append file này). Đọc `./specs/payment-upgrade.md`
(flow + copy Việt nguyên văn) + `./specs/backend-summary.md` §BE-038
(contract FE: `qr_payload`, `amount_given/change`, `shift-revenue`, chốt ca)
+ `src/shared/types.ts` TRỰC TIẾP. Không đụng main/DB/mobile, không restart
app. Rebuild renderer.

### Types mirror BE-038 (`renderer/types.ts`)

- `FeePreview.qr_payload: string | null`, `CheckOutInput.amount_given?`,
  `Payment.tendered/change_amount` (nullable), `Attendance.variance_note`,
  `AttendanceCheckOutInput.variance_note?`,
  `AttendanceCheckOutOutput.revenue_by_method`,
  mới `ShiftRevenueInput/Output`, `ParkingSettings` +5 keys VietQR,
  `AppConfigSetInput` pick +5.

### P1 — Dialog thu phí + QR chuyển khoản (`SessionsPage.tsx` + mới `VietQrDialog.tsx`)

- `transfer` + `vietqr_enabled` + có `qr_payload` → nút **"Hiện QR thu tiền"**
  (primary, block) → dialog 480px: title `QR chuyển khoản — {Tổng}`,
  payload mono + **"Sao chép nội dung"** (toast "Đã sao chép"), tóm tắt 3 dòng
  (người nhận mono · số tiền mono 20 bold Success · nội dung mono),
  warning tay nguyên văn, footer **"Chưa nhận — quay lại"** /
  **"Đã nhận tiền — hoàn tất"** (busy "Đang hoàn tất…" + disable cả 2).
  Copy toast thành công nguyên văn P1.4.
- `transfer` + chưa config → Danger inline **"Chưa cấu hình tài khoản nhận —
  liên hệ quản lý."** (staff text, không deep-link) + thu kiểu cũ trực tiếp.
  Tổng 0 → nút **"Hoàn tất miễn phí"** + hint "Vé được miễn phí — không cần
  chuyển khoản." Tổng >99.999.999₫ → Warning (không chặn).
- **QUYẾT ĐỊNH QR lib (ghi rõ): KHÔNG thêm lib mới** — app thật nhận payload
  từ BE nên FE chỉ render text + copy là PASS V1 (spec P1.6 cho phép, cùng
  pattern `TicketQrDialog`). Không vẽ ảnh QR giả (quét sai nguy hiểm).
  Muốn ảnh quét được → thêm `qrcode` + thay đúng khối `.qr-box`.
- P1.6 mất mạng retry: fail sau khi khách đã chuyển → Danger trong dialog QR
  **"Đã nhận tiền khách nhưng chưa ghi được vé — KHÔNG thu lại. Bấm lại
  'Đã nhận tiền — hoàn tất'."** (retry idempotent → `ALREADY_CHECKED_OUT`
  trả receipt cũ, không nút "Hủy giao dịch").

### P2 — Tiền khách đưa + hóa đơn K80 (`SessionsPage.tsx` + mới `ReceiptK80.tsx` + `index.css`)

- Cash + tổng >0 → field **"Tiền khách đưa (VND)"** (rỗng = đúng số tiền),
  live **"Tiền thối: X₫"**; thiếu → Danger + disable nút. Gửi `amount_given`
  (non-cash bỏ qua). Non-cash ẩn 2 dòng đưa/thối.
- `ReceiptK80` (dùng chung thu phí + In lại): header logo/tên/địa chỉ/SĐT,
  mã vé, biển số, giờ vào-ra, thời gian đỗ, chi tiết phí (giờ×đơn giá / áp giá
  ngày / vé tháng 0đ), giảm giá + lý do, TỔNG THU mono 16, phương thức,
  đưa/thối (chỉ cash; cũ = "—"), QR xác thực = ticket_code (text mono +
  `role="img"`), thu ngân, paid_at, footer cảm ơn. `role="region"`.
- **"In lại"** ở Lịch sử (`MyHistoryPage.tsx`): icon-button Printer
  `aria-label="In lại hóa đơn {Mã}"` (chỉ vé đã check-out) → render hidden
  `.print-only` → `window.print()` ngay (effect 60ms). Hóa đơn cũ: in
  1 dòng tổng + đưa/thối "—" (spec cho phép).
- CSS P2.5: `@page 80mm auto, margin 0 4mm`, `.print-area` 72mm / 11px /
  1.45, `.total` 16px; `.print-only` ẩn trên màn hình.

### P3 — Đối soát chốt ca (`AttendanceDialogs.tsx` + `AttendancePage.tsx` + `AttendanceTable.tsx`)

- Dialog 640px `dialog-wide`: bảng đối soát (đầu ca · mặt · CK đã gồm VietQR
  · thẻ/ví gộp + tooltip tách · tổng) từ `attendance:shift-revenue`
  (tải lúc mở, lỗi → Warning + vẫn chốt được); **"Tiền cuối két — đếm thực
  tế (VND) *"** bắt buộc; live `aria-live` khớp/lệch; lệch ≠ 0 → field
  **ghi chú chênh lệch ≥10 ký tự** (đếm live, client + mock mirror);
  lệch lớn (>500k hoặc >20%) → Danger cấp 2 (không chặn).
- Toast + banner breakdown nguyên văn ý spec:
  **"Đã chốt ca — thu {Tổng} (mặt {A} · CK {B}) · đối soát khớp/lệch ±X."**
- Khóa ca: `openCheckOut` khi đã chốt → toast "Ca này đã chốt" (ALREADY_CLOSED);
  table cột **"Đối soát"** (`khớp` / `lệch — xem ghi chú` title=note /
  `— (chưa đếm)`; text, không màu-only). LƯU Ý: `attendance:list` không trả
  thu từng row nên trạng thái suy từ `variance_note` (lệch ≠ 0 mới có note) —
  muốn ±X₫/row cần BE bổ sung revenue vào list (ngoài scope).

### Quản lý — card VietQR (`ManagementConfig.tsx`)

- 5 keys: tên NH (2–50) · BIN (6 số + hint tra cứu) · STK (6–19 số, strip
  space/`-`) · chủ TK (uppercase auto) · switch **"Bật VietQR ở quầy"**.
  Client warn khi bật mà thiếu; backend chặn `VIETQR_INCOMPLETE` → Danger
  inline + field errors. Preview mẫu **10.000₫ · TEST** (payload thật do máy
  chủ sinh lúc thu phí — text summary, không QR giả).

### Mock IPC (`lib/mockApi.ts` + `lib/api.ts`)

- `checkOut` → `CheckOutResult {session, amount, paymentMethod, tendered,
  change, alreadyCheckedOut}` (adapter bóc `ALREADY_CHECKED_OUT` từ message);
  mock: `amount_given` cash-only (thiếu → `errors.amount_given`), idempotent
  (vé cũ → receipt cũ + `alreadyCheckedOut`), ledger `mockPayments` cho
  shift-revenue/checkOutShift.
- `shiftRevenue()` adapter + mock (kỳ `[check_in_at, check_out(now)]`, ép me,
  admin `attendance_id?`); `previewFee` trả `qr_payload` (builder EMVCo +
  CRC16-CCITT đúng để QA quét thử — mock-only, app thật BE build);
  null khi tắt/thiếu/0đ.
- `checkOutShift` mock chặt P3.3/P3.4: closing bắt buộc (`fields.closing_cash`),
  lệch bắt `variance_note ≥10` (`fields.variance_note`), chốt 2 lần →
  `ALREADY_CLOSED`, trả `revenue_by_method`.
- `setAppConfig` mock: 5 keys + cross-rule `VIETQR_INCOMPLETE`.
- Fix kèm (lỗi tiềm ẩn): `RendererApi` thiếu khai báo `cancelTodayReservation`
  (FE-035 chỉ thêm impl) → bổ sung; `AttendanceDialogs.tsx` import `fmtSigned`
  trùng khai báo function cùng tên (SyntaxError khi load module) → xóa bản
  local, dùng chung `lib/attendance`.

### Files

- `src/renderer/types.ts` (mirror BE-038).
- `src/renderer/lib/api.ts` (`CheckOutResult`, `shiftRevenue`, interface fix).
- `src/renderer/lib/mockApi.ts` (qr builder + CRC, amount_given, idempotent,
  shiftRevenue, chốt chặt, VietQR validate, `as Record<string,string>` cho
  fields literals).
- `src/renderer/lib/management.ts` (DEFAULT_SETTINGS +5 keys).
- `src/renderer/components/VietQrDialog.tsx` (mới).
- `src/renderer/components/ReceiptK80.tsx` (mới).
- `src/renderer/pages/SessionsPage.tsx` (QR flow + tendered + receipt K80).
- `src/renderer/pages/AttendanceDialogs.tsx` (dialog đối soát 640px).
- `src/renderer/pages/AttendancePage.tsx` (shiftRevenue + validate + toast + lock).
- `src/renderer/pages/AttendanceTable.tsx` (cột Đối soát).
- `src/renderer/pages/ManagementConfig.tsx` (card VietQR + preview 10.000₫ TEST).
- `src/renderer/pages/MyHistoryPage.tsx` (nút "In lại" + vùng in ẩn).
- `src/renderer/index.css` (print K80 + `.print-only`).

### Verification (FE-041)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Ad-hoc renderer strict tsc: **0 lỗi mới** — còn lại đều pre-existing đã ghi
  nhận ở FE-032/FE-037 (`myProfile` toResult ×2, `replaceAll` lib flag,
  mockApi duplicate imports ×4, `end_date` never, auth narrowing ×4).
- Không `console.log` (grep `src/renderer`: 0 match).
- `npm run build:renderer` (vite) → **built in 6.75s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron thật (quét QR đúng tiền/nội dung + thu
  chuyển khoản; in K80 máy nhiệt; chốt khớp + chốt lệch bắt note + ca đã chốt
  khóa; retry mất mạng; In lại ở Lịch sử) — chờ designer QA tay (Phase 3).

---

## FE-042 — Vẽ ảnh QR VietQR quét được (nối FE-041)

Chỉ `src/renderer/components/VietQrDialog.tsx` (+ `package.json` thêm dep).
Không đổi flow/thanh toán, không đụng `TicketQrDialog`.

### Quyết định lib

- Thêm `qrcode@1.5.4` (+ `@types/qrcode` dev): pure-JS, offline, không CDN —
  đúng yêu cầu contract (KHÔNG lib nặng). Payload EMVCo do BE build sẵn
  (`preview-fee.qr_payload`), FE chỉ encode thành ảnh.

### Render (`VietQrDialog.tsx`)

- `useEffect` theo `qrPayload`: `QRCode.toDataURL(payload, { width: 220,
  margin: 1, errorCorrectionLevel: 'M' })` → `<img>` 220×220 căn giữa,
  nền trắng padding 8 (quét tốt trên nền tối), `alt="Mã QR chuyển {Tiền}
  nội dung {Mã vé}"` (spec P1.6).
- States: đang render → "Đang tạo mã QR…" (`role="status"`, `aria-busy`);
  `qrPayload` null / lib lỗi → fallback text mono `.qr-box` + `aria-live`
  (PASS V1 FE-041 giữ nguyên); nút **"Sao chép nội dung"** giữ nguyên
  (disabled khi không có payload).

### Files

- `src/renderer/components/VietQrDialog.tsx` (render ảnh + fallback).
- `package.json` (+ `package-lock.json`): `qrcode`, `@types/qrcode` (dev).

### Verification (FE-042)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- `npx vitest run src/main/vietqr.spec.ts` → **5/5 pass** (CRC16 vector chuẩn
  `123456789 → 29B1`, build→parse round-trip amount/content, validation).
- Test tạm (đã xóa): payload thật từ `buildVietqrPayload` (BIN 970436,
  125.000₫, `T-2026-000123`) → `parseVietqrPayload` CRC hợp lệ + amount/
  content đúng → `QRCode.toDataURL` ra `data:image/png;base64,…` (>1KB).
  File tạm `fe042-qr-tmp.spec.ts` đã xóa — tree chỉ còn file scope.
- Không `console.log` (grep file đổi: 0 match).
- `npm run build:renderer` (vite) → **built in 7.06s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: **quét thử bằng 1 app ngân hàng/camera thật** — không có máy thật
  trong môi trường này. Bù bằng verify payload decode đúng qua test CRC có sẵn
  của BE (round-trip amount 125000 + content `T-2026-000123`, CRC hợp lệ).
  → **partially_verified** — cần QA tay quét QR trên màn quầy trước khi đóng P1.

---

## FE-043 — Gỡ dialog ép đổi pass (nối BE-039)

Chủ sản phẩm yêu cầu gỡ hẳn màn "Đổi mật khẩu bắt buộc" — login pass mặc
định vào thẳng, user tự đổi trong Hồ sơ (màn đổi pass thường giữ nguyên).

### Xóa

- `src/renderer/pages/MustChangeDialog.tsx` — **xóa file** (không còn chỗ
  nào dựng; màn đổi pass thường trong Hồ sơ giữ nguyên cho user tự đổi).
- `src/renderer/App.tsx` — gỡ import + gate `if (mustChange) return
  <MustChangeDialog />` (login vào thẳng shell như mọi role).
- `src/renderer/store/auth.tsx` — gỡ field `mustChange` khỏi `AuthState`,
  gỡ `clearMustChange` khỏi context, `loginAs` trả `{ok, error?}` (không còn
  `mustChange?`); boot (`auth:me` + `auth:resume`) và `logout`/`enterAsGuest`
  set state không cờ.
- `src/renderer/lib/api.ts` — **xóa `readMustChangeFlag`** (không còn ai
  dùng, tránh dead code) + gỡ `mustChange` khỏi `AuthUser` và khỏi
  `login`/`resume`/`currentUser`. `updateUser`/`updateProfile`/
  `updateStaffProfile` (đổi pass thường, backend verify `current_password`)
  giữ nguyên — không đụng gate backend (BE song song).

### Verification (FE-043)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Grep `src`: còn 0 match `MustChangeDialog|clearMustChange|
  readMustChangeFlag|mustChange` ngoài 2 comment lịch sử FE-043 trong
  `lib/api.ts`.
- `npm run build:renderer` (vite) → **built in 7.73s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- → **verified**.

## FE-044 — Fix QR dialog tràn chữ (payload mono không wrap)

- `src/renderer/components/TicketQrDialog.tsx` — hộp payload thêm
  `overflowWrap: 'anywhere'` + `maxWidth: '100%'` + `boxSizing: 'border-box'`
  + `overflowX: 'hidden'` (giữ `wordBreak: 'break-all'` cũ).
- `src/renderer/components/VietQrDialog.tsx` — cùng bệnh ở fallback
  `qr-box` (flex item không co) → fix y hệt + `minWidth: 0`.

### Verification (FE-044)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- → **verified**.

---

## FE-045 — Xuất Excel/PDF thật trang Báo cáo (nối RV desktop)

Chỉ `src/renderer/pages/RevenuePage.tsx` + `src/renderer/lib/management-export.ts`
(mới helper dùng chung). Không đụng main/DB/mobile, không restart app.

### Vấn đề

- `handleExport` cũ chỉ animate progress + toast tên file bịa
  (`bao_cao_<to>.xlsx/.pdf`) — KHÔNG tạo file, sai cả đuôi `.xlsx` (project
  dùng `.xls` zero-dep HTML-table).

### Excel thật (`handleExportExcel`)

- Dùng `downloadXls` có sẵn (`lib/management.ts:172`) — đúng pattern
  ActivityPage/ManagementReports, không thêm dep.
- Nội dung = đúng bảng đang hiển thị: Ngày (dd/mm/yyyy) · Lượt vào · Lượt ra ·
  Vé lượt · Vé tháng · Tổng (số thô, không ký hiệu ₫ để Excel tính toán được) +
  dòng **TỔNG** cuối + KPI đầu trang nhúng trong tiêu đề sheet (tổng · lượt xe ·
  TB/lượt) + nhãn filter (khu vực · loại vé) để đối soát đúng kỳ đang xem.
- Filename thật `bao_cao_doanh_thu_YYYYMMDD.xls` (`to` compact, khớp mẫu
  `management-export.ts:50-63`); toast success hiện **tên file thật vừa tải**
  + số ngày (`Xuất xong: {filename} ({N} ngày)`).
- Nút disable khi `rows.length === 0` (+ `title` "Không có dữ liệu để xuất");
  guard empty toast danger khi gọi programmatic.

### PDF (QUYẾT ĐỊNH — ghi rõ): popup print, KHÔNG lib mới

- Project chưa có lib PDF (không jspdf) → KHÔNG thêm dep chỉ để xuất 1 bảng.
  Chọn popup print qua helper mới `openRevenuePrint` trong
  `lib/management-export.ts` (pattern `openSummaryPrint` của ManagementReports):
  popup là document riêng nên **không dính CSS in K80** của app (in trực tiếp
  trang sẽ ra trắng vì `@media print` chỉ hiện `.print-area`); user chọn
  **"Lưu thành PDF"** ở hộp thoại in để ra PDF thật.
- Popup gồm: kỳ + nhãn filter, KPI (tổng · lượt xe · TB/lượt), bảng đủ cột +
  dòng TỔNG. Popup chặn → lỗi Việt thân thiện; thành công → toast trung thực
  "Đã mở bản in doanh thu — chọn…" (không toast giả "xuất xong PDF").

### Files

- `src/renderer/pages/RevenuePage.tsx` (xóa `handleExport` giả → 2 handler
  thật + disable empty).
- `src/renderer/lib/management-export.ts` (mới `openRevenuePrint` + import
  `formatDateShort`).

### Verification (FE-045)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Không `console.log` (grep `RevenuePage.tsx`: 0 match).
- `npm run build:renderer` (vite) → **built in 8.18s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron (bấm 2 nút → file `.xls` rớt vào Downloads
  mở được bằng Excel + popup in → Save as PDF; case popup-blocked) — không có
  DevTools/browser trong môi trường này → **partially_verified**, chờ designer
  QA tay (Phase 3).

---

## FE-046 — Quầy nhận vé pending từ mobile (nối BE-040)

Chỉ `src/renderer/*` (+ append file này). Đọc `src/shared/types.ts`
(`RemotePendingPass`, ApiMap `passes:pending-remote`/`passes:import-remote`),
`src/renderer/pages/PassesPage.tsx` (tab "Chờ xác nhận" + `pendingCount`),
`./specs/backend-summary.md` §BE-040 TRỰC TIẾP. Không đụng main/DB/mobile,
không restart app. Rebuild renderer. Không đổi luồng duyệt/hoàn tiền cũ
(import xong dùng y chang `handleConfirm`).

### Types mirror (`renderer/types.ts`)

- Mới `RemotePendingPass`, `PassesPendingRemoteOutput`, `PassesImportRemoteInput`
  (mirror `src/shared/types.ts` BE-040: `zone_id: null` = mọi khu, `price` giữ
  nguyên khi import, `importable`/`import_block_reason`/`already_imported`).

### Adapter + mock (`lib/api.ts`, `lib/mockApi.ts`)

- `RendererApi.pendingRemotePasses()` → IPC `passes:pending-remote {}` typed
  (backend cũ thiếu kênh → throw → lỗi Việt thân thiện);
  `importRemotePass(serverId)` → `passes:import-remote {server_id}` → trả
  `MonthlyPass` (caller nhớ biển số vào plate cache vì backend chỉ trả theo
  `vehicle_id`).
- Mock 2 IPC: `pendingRemotePasses` (guard `pass_sale`, 3 rows demo —
  1 nhập được `51H-88888`, 1 đã nhập `51G-24680` badge "Đã nhập", 1 xe đạp
  chặn import + lý do; `lot_filter_applied: false`) + `importRemotePass`
  (miss → "bấm Tải lại"; `!importable` → block reason; đã nhập → message đã
  nhập; thiếu field → đối soát tay; clash plate pending/active → message H6;
  OK → INSERT vé `pending` zone NULL giá mobile + đánh `already_imported`).

### UI (`pages/PassesPage.tsx`)

- Seg "Vé tại quầy | Vé từ mobile (N)" trên toolbar; qua mobile → panel riêng
  (tải lười lần đầu, ô search chung lọc mã/tên/SĐT/biển số; filter local ẩn).
- Bảng: Mã mobile · Khách (tên + SĐT) · Biển số · Gói · Hiệu lực · Giá mobile ·
  Trạng thái (Chờ nhập warning / Đã nhập muted / Chưa nhập được danger + lý do)
  · nút "Nhập về quầy" từng vé (disable khi `!importable` hoặc đang nhập,
  `title` = lý do chặn; fail hiện thẳng message BE qua toast danger).
- `lot_filter_applied=false` → Alert warning "hiện mọi bãi (chưa cấu hình mã
  bãi)". Footnote: giá giữ nguyên, vé nhập xong ở tab Chờ xác nhận.
- Import thành công → `rememberPassPlate` + toast success + `statusFilter`
  preset `pending` + reload cả 2 list → vé xuất hiện ở tab "Chờ xác nhận" như
  vé đăng ký tại chỗ → duyệt/thu tiền bằng `handleConfirm` cũ (không đổi).
- States: loading (`SkeletonRows`) / error (`RetryPanel`) / empty
  (`EmptyState` hướng dẫn) / success. a11y: `aria-pressed` seg,
  `aria-busy` nút đang nhập, `aria-label` từng nút.

### Verification (FE-046)

- `npx tsc --noEmit` → **pass** (EXIT:0).
- Ad-hoc renderer strict tsc: **0 lỗi mới** — grep mọi identifier FE-046
  (`RemotePending|loadRemote|remotePanel|importRemote|pendingRemote|
  lotFiltered|importingId|remoteFiltered|remoteView|rememberPassPlate`) 0 hit;
  còn lại y hệt baseline pre-existing (FE-032/FE-037/FE-041: mockApi
  duplicate imports, `myProfile` toResult, `end_date` never…).
- Không `console.log` (4 file đổi: 0 match).
- `npm run build:renderer` (vite) → **built in 6.81s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron với server PB thật (mobile POST đúng
  contract §19.3 → quầy thấy dòng → nhập → pending → duyệt thu tiền; nhập lại
  → message đã nhập/trùng) — chờ designer QA tay (Phase 3).

---

## FE-047 — Cảnh báo đối soát vé mobile thiếu danh tính + nút "Đã nhập" (nối DS-024 QA-1/QA-2)

Chỉ `src/renderer/pages/PassesPage.tsx` (+ 1 seed mock trong `lib/mockApi.ts`,
+ append file này). Đọc `./specs/design-qa-03.md` (QA-1 FAIL + QA-2
should-fix) + `src/shared/types.ts` (`RemotePendingPass`: `customer_name` /
`customer_phone` / `mobile_code` đều nullable — server không có cột riêng, BE
parse từ note) TRỰC TIẾP. Không đụng main/DB/mobile (persist `Khách mobile`
của BE giữ nguyên), không restart app. Rebuild renderer.

### QA-1 [must-fix] — tên/SĐT/mã mobile null không còn hiện "—" lặng lẽ

- Helper `isMissingIdentity(r)`: thiếu bất kỳ field nào trong 3
  (`customer_name` / `customer_phone` / `mobile_code` null/rỗng).
- Dòng thiếu → ô Khách hiện thêm `<Badge tone="warning">` inline:
  "Thiếu thông tin từ mobile — đối soát với khách trước khi duyệt"
  (tên null vẫn render "—" như cũ nhưng không còn lặng lẽ).
- Nút "Nhập về quầy" của dòng thiếu → `handleImportClick` mở Dialog xác nhận
  "Nhập vé thiếu thông tin?" (Alert warning: nhập về lưu tạm "Khách mobile",
  đối soát trước khi duyệt + chi tiết biển số/gói/hiệu lực/giá mobile) với
  2 nút [Để sau] / [Nhập + đối soát sau]. Đủ danh tính → nhập thẳng như cũ.
- Sau import thiếu danh tính → toast success như cũ + toast warning kèm:
  "Thiếu tên/SĐT từ mobile (lưu tạm "Khách mobile") — đối soát với khách
  trước khi duyệt." (persist BE `custName='Khách mobile'`, `custPhone=''`
  giữ nguyên — ngoài scope FE).
- Mock: thêm seed `pb-demo-0004` (plate `51H-44680`, 3 field null,
  `importable: true`) để QA luồng cảnh báo ngay trên web.

### QA-2 [should-fix ×2] — nút "Đã nhập" disable thật + nhãn "Trùng vé local"

- Should-fix 1: `handleImportRemote` + `handleImportClick` early-return khi
  `already_imported`; nút disable `!importable || already_imported ||
  importingId !== null` (+ `aria-disabled`), nhãn "Đã nhập" khi đã nhập,
  title/aria-label "đã nhập — xem ở tab Chờ xác nhận". Không còn bấm được
  rồi mới nhận message mềm từ BE.
- Should-fix 2: BE gộp clash-plate-local (H6) vào `already_imported` nên FE
  tự đối chiếu local — helper `isLocalClash(r)` (biển số qua plate cache +
  kỳ giao nhau + status pending/active, mirror điều kiện BE) → dòng clash
  gắn badge riêng "Trùng vé local" + hint "duyệt vé sẵn có", title nút
  "đã có vé local — duyệt vé sẵn có". Vé đã nhập thật (không clash, vd seed
  `51G-24680`) vẫn badge "Đã nhập" như cũ.

### States / a11y

- Loading/error/empty/success của panel mobile giữ nguyên (FE-046).
- Badge cảnh báo trong ô Khách (text, không màu-only); dialog confirm dùng
  `Dialog` có sẵn (focus-trap/Esc); nút đã nhập có `aria-disabled` +
  `aria-label` phân biệt 2 trạng thái; đang nhập giữ `aria-busy` + "Đang nhập…".

### Verification (FE-047)

- `npx tsc --noEmit` → **pass** (EXIT:0).
- Không `console.log` (grep `PassesPage.tsx`: 0 match).
- `npm run build:renderer` (vite) → **built in 6.21s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron (dòng thiếu danh tính → badge + dialog
  confirm → nhập → 2 toast; nút "Đã nhập" không bấm được; clash plate thật
  từ server → badge "Trùng vé local") — chờ designer QA tay (Phase 3).

---

## FE-048 — Nút "Chuyển chủ xe" cho quầy (nối BE-041 song song)

Chỉ `src/renderer/*` (+ append file này). Đọc `src/shared/types.ts` (ApiMap —
BE-041 song song, working tree chưa có entry `vehicles:transfer-owner`),
`src/renderer/pages/PassesPage.tsx` + `SessionsPage.tsx` TRỰC TIẾP. Không đụng
main/DB/mobile/shared, không restart app. Rebuild renderer. Không đổi luật
check-in/duyệt vé.

### QUYẾT ĐỊNH điểm đặt (ghi rõ): SessionsPage tab Check-out

- `SessionsPage` tab Check-out là điểm staff xử lý xe hàng ngày: có lookup
  biển số + list xe đang đỗ (prefill biển số vào dialog), reload `load()`
  sau khi chuyển.
- `PassesPage` KHÔNG đặt: mỗi row chỉ giữ snapshot `customer_name` /
  `customer_phone` trên vé (copy lúc bán), không phải hồ sơ `vehicles` —
  đổi ở đó gây nhầm "đổi chủ vé" vs "đổi chủ xe".

### Contract (tin tưởng BE-041)

- `vehicles:transfer-owner {plate, new_phone, new_name?, reason?}` — guard
  staff ở backend; fail trả message Việt → UI hiện thẳng.
- Shared ApiMap do BE-041 sở hữu (song song) nên FE gọi qua bridge mở rộng
  (cast `invoke(channel: string, input: unknown)`), backend cũ thiếu kênh →
  throw → lỗi Việt thân thiện (cùng pattern FE-035 `cancelTodayReservation`).

### Types mirror (`renderer/types.ts`)

- Mới `TransferVehicleOwnerInput {plate, new_phone, new_name?, reason}` —
  `new_phone` SĐT VN 10 số đầu 0; `reason` bắt buộc ≥5 ký tự (đối soát ca).

### Adapter + mock (`lib/api.ts`, `lib/mockApi.ts`)

- `RendererApi.transferVehicleOwner(input)` → `vehicles:transfer-owner`
  (normalize plate UPPERCASE/strip space, trim phone/reason, bỏ `new_name`
  rỗng) → trả `Vehicle`; fail → `res.message` Việt.
- Mock mirror contract: guard `checkin` (cùng quyền xử lý xe ở quầy);
  validate biển ≥4 / SĐT regex / lý do 5–200 (field errors inline);
  miss → "Không tìm thấy xe biển số …"; OK → đổi owner trên seed đã biết
  (`customerVehicleSeeds` theo biển số) + trả `Vehicle`.

### UI (`pages/SessionsPage.tsx`, tab Check-out)

- Nút ghost "Chuyển chủ xe" dưới ô tra cứu (prefill biển số xe đang chọn,
  fallback text đang tra; rỗng/`—` → để trống cho staff gõ tay).
- Dialog "Chuyển chủ xe": Biển số * (mono, auto-uppercase) · SĐT chủ mới *
  (10 số đầu 0) · Tên chủ mới (tùy chọn, trống = giữ tên cũ) · Lý do *
  (≥5 ký tự, hint đối soát). Validate client trước gọi IPC; lỗi BE/guard
  hiện inline `Alert` danger trong dialog (không đóng dialog).
- Thành công → đóng dialog + toast success "Đã chuyển chủ xe {plate} sang
  SĐT {phone}." + `void load()` reload danh sách liên quan.
- States: error inline trong dialog (guard staff/biển lạ/BE fail);
  empty = prefill rỗng + hint "Xe đã có hồ sơ trong bãi."; busy
  `aria-busy` + "Đang chuyển…"; a11y qua `Dialog`/`Field` có sẵn.

### Files

- `src/renderer/types.ts` (mới `TransferVehicleOwnerInput`).
- `src/renderer/lib/api.ts` (interface + impl bridge mở rộng).
- `src/renderer/lib/mockApi.ts` (mock guard + validate + đổi seed).
- `src/renderer/pages/SessionsPage.tsx` (nút + dialog + handler).

### Verification (FE-048)

- `npx tsc --noEmit` → 2 lỗi duy nhất ở `src/main/vehicle-transfer.spec.ts`
  (file của BE-041 song song, ngoài scope renderer — FE không đụng);
  **0 lỗi trong mọi file FE-048 chạm** (`types.ts`, `lib/api.ts`,
  `lib/mockApi.ts`, `pages/SessionsPage.tsx`).
- Không `console.log` (`src/renderer`: 0 match).
- `npm run build:renderer` (vite) → **built in 7.66s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron với backend BE-041 thật (guard staff,
  biển lạ, SĐT/lý do invalid từ server, đổi owner rồi check-in lại thấy tên
  mới) — chờ designer QA tay (Phase 3).

---

## FE-049 — Banner đỏ `payment_blocked` ở màn Thu phí + Đối soát ca (nối DS-027 §3)

Chỉ `src/renderer/*` (+ append file này). Đọc `./specs/design-qa-05.md` §3
(desktop `src/main/ipc-handlers.ts:561-571` trả `payment_blocked` /
`payment_block_reason` qua `sync:status` nhưng renderer 0 nơi đọc —
grep `payment_blocked|sync:status` trong `src/renderer/` = 0 match trước
FE-049) + `src/shared/types.ts` (`SyncStatusOutput`) TRỰC TIẾP. Không đụng
main/DB (engine/gate của BE-045 giữ nguyên)/mobile, không restart app.

### QUYẾT ĐỊNH điểm đặt (ghi rõ): SessionsPage + AttendancePage

- `SessionsPage` (màn Thu phí, đỉnh page — cả 2 tab): điểm thu tiền duy
  nhất của quầy (check-out thu phí + check-in auto-link vé tháng).
- `AttendancePage` (tab Chấm công, trên banner "chốt bù"): điểm đối soát
  ca — quầy thấy ngay khi gate khóa, khớp đề xuất DS-027 §3 ("banner đỏ ở
  màn Thu phí/Đối soát ca").
- KHÔNG đặt ở RevenuePage/ManagementReports: báo cáo là read-only hậu
  kiểm, không thu tiền — banner ở đó gây ồn sai chỗ.

### Contract (tin tưởng BE-043/BE-045 song song)

- `sync:status` guard none → `SyncStatusOutput` (có `payment_blocked` /
  `payment_block_reason`); `sync:now` staff → `SyncNowOutput` (BE-043 §2).
- Gate khóa: engine giữ row pending, chỉ dừng đẩy nhóm payments — copy
  banner nói rõ "vẫn thu tiền bình thường" (không chặn quầy sai như gate).

### Types mirror (`renderer/types.ts`)

- Mới `SyncStatusOutput` + `SyncNowOutput` (mirror `src/shared/types.ts`
  BE-043/BE-045: `payment_blocked/payment_block_reason`, `reason`
  `ok|offline|no-lot|pull-error`, `pulled/pushed/pending`).

### Adapter + mock (`lib/api.ts`, `lib/mockApi.ts`)

- `RendererApi.syncStatus()/syncNow()` → IPC typed `sync:status`/`sync:now`
  (backend cũ thiếu kênh → throw → bắt + lỗi Việt thân thiện, cùng pattern
  FE-035 `cancelTodayReservation`); `sync:now` trả message BE render thẳng.
- Mock mirror contract + điều khiển QA không cần backend:
  `mockSyncState {online, paymentBlocked, paymentReason, pending}` (mặc
  định unblocked + online) + export `__setMockSyncState(patch)` (ghi đè
  từng phần). `syncStatus` blocked → `payment_block_reason` từ state, offline
  → `last_error` Việt; `syncNow` offline → `{ran:false, reason:'offline'}`,
  blocked → `{ran:true}` + message "vẫn tạm giữ" (KHÔNG tự mở gate — gate
  do engine quyết, QA mở bằng setter).

### Hook + banner (`lib/useSyncStatus.ts` mới, `components/PaymentBlockedBanner.tsx` mới)

- `useSyncStatus(pollMs = 30000)`: poll cùng nhịp các poll sẵn có (fee tick
  30s, giữ chỗ 60s) + bỏ qua khi tab ẩn (`document.hidden`) — KHÔNG spam
  IPC. Trả `{status, data, error, blocked, reason, online, syncing,
  syncMessage, reload, syncNow}`; `syncNow` xong refresh cờ ngay.
- `PaymentBlockedBanner` (tự chứa, không props): 5 states —
  loading (dòng chờ `role="status"`, không đỏ oan lúc boot) ·
  error (warning + "Thử lại", không đỏ khi chưa chắc gate mở) ·
  offline chưa blocked (warning "Mất kết nối… vẫn thu tiền bình thường…",
  không đỏ oan như MO-010 đã sửa) ·
  blocked (danger `role="alert"`, copy nguyên văn contract: "Đồng bộ thanh
  toán đang tạm giữ: {reason} — vẫn thu tiền bình thường, báo kỹ thuật đối
  soát." + nút "Đồng bộ ngay" `aria-busy`, kết quả inline `role="status"`
  + nút "Kiểm tra lại trạng thái") ·
  unblocked (ẩn hẳn — không banner xanh ồn).

### Files

- `src/renderer/types.ts` (mới 2 interfaces mirror).
- `src/renderer/lib/api.ts` (interface + impl bridge + try/catch).
- `src/renderer/lib/mockApi.ts` (mock state + setter + 2 IPC).
- `src/renderer/lib/useSyncStatus.ts` (mới, poll 30s + skip hidden).
- `src/renderer/components/PaymentBlockedBanner.tsx` (mới, 5 states).
- `src/renderer/pages/SessionsPage.tsx` (banner đỉnh page thu phí).
- `src/renderer/pages/AttendancePage.tsx` (banner tab đối soát ca).

### Verification (FE-049)

- `npx tsc --noEmit` → **pass** (0 lỗi).
- Không `console.log` (`src/renderer`: 0 match).
- `npm run build:renderer` (vite) → **built in 6.87s** (chunk >500kB warning
  có sẵn từ trước), không restart app.
- Chưa chạy: click-through Electron với engine BE-045 thật (khóa gate 3 lỗi
  payment → banner đỏ 2 màn + "Đồng bộ ngay" → message; browser-dev:
  `__setMockSyncState({paymentBlocked:true, paymentReason:'…'})` →
  banner đỏ, `{online:false}` → warning offline) — chờ designer QA tay
  (Phase 3).

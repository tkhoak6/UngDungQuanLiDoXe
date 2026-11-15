# Bãi xe thông minh — Hệ quản lý đỗ xe client-server

Hệ quản lý đỗ xe theo kiến trúc **client-server**: **desktop (Windows)** tại quầy và **mobile (Android)** cho khách/nhân viên hiện trường cùng kết nối về **server PocketBase online** trung tâm. Mặc định chạy **local-first** (offline hoàn toàn); cấu hình server thì đăng nhập online trước, rớt mạng tự fallback về dữ liệu local. Vé ra vào dùng **QR ký HMAC-SHA256** (xác thực offline trên máy nhân viên) và **đọc biển số on-device (ANPR)**.

## Có gì mới

- **Đặt chỗ 24/7:** bỏ hoàn toàn khung giờ giới hạn cũ; đặt chỗ bất kỳ giờ nào và **hỗ trợ qua đêm** (migration 008 nới 3 CHECK của bảng `reservations`).
- **Vé QR:** payload `P1.<ticket>.<plate>.<epoch_min>.<sig-b64url>` ký **HMAC-SHA256**; khóa 256-bit sinh một lần, lưu trong `app-config.json` cạnh DB (khóa `qr_hmac_key_b64`); app nhân viên lưu khóa trong **Android Keystore** qua màn **"Khóa QR"**; quét bằng camera, xác thực offline.
- **ANPR (đọc biển số):** dùng **ML Kit on-device**, không gửi ảnh lên mạng; chụp thủ công → màn xác nhận/sửa; ghép được biển 2 dòng; có phân loại lỗi (model chưa tải / không thấy chữ / thấy chữ nhưng không khớp biển → hiện text đọc được để **Dùng** hoặc **Sửa**); có đèn flash.
- **Thông báo (V1, local — chưa cần Firebase):** desktop = Windows Toast + scheduler trong main process; mobile = `flutter_local_notifications` + `workmanager`. 4 sự kiện: vé tháng sắp hết hạn (D-3/D-0), giữ chỗ trước 20 phút, bãi đầy (banner in-app + toast nhân viên cooldown 15 phút/khu), ca chưa chốt khi hết ca 30 phút. Quiet-hours 22:00–06:00.
- **Ghi nhớ đăng nhập + Đăng xuất:** desktop có checkbox "Ghi nhớ đăng nhập" (mặc định **TẮT** vì máy quầy dùng chung), mobile mặc định **BẬT**; token 32 byte lưu hash SHA-256 trong `sessions.json`, hạn 30 ngày, xoay vòng single-use, thu hồi khi logout, sai 5 lần khóa 60 giây. Nút **Đăng xuất ở avatar topbar cho mọi vai trò**, kể cả admin. Màn đăng nhập thiết kế lại: **một thẻ duy nhất căn giữa màn hình**.
- **Mobile:** applicationId `vn.baixe.parkingmobile`, APK release **~115 MB** (đã tắt R8/minify vì JDK 25 lỗi R8; có bật core library desugaring), đã ký bằng keystore riêng.
- **Server & cấu hình:** server `https://mqaue7.bot-keep.xyz`, bãi chính **BX-HCM-01 (Bãi xe Hòa Bình)** với lot id `4fxhu2zxfd7nb3k`; 6 user (`admin`, `mai`, `hung`, `an`, `ha`, `luan`) đã gán bãi; cấu hình desktop ở `data/app-config.json` (`pb_url`, `pb_parking_lot`, `qr_hmac_key_b64`).

| Nền tảng | Vai trò | Trạng thái |
|---|---|---|
| 🖥️ Desktop (Electron, Windows) | **Client** tại quầy | ✅ Hoàn thành — local-first (SQLite máy cục bộ) + đăng nhập online-first PocketBase (BE-016/BE-017), vé QR (BE-018), thông báo V1 (BE-021), ghi nhớ đăng nhập (BE-023). |
| 📱 Mobile (Flutter, Android) | **Client** di động | ✅ V1 hoàn thành — customer 5 tabs + staff 4 tabs, SQLite local mirror, **QR + ANPR + thông báo local + ghi nhớ đăng nhập**; APK ký release đã build, **chưa đăng lên GitHub Releases**. |
| ☁️ Server PocketBase | **Server trung tâm** | ✅ Đang chạy — `https://mqaue7.bot-keep.xyz` (schema theo `specs/pb-server-map.json`; bãi chính `BX-HCM-01`, lot id `4fxhu2zxfd7nb3k`). |

> **Ghi chú trung thực:** bản installer trên GitHub Releases (`v0.1.0`) **chỉ có** app desktop phiên bản cũ — **chưa** gồm QR, ANPR, thông báo hay ghi nhớ đăng nhập. Các tính năng đó đã có trong source (build từ source để dùng, installer `v0.2.0` chưa build). Mobile V1 code xong + APK release đã build nhưng chưa có link tải công khai. Đồng bộ dữ liệu 2 chiều (sync) là P2; hiện server mới nối ở tầng đăng nhập.

## Tải & cài đặt

### Desktop Windows (khuyên dùng)

1. Tải installer **`BaiXeThongMinh-Setup-0.1.0.exe`** (82.9 MB) tại
   [GitHub Releases — Bãi xe thông minh v0.1.0](https://github.com/tkhoak6/UngDungQuanLiDoXe/releases/tag/v0.1.0).
   Bản `v0.1.0` này **chưa có** vé QR / ANPR / thông báo / ghi nhớ đăng nhập — muốn dùng, chạy từ source (mục "Chạy dev") hoặc tự build installer mới (`v0.2.0` chưa phát hành).
2. Double-click → SmartScreen hiện "Unknown publisher" (app chưa ký số) → bấm **More info → Run anyway**.
3. Cài per-user, **không cần quyền Admin**. Không cần Node.js, không cần mạng.
4. Lần đầu mở app: DB tự tạo + seed tài khoản demo (xem bên dưới) — đăng nhập `admin` → **đổi mật khẩu NGAY**.

Chi tiết cài/backup/gỡ/build lại: [`specs/distribution-guide.md`](specs/distribution-guide.md).

### Mobile Android

Chưa có file APK trên GitHub Releases. Hai cách lấy bản mobile:

- **Liên hệ tác giả** để nhận file `app-release.apk` (release đã ký keystore riêng, **~115 MB**, applicationId `vn.baixe.parkingmobile`).
- **Tự build từ source** (cần Flutter SDK):

```bash
cd mobile
flutter pub get
flutter build apk --release
# ra: mobile/build/app/outputs/flutter-apk/app-release.apk
```

APK release đang tắt `isMinifyEnabled`/`isShrinkResources` (R8 lỗi trên JDK 25) nên dung lượng lớn; bật `core library desugaring` cho thư viện thông báo. Ký release đọc từ `mobile/android/key.properties` (gitignored).

Tài khoản demo mobile (seed local): customer `0901234567` / `customer123`, staff `staff01` / `staff123`, hoặc "Tiếp tục xem sơ đồ" (guest, không login). Chi tiết: [`mobile/README.md`](mobile/README.md), [`specs/mobile-app.md`](specs/mobile-app.md).

## Kết nối máy chủ online (tùy chọn)

Desktop chạy local-only nếu bỏ trống cấu hình. Để dùng đăng nhập online:

1. Mở app desktop → **Quản lý → Cấu hình → section "Máy chủ PocketBase"**.
2. Nhập **URL server** (mặc định `https://mqaue7.bot-keep.xyz`) và **Parking lot ID** —
   bãi chính là **`BX-HCM-01` (Bãi xe Hòa Bình)**, lot id `4fxhu2zxfd7nb3k`; bãi khác thì xin ID từ `system_admin`
   hoặc tự tra: PocketBase Admin → Collections → `parking_lots` → mở dòng bãi → Copy ID.
3. Bấm **Kiểm tra** (hiện độ trễ) rồi **Lưu**. Badge trạng thái hiện Online/Local.
4. Để trống URL = quay về local-only.

Cấu hình lưu ở `app-config.json` cạnh DB: `pb_url`, `pb_parking_lot`, `qr_hmac_key_b64` (khóa ký vé QR, sinh tự động lần đầu) — dev: `data/app-config.json`; bản cài đặt: `%APPDATA%\parking-desktop\`.

Hành vi đăng nhập (BE-016): **online trước** — thành công thì mirror về local (lần sau
offline vẫn đăng nhập được); rớt mạng/sai pass/chưa có user trên server thì **fallback
local**. Tài khoản bị khóa/sai vai trò thì không fallback. Đăng ký khách mới: tạo local
trước, đồng bộ lên server best-effort (offline vẫn dùng được).

Server hiện có: collection `attendance` (chấm công), field `username` trên `users` (đăng nhập bằng email **hoặc** username), `monthly_passes.status` có thêm giá trị `pending`. Sync dữ liệu nghiệp vụ 2 chiều là P2 — hiện tại giá/cấu hình bãi vẫn lấy từ local.

## App desktop (Windows) — đã hoàn thành

App desktop Windows (Electron + SQLite local-first + React) cho quầy bãi xe: check-in/out, tính phí tự động, vé tháng, đặt chỗ 24/7, chấm công ca trực, báo cáo, thông báo và backup.
Chạy offline hoàn toàn, dữ liệu lưu máy cục bộ, không cần mạng hay server riêng.
Giao diện enterprise data-dense (Ant-inspired, primary `#1677FF`), cửa sổ tối thiểu 1280×720.

## Tính năng chính (theo vai trò)

**Admin (toàn quyền)**
- Cấu hình khu vực / chỗ đỗ / giá giờ-ngày, bật-tắt khu.
- Quản lý users + phân quyền chi tiết 5 flags (`checkin`, `pass_sale`, `report_self`, `profile_self`, `reservation`).
- Báo cáo doanh thu, chi tiết giao dịch (M1), cấu hình bãi xe (M2: tên/logo/giá/**máy chủ PocketBase**), backup/restore DB (M3).
- Quản lý ca làm việc (shifts), xem chấm công, hiệu suất, nhật ký hoạt động.
- **Quản lý → An toàn:** trạng thái quyền thông báo + nút **"Gửi thử"** từng sự kiện (E1–E4).

**Nhân viên**
- Check-in (auto-pick chỗ trống) / check-out + thu phí (tiền mặt/chuyển khoản/thẻ/ví), phí tối thiểu 30 phút = 1 giờ, ≥ 12h tính giá ngày, vé tháng còn hiệu lực = 0đ.
- **Check-out bằng quét QR** (toggle `Quét QR | Nhập tay`, mặc định Quét QR) — xác thực offline bằng khóa HMAC đã lưu; QR sai/giả/hết hiệu lực báo lỗi tại chỗ + fallback nhập tay.
- **Nhập biển số bằng ANPR** (icon camera trong ô Biển số) — ML Kit on-device, luôn có màn xác nhận/sửa trước khi submit.
- Bán / gia hạn vé tháng (gói 1/3/6/12 tháng, gói 12 giảm 10%), xác nhận vé `pending` khi thu tiền tại quầy.
- Xác nhận / hủy đặt chỗ, chấm công vào-ra ca + bàn giao tiền mặt (opening/closing cash, đối soát lệch chỉ cảnh báo), xem báo cáo ca của mình.
- **Thông báo:** bãi đầy (toast cooldown 15 phút/khu), ca chưa chốt khi hết ca 30 phút.
- Xem sơ đồ chỗ trống, tự sửa SĐT/địa chỉ của mình (nếu được phân quyền).

**Khách (guest, không đăng nhập) / Khách hàng (customer, đăng ký SĐT)**
- Guest: xem bản đồ chỗ trống read-only, tự refresh 30s.
- Customer: tự đăng ký bằng SĐT VN 10 số (= username) + mật khẩu ≥ 6 ký tự, đăng nhập, **đặt chỗ 24/7 (kể cả qua đêm)**, tối đa 2 chỗ `pending`/`active`, giữ ~20 phút, hủy chỗ của mình, xem vé tháng của mình, đăng ký vé `pending` chờ staff xác nhận.
- **Vé QR của mình:** vé đang đỗ hiện QR trong tab Vé; vé đã check-out chỉ còn text (tránh quét nhầm vé cũ).
- **Thông báo:** vé tháng sắp hết hạn (D-3 và D-0, tối đa 2 push/vé), giữ chỗ trước 20 phút.

**Mọi vai trò**
- **Ghi nhớ đăng nhập:** desktop mặc định TẮT (máy quầy dùng chung), mobile mặc định BẬT (máy cá nhân); token hạn 30 ngày, dùng một lần rồi xoay vòng.
- **Đăng xuất ở avatar topbar** (desktop) cho tất cả vai trò, kể cả admin — thu hồi token remember-me ngay.

### Vé QR — định dạng & khóa

- Payload: `P1.<ticket_code>.<PLATE_NORM>.<IN_TS>.<SIG>` (dot-separated, không JSON), `SIG = base64url(HMAC-SHA256(key, "P1.<ticket>.<plate>.<ts>"))`.
- `PLATE_NORM` = biển số UPPERCASE, chỉ giữ `[A-Z0-9]`; `IN_TS` = giờ vào dạng epoch phút.
- Khóa 256-bit (`crypto.randomBytes(32)`) sinh lần đầu, lưu trong `app-config.json` cạnh DB — không hardcode, không log, không nhúng vào QR. Backup phải đi cùng `app-config.json`, mất khóa thì mọi QR cũ vô hiệu.
- Máy nhân viên lấy khóa qua kênh đã đăng nhập và lưu vào **Android Keystore** (màn **"Khóa QR"** trong phần Cài đặt của app mobile).
- Chống dùng lại dựa vào trạng thái vé trong DB (`status='parked'`), không dựa vào QR.

### Thông báo trên máy (V1, local)

| Sự kiện | Nội dung | Chống spam |
|---|---|---|
| E1 | Vé tháng sắp hết hạn (D-3, D-0) | Tối đa 2 push/vé; D-0 sau 07:00 |
| E2 | Giữ chỗ trước 20 phút | 1 push/đặt chỗ; im lặng nếu rơi quiet-hours |
| E3 | Bãi đầy | Banner in-app + toast nhân viên cooldown 15 phút/khu |
| E4 | Ca chưa chốt khi hết ca 30 phút | 1 push + 1 banner/ca |

Quiet-hours 22:00–06:00: E1 hoãn tới 06:05, E2 phát silent, E4 ca đêm vẫn phát sau 06:00. Bấm thông báo → nhảy đúng tab + highlight dòng liên quan. FCM remote push là P2.

## Công nghệ

- Desktop: Electron 33 + `better-sqlite3` (local-first, WAL), IPC qua preload.
- Frontend: React 18 + Vite 5 + TypeScript, icons `lucide-react`.
- Backend logic: Node + better-sqlite3 transactions (check-out = update session + spot + insert payment trong 1 transaction).
- Vé QR: `node:crypto` HMAC-SHA256 + `timingSafeEqual`; thông báo: scheduler `setTimeout`/`setInterval` + Windows Toast qua Electron `Notification`.
- Ghi nhớ đăng nhập: token CSPRNG 32 byte, hash SHA-256 trong `sessions.json` (atomic tmp+rename).
- Online: PocketBase JS SDK (`pocketbase@^0.28.2`, auth online-first + mirror local), server mặc định `https://mqaue7.bot-keep.xyz`.
- Mobile: Flutter (single codebase), SQLite local mirror (sqflite), Riverpod + GoRouter; `mobile_scanner` + `qr_flutter` (QR), `camera` + `google_mlkit_text_recognition` (ANPR), `flutter_local_notifications` + `workmanager` (thông báo), `flutter_secure_storage` + `crypto` (remember-me, khóa QR).
- Test: Vitest (fee-calculator 10 case, qr-ticket, notifications, session-store), `tsc --noEmit` typecheck.
- Đóng gói: electron-builder NSIS → `release/BaiXeThongMinh-Setup-<version>.exe`.

## Yêu cầu

- Windows 10/11 64-bit.
- Node.js 20 (đúng ABI Electron 33 — xem `specs/run-report.md`; Node 24 hệ thống bị lệch ABI).
- VS Build Tools workload "Desktop development with C++" (1 lần, để biên dịch `better-sqlite3`).
- Không cần mạng khi chạy app đã cài (trừ khi dùng đăng nhập online).
- Mobile: Flutter SDK (Dart ≥ 3.4) + Android SDK `compileSdk`/`targetSdk` 37, Java 17.

## Chạy dev

Cách nhanh — double-click:

```bat
start-app.bat
```

Để nguyên cửa sổ cmd khi đang dùng app. Đóng cửa sổ Electron là đủ để tắt.

Chạy tay bằng lệnh (mở **cmd**, không dùng PowerShell):

```bat
set "PATH=C:\Program Files\nodejs;%PATH%"
cd /d D:\DA
npm.cmd run dev
```

Lệnh liên quan trong `package.json`:

```bat
npm.cmd run dev             ^(tsc + electron ^. — chạy app^)
npm.cmd run dev:renderer    ^(vite dev server riêng, khi cần^)
npm.cmd run build:all       ^(tsc + vite build^)
npm.cmd run typecheck       ^(tsc --noEmit^)
npm.cmd run test            ^(vitest run toàn bộ^)
npm.cmd run verify:fee      ^(vitest fee-calculator^)
```

Lần đầu chạy dev: DB ở `./data/parking.db` (riêng với bản đã cài), cấu hình `./data/app-config.json`, phiên remember-me `./data/sessions.json`. Nếu báo `Could not locate the bindings file`, xem `specs/run-report.md` § "Bước tiếp theo cho user" (cài VS Build Tools → `npm.cmd rebuild better-sqlite3`).

## Build installer Windows

```powershell
$env:PATH = 'C:\Program Files\nodejs;' + $env:PATH
npm install
npm run dist:win
```

- `npm run dist:win` = `build:all` + electron-builder NSIS → `release/*.exe`.
- `npm run dist` = bản `win-unpacked` (test nhanh không cần cài).
- Nếu binding sai ABI: `npx @electron/rebuild -f -w better-sqlite3`.
- Tăng version: `npm version patch` rồi build lại.
- Lưu ý ký số: installer chưa ký → SmartScreen hiện "Unknown publisher" → bấm **More info → Run anyway**. Cài per-user, không cần quyền Admin.

## Tài khoản demo

| Tài khoản | Mật khẩu | Quyền |
|---|---|---|
| `admin` | `Admin@123` | Toàn quyền |
| `staff01` | `Staff@123` | Nhân viên |

Mobile (seed local): customer `0901234567` / `customer123`, staff `staff01` / `staff123`; admin bị chặn trên mobile (dùng bản desktop).

Trên server PocketBase đã có 6 tài khoản (`admin`, `mai`, `hung`, `an`, `ha`, `luan`) và đã gán bãi chính `BX-HCM-01` — mật khẩu không ghi trong tài liệu, xin từ người quản trị server.

> ⚠️ Đăng nhập `admin` → đổi mật khẩu NGAY (Users → sửa user) rồi mới tạo tài khoản cho từng nhân viên.

DB bản đã cài: `%APPDATA%\parking-desktop\parking.db` (cấu hình `app-config.json` + `sessions.json` cùng thư mục, auto-backup `parking-YYYYMMDD-HHmm.db` giữ 7 bản lúc 03:00). Gỡ app không xóa DB; bàn giao máy mới thì backup rồi xóa tay thư mục này.

## Cấu trúc thư mục

```text
D:\DA\
  start-app.bat        Mở app dev (double-click)
  package.json         Scripts dev/build/dist + config electron-builder
  src/
    main/              Electron main + IPC + SQLite + PocketBase client
      pb-client.ts     Client PocketBase (auth online-first + mapping lot)
      qr-ticket.ts     Ký/verify payload vé QR (HMAC-SHA256)
      notifications.ts Scheduler thông báo E1–E4 + Windows Toast
      session-store.ts Token ghi nhớ đăng nhập (sessions.json)
      fee-calculator.ts, backup-restore.ts, app-config.ts, db.ts
    preload/           Bridge IPC an toàn
    renderer/          React UI (sidebar 240px + topbar 56px)
    shared/            Types + contract dùng chung
  mobile/              App Flutter (Android/iOS): lib/, android/, test/
    lib/data/          ANPR, PocketBase client mobile, kho khóa QR, remember-me
    lib/notifications/ Scheduler + service + widget thông báo local
  specs/*.sql          Schema + seed + migration 002→008
  specs/migration-008-reservations-24h.sql  Đặt chỗ 24/7 + qua đêm
  specs/pb-*.json      Schema + mapping server PocketBase
  build/               icon.ico/icon.png (chữ P trên #1677FF)
  release/             Installer .exe + win-unpacked
  data/                parking.db + app-config.json + sessions.json (dev, không commit)
```

## Tài liệu chi tiết

- Cài đặt / backup / gỡ / build lại: [`specs/distribution-guide.md`](specs/distribution-guide.md)
- Mở app dev (launcher): [`specs/launcher-guide.md`](specs/launcher-guide.md)
- Server PocketBase (import + vận hành): [`specs/pocketbase-guide.md`](specs/pocketbase-guide.md)
- Gộp an toàn với server thật (mapping entity): [`specs/pb-merge-plan.md`](specs/pb-merge-plan.md)
- Backend + auth online + QR + thông báo + remember-me: [`specs/backend-summary.md`](specs/backend-summary.md)
- Vé QR + quét biển số (spec DS-013): [`specs/qr-anpr.md`](specs/qr-anpr.md)
- Thông báo 4 sự kiện (spec DS-014): [`specs/notifications.md`](specs/notifications.md)
- Migration đặt chỗ 24/7: [`specs/migration-008-reservations-24h.sql`](specs/migration-008-reservations-24h.sql)
- Mobile (UX spec + summary): [`specs/mobile-app.md`](specs/mobile-app.md), [`mobile/README.md`](mobile/README.md)
- API + schema + ma trận quyền: [`api-contract.md`](api-contract.md)
- Design tokens + mapping trạng thái: [`DESIGN.md`](DESIGN.md)
- Spec nghiệp vụ gốc: [`specs/parking-app.md`](specs/parking-app.md)
- Khu vực nhân viên (chấm công/phân quyền): [`specs/staff-area.md`](specs/staff-area.md)
- Khu vực khách (đăng ký/đặt chỗ): [`specs/customer-area.md`](specs/customer-area.md)
- Khu vực quản lý M1–M3: [`specs/management-area.md`](specs/management-area.md)
- Báo cáo build/run gần nhất: [`specs/run-report.md`](specs/run-report.md), [`specs/review-report.md`](specs/review-report.md)

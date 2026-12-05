# MO-032 — Build APK luồng vé thật (nối MO-031)

- Build từ commit `099b92b` (MO-031 đã verified: 225 tests + analyze sạch): `flutter analyze` → **No issues found!**; `flutter build apk --release` → `mobile/build/app/outputs/flutter-apk/app-release.apk` (**115.6MB**, 121.260.740 bytes — minify disabled, JDK 25 giữ nguyên, KHÔNG sửa code, KHÔNG đụng desktop/server, KHÔNG upload — @leader tự upload). `verified` (build scope).

---

# MO-031 — Đẩy vé luồng thật (schema server thật, nối MO-029)

## Bối cảnh (REAL-CONTRACT v2 — verify LIVE 06/12/2026, server https://mqaue7.bot-keep.xyz, test 2 tài khoản rác + dọn sạch)

- `users.createRule` đã mở guest customer-only; payload MO-029 đúng (email/name/status).
- `customers`: {parking_lot*, full_name*, phone, user (relation→users)} — customer được tạo profile của chính mình NẾU `phone = auth.phone`. List/view theo link cũ (auth.customer) nên app PHẢI cache server-id từ response create (idmap có sẵn), không list lại được.
- `vehicles`: {parking_lot*, license_plate*, vehicle_type*, customer?} — customer được tạo.
- `monthly_passes`: BẮT BUỘC 9 field {parking_lot*, customer* (id customers), vehicle* (id vehicles), license_plate*, vehicle_type*, price*, start_date*, end_date*, status*}; status CÓ `pending`; customer chỉ được create `status='pending'` (active bị chặn — test đã chứng minh).
- Đọc: A thấy 1 vé mình, B thấy 0, B xem vé A bị chặn, guest thấy rỗng. List passes của mình qua link `customer.user = auth.id` (server đã mở) — KHÔNG cần `users.customer`.

## Body cũ SAI chỗ nào (MO-023)

- `status='suspended'` → server thật bắt `pending` (active bị chặn).
- `customer` = id auth record (users) → phải là id row `customers`.
- `vehicle` optional/bỏ qua → server `vehicle*` required (thiếu → 400).
- Kèm `payment_status/payment_method/pass_type` server không dùng → bỏ (body giờ đúng 9 bắt buộc + note).

## Thay đổi (chỉ `mobile/*`, KHÔNG đụng desktop/server, KHÔNG đổi UI luồng — giữ snackbar MO-024/027)

| File | Sửa |
| ---- | --- |
| `lib/data/server_identity.dart` (mới, pure) | `buildCustomerBody` {lot, full_name, phone, user}; `customersMineFilter` (`user = auth.id`); `vehiclesMineFilter`/`passesMineFilter` (`lot + customer.user = auth.id`); `escapeServerFilterValue`; `serverPassPendingStatus='pending'` |
| `lib/data/remote_pass_push.dart` | `buildMonthlyPassBody` THẬT: `vehicleId` required, `status` luôn `pending`, bỏ `payment_status/payment_method/pass_type`/`created_by`; header comment REAL-CONTRACT v2; `escapePbFilterValue` alias về identity (giữ tương thích) |
| `lib/repos/server_profile_repo.dart` (mới) | `ensureServerCustomer` (idmap `customers`→local user trước → list `user=auth.id` best-effort → create → trùng unique thì tìm lại; thiếu lot/offline/lỗi → null deferred) + `ensureServerVehicle` (idmap → create → trùng biển tìm lại) + cache idmap; best-effort KHÔNG throw |
| `lib/repos/pass_push_repo.dart` | `pushOne(p, {user})` + `retryPending({user})`: thứ tự profile → xe → vé; thiếu cha → deferred (giữ pending, retry sau; thiếu lot → `skippedNoLot`, thiếu xe → `serverError`, chưa login/user null → `skippedNoSession`); body 9 field + pending + prefix; cache idmap passes; ctor + AppDb (cho idmap); KHÔNG còn `_ensureVehicleId` riêng (dùng repo chung) |
| `lib/repos/sync_repo.dart` | `_pushAll/_pushOne` + `serverCustomerId` (ensure 1 lần/vòng; null → vehicles/passes `deferred`); `_pushVehicle` cần cha customers; `_pushPass` cần cha + `vehicle*` bắt buộc (thiếu → deferred, KHÔNG POST thiếu cha), body mới; `_pullVehicles/_pullPasses` filter mới `customer.user = auth.id`; + public `ensureServerProfile(user)` |
| `lib/state/providers.dart` | `passPushRepoProvider` + db; + `serverProfileRepoProvider` |
| `lib/screens/customer_more.dart` | `_submit` truyền `user: me` vào `pushOne` (để ensure cha) |
| `lib/app.dart` | `_maybeLaunchSweep`: `retryPending(user: session)` + `ensureServerProfile(session)` best-effort sau login/register (thiếu lot → deferred, message cũ, KHÔNG báo đỏ) |
| `test/remote_pass_push_mo023_test.dart` | Cập nhật 3 tests body theo REAL-CONTRACT v2 (9 field + pending + vehicle bắt buộc + không còn payment/pass_type) — contract LIVE mới thay §19.3 cũ |
| `test/server_push_real_mo031_test.dart` (mới, 12 tests) | customer body 4 field; pass body 9 field + pending + prefix + customer là id customers; 4 tests filter link mới + escape; 3 tests deferred (thiếu lot/xe/note); 2 tests giữ nguyên loại xe/tháng |

## Luồng sau sửa (theo hợp đồng)

1. Sau login/register → `ensureServerProfile()`: tìm (idmap → list `user=auth.id`) / tạo `customers` {lot, full_name, phone=auth.phone, user=auth.id}, cache id vào idmap; thiếu lot → deferred + message cũ "Đã lưu trên máy — quầy chưa thấy…" (không báo đỏ).
2. Đăng ký vé → `ensureServerVehicle()` (tìm qua idmap → tạo {lot, customer, plate, type}, cache) → POST pass đủ 9 field + `status='pending'` + giữ prefix `[PENDING_REVIEW]` trong note.
3. Thiếu cha → deferred retry (lần mở app sau); pull vé/xe của mình qua `customer.user = auth.id`.

## Giới hạn còn lại (ghi rõ — không phải bug)

1. **`users.customer` link: server không cho tự link** — app KHÔNG đọc/ghi link này; identity đi qua `customers.user = auth.id` + idmap cache (ghi rõ trong code + summary).
2. **Vé giới hạn khu → `zone NULL`** (= mọi khu, passes server không có field zone); quầy đối soát bằng miệng (giữ từ MO-023).
3. **Tên/SĐT/pass_code chỉ trong `note`** (parse best-effort desktop BE-047 đọc cả status + prefix).
4. **1 chiều** — không sync trạng thái duyệt + thanh toán ngược (P2).
5. Chưa cover trên VM: POST thật lên server staging + multi-user A/B như test LIVE (cần mạng + lot + 2 tài khoản thật); migration idmap `customers` trên DB cũ (chạy lại 0 lỗi nhưng chưa có row thật).

## Verification (06/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (225 tests: 213 cũ + 12 mới MO-031)**
- grep `print(|debugPrint(` trong `lib/` → 3 hit đều là tên hàm `fingerprint` (không phải log)
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).

---

# MO-030 — Build lại APK có fix đăng ký (nối MO-029)

- Build từ commit `a0091a8` (MO-029 đã verify): `flutter analyze` → **No issues found!**; `flutter build apk --release` → `mobile/build/app/outputs/flutter-apk/app-release.apk` (**115.6MB**, 121.178.820 bytes, byte-identical với build cùng commit — minify disabled, JDK 25, KHÔNG sửa code, KHÔNG đụng desktop/server, KHÔNG upload — @leader tự upload). `verified` (build scope).

---

# MO-029 — Sửa payload đăng ký khớp schema server (nối syncAccountNow fail)

## Bối cảnh (verify LIST thật 2026-12-06, server https://mqaue7.bot-keep.xyz)

- Collection `users` server: `email` required type=email; `role` required
  (system_admin/parking_manager/staff/customer); `phone` NOT required;
  field tên là `name` (KHÔNG `full_name`); trạng thái là `status` select
  [active/inactive] (KHÔNG `is_active`).
- User mẫu: `admin@quanlydoxe.local` → pattern email `<username>@quanlydoxe.local`.
- Payload cũ SAI 3 chỗ → server 400: thiếu `email`, gửi `full_name`
  (server không có), gửi `is_active` (server không có). User nhập đúng MK
  vẫn "Chưa đồng bộ" + message gây hiểu nhầm "Sai tài khoản hoặc mật khẩu".
- SĐT test `0357310419` chưa tồn tại trên server (TOTAL=0) nên không phải trùng.

## Thay đổi

| File | Sửa |
| ---- | --- |
| `lib/data/pb_auth_remote.dart` | `registerCustomerBody()` pure mới: `email: <SĐT>@quanlydoxe.local` (`serverEmailDomain` + `customerServerEmail()`), `name` (= fullName), giữ kèm `full_name` (= name, xem quyết định), `status: 'active'` THAY `is_active`, giữ `username/phone/role=password/passwordConfirm`; `pbRegisterCustomer` dùng builder; `_mapClientError(e, {isRegister})` — register 400 non-unique → `REGISTER_REJECTED` "Máy chủ từ chối tạo tài khoản (…)" (chi tiết field đầu từ `_firstValidationDetail`), login 400 giữ `WRONG_PASSWORD` MO-006; `fromRecord` đọc `name`→fallback `full_name`, `status`→fallback `is_active`, map role server `system_admin→admin`/`parking_manager→staff`; header comment cập nhật schema verify |
| `lib/core/auth_messages.dart` | case `REGISTER_REJECTED`: giữ message rõ, KHÔNG gộp WRONG_PASSWORD |
| `test/auth_register_payload_mo029_test.dart` (mới, 12 tests) | payload đủ email/name/status/role + không có `is_active` + giữ `full_name` + trim; validator pass tên "khoa"/SĐT `0357310419`; `fromRecord` schema mới/cũ/map role; `friendlyAuthMessage` REGISTER_REJECTED |

## Quyết định (ghi rõ theo contract)

- **Giữ `full_name` kèm `name`**: PB bỏ qua field lạ khi create → payload
  tương thích cả schema cũ (`full_name`) lẫn mới (`name`), không lỗi.
  `is_active` thì BỎ hẳn (thay bằng `status`) vì server không có field này
  và schema cũ cũng không cần khi đã có `status` (fallback đọc vẫn giữ).
- **401/403 giữ `WRONG_PASSWORD`** (login sai MK thật); chỉ 400 ở luồng
  register mới tách thành `REGISTER_REJECTED`. Login 400 giữ nguyên MO-006
  (PB gộp auth fail thành 400).
- KHÔNG đổi flow login/sync, KHÔNG đụng desktop, KHÔNG chạy app.

## Verification (06/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (213 tests: 201 cũ + 12 mới MO-029)**
- grep `print(|debugPrint(` trong 2 file sửa → 0 match
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).
- Chưa cover trên thiết bị thật (ghi rõ cho QA): `syncAccountNow` với SĐT
  `0357310419` + MK đúng lên server thật, nút "Đồng bộ" tắt cờ pending.

---

# MO-014 — ANPR quét biển số V1b (nối DS spec qr-anpr + MO-009)

## Quyết định (đọc `./specs/qr-anpr.md` §2 trước khi code)
- **100% on-device** ML Kit Text Recognition (Latin): chụp thủ công 1
  frame/lần (không stream realtime — pin + RAM 3GB), timeout 8s, ảnh tạm
  xóa trong `finally`, không gửi mạng, không log ảnh.
- V1 **KHÔNG tự sửa OCR** (tránh "sửa sai thành sai khác"): chỉ gợi ý
  fuzzy 1 ký tự ("Ý bạn là …?" 1-tap). Mọi kết quả qua màn confirm/sửa
  tay trước khi điền form; luôn giữ nhập tay làm fallback chính.
- Dùng `camera` (viewfinder + overlay 3:1 + torch + nút Chụp 56dp) thay
  vì `image_picker` (không custom overlay/torch được). `mobile_scanner`
  chỉ bọc QR — không tái dùng cho ANPR (nó không cho frame tĩnh).
- Không có `ios/` trong repo → copy NS Camera text ghi sẵn trong spec §3,
  P2 bổ sung khi mở build iOS.

## File đã tạo/sửa (chỉ `mobile/`, không đụng desktop/Electron)
| File | Thay đổi |
|---|---|
| `pubspec.yaml` | + `camera` 0.12.2, `google_mlkit_text_recognition` 1.0.2 (`flutter pub add`; dùng lại `permission_handler` đã có) |
| `lib/core/anpr.dart` (mới, pure) | `normalize` (UPPER + chỉ [A-Z0-9]), `vnPlate` (`^(\d{2}[A-Z]{1,2})(\d{4,6})$`, 7–10 ký tự), `parse`, `display` (chèn "-" sau cụm chữ, DB vẫn UPPERCASE), `extractCandidates` (match theo dòng → token → ghép cụm 2–4 token kề, giữ thứ tự, khử trùng — chịu được OCR tách "51h-123.45" thành 4 mảnh), `suggest` (fuzzy 1-edit 0↔O/D, 1↔I/L, 8↔B, 5↔S, 2↔Z; đã hợp lệ → null) |
| `lib/data/anpr_recognizer.dart` (mới) | Interface `AnprRecognizer` (`recognize`/`close`) + `MlKitAnprRecognizer` (Latin, `InputImage.fromFilePath`) — tách để test mock không cần camera/model |
| `lib/screens/anpr_sheet.dart` (mới) | `openAnprSheet()` → bottom sheet 90%: rationale Việt → system prompt → viewfinder 280 + overlay 3:1 (Primary 2dp, bo 8) + Chụp 56dp + torch/đóng 48dp + "Nhập tay". Chụp → ML Kit (8s) → 0 ứng viên: warning inline ở lại camera; 1: màn confirm (TextField sửa + gợi ý fuzzy live + "Điền vào form"); nhiều: radio list mono 18 + "Điền". Recognizer init khi mở sheet, `close()` + camera dispose khi đóng; từ chối 1 lần → đóng sheet (về nhập tay); vĩnh viễn → "Mở Cài đặt"; kIsWeb → text-only + nhập tay. Copy Việt + semanticLabel theo spec §3/§5 |
| `lib/widgets/plate_field.dart` (mới) | `PlateField`: TextField mono 18 + suffix camera 48dp + helper "Kiểm tra lại biển số…" sau quét + gợi ý fuzzy live (hoãn post-frame để không setState giữa build — an toàn với prefill trong FutureBuilder, giữ focus như MO-013). Quét xong: điền display-form + toast "Đã điền … — kiểm tra lại." + focus field. Hủy/lỗi → null, giữ nhập tay |
| `lib/screens/staff_ops.dart` | Ô biển số check-in → `PlateField` (giữ helper cũ + `next`) |
| `lib/screens/customer_main.dart` | Đặt chỗ: mode 1 xe → `PlateField`; mode dropdown (>1 xe) → thêm nút "Quét biển số" 48dp (`_scanIntoPlates`: khớp xe có sẵn thì chọn, biển lạ → custom + điền) |
| `lib/screens/customer_more.dart` | Đăng ký vé P3 Section B → `PlateField` |
| `test/anpr_mo014_test.dart` (mới, 18 tests) | normalize/parse-valid/sai/display/extract (đơn, tách token, đa biển, rỗng, thường+gạch, vụn 4 token)/suggest (hợp lệ→null, S→5, B→8, sai >1→null)/mock recognizer 2 tests |

## Luồng ANPR (theo hợp đồng)
- Bấm camera cạnh ô biển số → rationale → viewfinder + Chụp → on-device
  → confirm/sửa (gợi ý fuzzy, không tự sửa) → điền form + toast + focus.
  Từ chối/quá timeout/fail → về nhập tay, không kẹt.
- Offline 100% (model bundle theo app). Không key, không mạng, không
  thay đổi submit/validate hiện có (`Validators.plate` vẫn chốt ở submit).

## Verification (11/11/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (69 tests: 51 cũ + 18 mới MO-014)
- grep `print(|debugPrint(` trong `lib/` → 0 match
- KHÔNG chạy app, KHÔNG đụng desktop/Electron (theo contract).
- Test thiết bị thật: **PENDING user** (camera + ML Kit cần device thật;
  widget/unit đã pass trên VM).

---

# MO-012 — Đặt nhanh 1 chạm + 24/24 mobile (nối BE-019 + FE-023)

## Quyết định (đọc spec trước khi code)
- Desktop `MyReservationsPage.tsx` (FE-023) vẫn kẹp khung 06:00–22:00
  (`OPEN_MIN/CLOSE_MIN`, `quickTooLate`, note "Đã rút còn…", "quay lại sáng
  mai"); mobile theo hợp đồng MO-012 **bỏ toàn bộ**: KHÔNG clamp/khóa theo
  giờ, KHÔNG chữ 06:00–22:00, chạy 24/24 như BE-019.
- Quy tắc BE-019 áp nguyên: `end <= start` = qua đêm (+24h), duration
  15p–4h, hết hạn = **giờ kết thúc + 20p** (datetime đầy đủ, tràn ngày —
  VD 23:00→01:00 hết hạn 01:20 hôm sau), `date` = ngày bắt đầu (= today),
  quá khứ >15p mới lỗi, quota 2 pending|active/ngày giữ nguyên.
- DB local (`app_db.dart` bảng `reservations`) KHÔNG có CHECK khung giờ
  nên INSERT qua đêm / 15–59p chạy ngay, không chờ migration-008
  (migration-008 chỉ cần cho SQLite desktop).

## File đã tạo/sửa (chỉ `mobile/`, không đụng desktop/Electron, không chạy app)
| File | Thay đổi |
|---|---|
| `lib/core/validators.dart` | `slot()`: XÓA check `fromMin < 6:00` / `toMin > 22:00`; `toMin == fromMin` → "Giờ kết thúc phải sau giờ bắt đầu."; duration qua đêm (+24h khi `end <= start`) 15p–4h → "Mỗi lượt giữ chỗ từ 15 phút đến 4 giờ."; quá khứ >15p → "Giờ bắt đầu đã qua — vui lòng chọn khung giờ khác." (giữ check cùng ngày) |
| `lib/core/reservations.dart` (mới, pure) | `isOvernight`, `reservationDurationMin` (qua đêm +24h), `hhmm` (vòng 24h), `fmtDur`, `startEndOf` (end qua đêm +1 ngày), `stampOf` ('YYYY-MM-DD HH:MM:SS'), `minutesToExpiry` (countdown từ `expires_at`, null khi parse lỗi) |
| `lib/repos/customer_repo.dart` | `createReservation` + param `plate` (normalize + validate, lưu vào `license_plate` — cũ ghi `''` nên check-in không đối soát được); end qua đêm qua `startEndOf`; **`expires_at` = giờ kết thúc + 20p** (cũ `now+20p` sai khi quick đặt dài/quá đêm); message hết chỗ → "Khu vừa hết chỗ giữ — chọn khu khác." (Warning tone như spec); quota/sweep/capacity giữ nguyên |
| `lib/screens/customer_main.dart` | Viết lại `ReservationsScreen`: mode mặc định **đặt nhanh** (`_quick=true`) — Khu (dropdown availability, còn chỗ, disable khu hết) + Biển số (prefill xe đầu tiên từ `myVehicles`; >1 xe → dropdown + "Biển số khác…") + chips 1/2/3/4h (default 2h) + dòng "Bắt đầu: ngay bây giờ (HH:MM) → kết thúc dự kiến HH:MM (X giờ)" (+ "· qua đêm") + nút **"Giữ chỗ ngay"** (start = now chốt lúc bấm, KHÔNG ô nhập giờ, KHÔNG disable theo giờ). Link **"Chỉnh giờ chi tiết"** ↔ "Về đặt nhanh"; form tay Từ/Đến (`showTimePicker` mọi giờ, qua đêm được, dòng "X giờ · qua đêm (sang hôm sau)" / cảnh báo "mỗi lượt 15 phút–4 giờ"). List "Giữ chỗ của tôi": badge Giữ chỗ/Sắp hết (≤15p)/Đã nhận/Xong/Hết hạn + countdown "Hết hạn sau Np · Hết hạn lúc HH:MM" (quá hạn → "Đã quá giờ hẹn — hệ thống sẽ tự hủy") tick 30s + poll 60s + Copy mã + Hủy (dialog xác nhận) + "Đặt lại" (nạp giờ vé cũ vào form tay). Success sheet: mã mono + "(qua đêm)" + hết hạn đầy đủ + Copy mã. Quota ≥2 → dòng cảnh báo + repo chặn chốt. XÓA toàn bộ chuỗi 06:00–22:00/clamp/`quickTooLate` |
| `test/validators_test.dart` | Slot test viết lại theo BE-019 (15p ok, <15p chặn, qua đêm 23:00→01:00 ok, 21:00→23:00 ok, start==end chặn, quá khứ >15p chặn / ≤15p cho qua) |
| `test/reservations_mo012_test.dart` (mới, 5 tests) | Duration cùng ngày/qua đêm, hhmm vòng 24h, fmtDur, startEndOf + expires tràn ngày (01:20 hôm sau), minutesToExpiry countdown/âm/null |

## Hành vi qua đêm (theo hợp đồng)
- 23:30 đặt nhanh 2h → start 23:30 hôm nay, end 01:30 **hôm sau**, hết hạn
  01:50 hôm sau; card hiện "23:30–01:30" + countdown đếm từ `expires_at`
  (không kẹt ở `end_time` cùng ngày như BE cũ); sweep `pending →
  expired` đúng cả qua đêm (so `expires_at < datetime('now')`).
- Đêm nào cũng đặt được — không còn "bãi sắp đóng cửa, quay lại sáng mai".

## Verification (11/11/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (44 tests: 39 cũ + 5 mới MO-012)
- grep `print(|debugPrint(` trong `lib/` → 0 match
- KHÔNG chạy app (theo contract). KHÔNG đụng desktop/Electron.

---

# MO-010 — Sửa đăng ký offline-first (implementation summary)

## Triệu chứng (user báo, nối MO-003)
- Mở màn Đăng ký → banner đỏ "Không kết nối được máy chủ. Thử lại sau."
  chặn ngay từ đầu dù nhập đủ SĐT/họ tên/mật khẩu. Server PocketBase thật
  đang tạm gác (merge paused) nên rớt mạng/timeout là bình thường.
- Nguyên nhân gốc: `registerCustomer` cũ remote-FIRST — mọi lỗi server
  không phân loại (`_mapClientError` default → PB_ERROR, PHONE_TAKEN +
  login lại fail, timeout…) đều `throw AuthException` ra UI thành banner
  đỏ chặn luồng, dù tài khoản local hoàn toàn tạo được.

## Fix (chỉ `mobile/`, không đụng login/desktop, không chạy app)
| File | Thay đổi |
|---|---|
| `lib/repos/hybrid_auth_repo.dart` | `registerCustomer` local-TRƯỚC: tạo local → `unawaited(_syncNewAccountToServer(...))` → trả `AuthSource.local` ngay. Sync nền best-effort tuyệt đối (catch-all + `dev.log`, không throw): ok → `_mirrorLocal`; `PbOfflineException` → pending; `PHONE_TAKEN` → thử `_remoteLoginAndMirror`; lỗi khác → pending. Thêm param inject `remoteRegister` (default `_defaultRemoteRegister` wrap `pbRegisterCustomer`) chỉ phục vụ test online-fail không cần mạng. Login giữ nguyên (remote-first + fallback local đúng, MO-006). |
| `lib/screens/auth.dart` | Register success: luôn vào app ngay (session set); `AuthSource.local` → note vàng `_PendingSyncNote` (warningTint/border, icon `cloud_off`, không nút Thử lại) + SnackBar "Đã lưu trên máy, sẽ đồng bộ…". Banner đỏ chỉ còn cho lỗi local thật (SĐT trùng trên máy, validation). Import `hybrid_auth_repo.dart` cho `AuthSource`. |
| `test/auth_register_mo010_test.dart` (mới, 5 tests) | `_FakeAuthRepo` in-memory (không chạm sqflite/mạng): offline tạo local + source local; online rớt mạng (`PbOfflineException`) vẫn pass local + sync đã chạy; online `PB_ERROR` vẫn pass local không throw; trùng SĐT trên máy → `PHONE_TAKEN`; SĐT sai → `INVALID_PHONE` trước khi đụng server. |
| Profile (`customer_profile.dart`) | Không đổi — badge "Ngoại tuyến (local)" đã hiện sẵn = chỉ báo pending-sync bền vững trong app. `server_settings.dart` (test kết nối tường minh) giữ banner đỏ là đúng. |

## Hành vi sau sửa
- **Offline**: nhập đủ → tạo tài khoản local → vào app ngay + note vàng "chưa đồng bộ lên máy chủ".
- **Online fail** (server gác/timeout/500): y hệt offline — không banner đỏ, sync nền pending.
- **Online ok**: vào app ngay local-first; sync nền mirror quyền/fullName từ server.
- **Lỗi thật**: SĐT đã có trên máy / sai định dạng / MK yếu → banner đỏ như cũ.

## Verification (11/11/2026, Flutter 3.47.9)
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (39 tests: 34 cũ + 5 mới MO-010)
- grep `print(|debugPrint(` trong `lib/` → 0 match (`dev.log` không tính).
- KHÔNG chạy app (theo contract).

---
# MO-009 — QR mobile V1a (implementation summary)

## Quyết định phương án (đọc spec + backend-summary trước khi code)
- Mobile KHÔNG gọi IPC desktop (khác máy). Khách KHÔNG ký QR (key không
  nằm trên máy khách). Ký chỉ xảy ra trên **staff device** lúc check-in
  (thiết bị quản lý, đúng spec §1.2) bằng key trong secure storage.
- `qr_text` **persist vào DB local** (`parking_sessions.qr_text`, v3) lúc
  check-in → khách render QR **offline** bằng qr_flutter (đúng spec §4).
  Không key lúc check-in → `qr_text` NULL → card text-only (mã vé + biển
  số + ghi chú "QR sẽ hiện khi có mạng") — đúng fallback spec §1.4.
- Nguồn key V1a: nhập 1 lần ở màn Tôi → Khóa QR (dán base64 từ quản trị
  viên đọc `auth:qr-key` desktop). P2: fetch qua API khi có link server.

## File đã tạo/sửa (chỉ `mobile/`, không đụng desktop/Electron)
| File | Thay đổi |
|---|---|
| `pubspec.yaml` | + `qr_flutter`, `mobile_scanner`, `permission_handler`, `flutter_secure_storage`, `crypto` (`flutter pub add`) |
| `lib/core/qr_ticket.dart` (mới) | Pure Dart mirror 1-1 `src/main/qr-ticket.ts`: normalize (chỉ giữ [A-Z0-9]), epoch_min (stamp DB coi như UTC), sign HMAC-SHA256 base64url-43, verify format/version/HMAC + constant-time compare, `messageFor` Việt, `isValidKeyB64` |
| `lib/data/qr_key_store.dart` (mới) | Keystore/Keychain wrapper (`qr_hmac_key_b64`, `qr_key_id`), KHÔNG plain prefs |
| `lib/repos/qr_repo.dart` (mới) | `signForSession` (có key→ký+lưu, không key→null, không chặn check-in); `verify` (SIG offline + đối soát DB: NOT_FOUND/PLATE_MISMATCH/ALREADY_USED kèm giờ) |
| `lib/db/app_db.dart` | v2→v3: `ALTER TABLE parking_sessions ADD COLUMN qr_text TEXT` (idempotent); `_create` đã có cột |
| `lib/models/entities.dart` | `SessionRow.qrText?` (optional, không vỡ constructor cũ) |
| `lib/repos/customer_repo.dart` | + `myParkedSessions` (mine-only, status parked — QR vé cũ không bao giờ vẽ) |
| `lib/widgets/qr_views.dart` (mới) | `ParkedTicketCard` (QR 160 nền trắng), `TicketQrSheet` (full-screen 240), `CheckinQrView` (success sheet 200) |
| `lib/screens/qr_scanner_sheet.dart` (mới) | Rationale Việt trước system prompt, permanently-denied → Mở Cài đặt, torch 48dp, timeout 30s gợi ý nhập tay, quét trúng → haptic + đóng camera + trả raw |
| `lib/screens/staff_ops.dart` | Check-in success sheet gắn QR (ký ngay sau insert); Thu phí thêm segmented [Quét QR\|Nhập tay] default quét + nút Quét lại + inline Danger banner |
| `lib/screens/customer_more.dart` | Tab Vé: section "Vé đang dùng" (loading/error/empty đủ states) + tap → bottom sheet QR |
| `lib/screens/customer_profile.dart` | Màn Tôi (staff): card "Khóa QR" — trạng thái + dán/lưu/xóa key (validate 32 bytes) |
| `lib/state/providers.dart` | + `qrKeyStoreProvider`, `qrRepoProvider` |
| `android/.../AndroidManifest.xml` | `CAMERA` permission + `camera` feature `required=false`. Không có `ios/` trong repo → ghi chú P2 (copy §3 đã có sẵn trong spec) |
| `test/qr_ticket_mo009_test.dart` (mới) | 12 tests: vector chéo node:crypto, tamper biển/sig, sai key, version lạ, format/dài, messageFor Việt mọi reason, isValidKeyB64 |

## Luồng offline/online QR mobile (ghi rõ theo hợp đồng)
- **Online hay offline, hiện QR khách**: luôn offline được (qr_text đã lưu local, qr_flutter render, không cần mạng) — đúng spec §4.
- **Quét + verify staff offline**: SIG bằng key trong secure storage; check `status` trong DB local (parked/đã dùng). Thu offline → `pending_sync=1`; online đối soát lại (vé đã dùng → flag NEED_REVIEW — việc của P2 sync, V1 chỉ gắn cờ local).
- **Chưa có key trên máy**: quét mở được nhưng verify trả NO_KEY ("Chưa có khóa xác thực — đăng nhập khi có mạng 1 lần.") + fallback nhập tay.
- **Key provisioning V1a**: thủ công 1 lần (dán base64). KHÔNG bundle key vào app, KHÔNG log key (grep print = 0).

## Verification (11/11/2026, Flutter 3.47.9)
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (34 tests: 22 cũ + 12 mới MO-009)
- grep `print(|debugPrint(` trong `lib/` → 0 match
- `flutter build web --release` → √ Built build\web (scanner guarded `kIsWeb` → text-only + nhập tay)
- KHÔNG chạy app (Leader chạy)

---
# MO-006 — Sửa login staff mobile (implementation summary)

## Nguyên nhân gốc (user báo: khoa01/khoa01 desktop OK, mobile web báo "Sai mật khẩu")
1. **2 DB độc lập, user khác nhau**: desktop dùng `D:/DA/data/parking.db`
   (bcrypt, `src/main/auth.ts:158`); mobile web dùng IndexedDB qua
   `sqflite_common_ffi_web` + scheme `demo:<pw>` (`lib/repos/auth_repo.dart:60`).
   Seed mobile (`lib/db/app_db.dart:_seed` cũ) chỉ có admin/staff01/customer —
   **không có `khoa01`** (grep `khoa01` toàn repo code = 0 match: user này được
   tạo runtime trên desktop, chỉ sống trong parking.db). Query local username
   không match → local NOT_FOUND là đúng bản chất.
2. **Nhánh hybrid nuốt lỗi gây hiểu lầm**: PB-first
   (`lib/repos/hybrid_auth_repo.dart:47-54` cũ) — PB gộp "không tồn tại + sai
   MK" thành WRONG_PASSWORD (`lib/data/pb_auth_remote.dart:172-181`); khi
   local cũng lỗi, code cũ rethrow lỗi PB → `_friendly` map WRONG_PASSWORD →
   banner "Sai mật khẩu. Thử lại." dù thực tế user không tồn tại trong DB mobile.

## Fix (chỉ `mobile/`, không đụng desktop, không ép PB — merge PB tạm gác)
- `lib/db/app_db.dart`: thêm `DemoStaffSeed` + `demoStaffSeeds`
  (staff01 giữ nguyên + **khoa01/khoa01** khớp plaintext desktop); `_seed`
  dùng `_ensureDemoStaff`; bump version 1→2 + `onUpgrade` idempotent cho DB
  đã tạo (kể cả IndexedDB web) — cài mới và máy cũ đều login được.
- `lib/repos/hybrid_auth_repo.dart`: thêm pure
  `resolveRemoteFailure(remote, local)` — local NOT_FOUND thắng (báo đúng
  "không tồn tại"), còn lại giữ lỗi remote (gộp vì bảo mật); `dev.log`
  ghi `remote=/local=/→` code để debug phân biệt (không log secret).
- `lib/core/auth_messages.dart` (mới): `friendlyAuthMessage` public, test được;
  copy NOT_FOUND → "Tài khoản không tồn tại trên thiết bị này. Khách đăng ký
  bằng SĐT, nhân viên liên hệ quản trị viên." `lib/screens/auth.dart` dùng lại.
- `test/auth_login_mo006_test.dart` (mới, 9 tests): seed chứa khoa01 + giữ
  staff01 + password qua `Validators.password`; 3 case resolveRemoteFailure;
  3 case message copy.

## Giới hạn đã ghi rõ (trong code + báo Leader)
- Chỉ các staff liệt kê trong `demoStaffSeeds` mới login được cả 2 app ở phạm
  vi local. Staff tạo mới trên desktop (runtime, bcrypt) KHÔNG tự sang mobile.
- Đồng bộ thật + scheme bcrypt thống nhất chờ PB-merge (ngoài scope MO-006).

## Verification (11/11/2026, Flutter 3.47.9)
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (22 tests: 13 cũ + 9 mới MO-006)
- grep `print(|debugPrint(` trong `lib/` → 0 match (`dev.log` không tính).
- KHÔNG chạy app (Leader chạy).

## Web SQLite (đã có từ trước, kiểm tra lại OK — MO-004 thực ra đã apply)
- `pubspec.yaml:19`: `sqflite_common_ffi_web: ^1.2.2` (giữ `sqflite` cho mobile).
- `lib/db/app_db.dart:4-5`: conditional import
  `db_factory_init_stub.dart if (dart.library.js_interop) db_factory_init_web.dart`
  → compile-time web detection (tương đương `kIsWeb`, chuẩn cho sqflite web).
- `lib/db/db_factory_init_web.dart`: `databaseFactory = databaseFactoryFfiWeb`
  (SQLite/WASM + IndexedDB, SharedWorker). `db_factory_init_stub.dart`: no-op mobile.
- `web/sqlite3.wasm` + `web/sqflite_sw.js` có sẵn, build copy sang `build/web/`.

## Không đổi code trong task này (không cần — analyze/test/build đều pass)

## Verification (10/11/2026, Flutter 3.47.9)
- `flutter pub get` → Got dependencies!
- `flutter analyze` → No issues found!
- `flutter test` → All tests passed! (13 tests: fee, validators, widget)
- `flutter build web --release` → √ Built build\web
- `build/web/main.dart.js` 3.131.690 bytes TỒN TẠI; `index.html` không chứa DEBUG.
- grep `print(|debugPrint(` trong `lib/` → 0 match.
- APK: bỏ qua (không có Android SDK) theo contract.

---

# MO-017 — Cải thiện tỉ lệ nhận diện ANPR (nối MO-014, case screenshot 00:13)

## Chẩn đoán lại bằng chứng thật (đính chính giả thuyết Leader)

- Giả thuyết "model tải qua Play Services, cần mạng lần đầu" là **SAI với
  plugin đang dùng** (xác minh bằng source, không đoán):
  `google_mlkit_text_recognition 1.0.2` (pub cache) → Android dùng
  `com.google.mlkit:text-recognition:16.0.1` (**bundled**, model đi kèm
  APK, không phải thin-client Play Services), iOS bundle
  `LatinOCRResources`. Latin KHÔNG cần tải thêm, KHÔNG cần mạng lần đầu.
- Kênh native chỉ có `vision#startTextRecognizer` / `vision#close…` → **API
  KHÔNG có pre-check trạng thái model** → đi nhánh "bắt lỗi/timeout" theo
  đúng contract ("nếu API hỗ trợ HOẶC bắt lỗi").
- Nguyên nhân rỗng khả dĩ nhất ở case user: ảnh đêm thiếu sáng/nhòe +
  timeout khởi tạo lạnh lần đầu (8s), hoặc OCR full-frame bỏ sót biển 2
  dòng nhỏ. Code cũ gộp tất cả thành 1 message "Chưa đọc được" gây hiểu lầm.
- File `./specs/qr-anpr.md` (§2) được các summary cũ trích dẫn **không tồn
  tại** trong `mobile/specs/` — task này bám contract MO-017 + code hiện có.

## Quyết định (chỉ `mobile/`, không đụng desktop, không chạy app)

| File | Thay đổi |
|---|---|
| `lib/core/anpr.dart` | + `AnprFailureKind` (engine/timeout/empty/unmatched) + `classify({error, text})` (lỗi thắng trước text) + `hintFor(kind, {torchOn})` (copy Việt riêng từng nguyên nhân, empty gợi ý flash khi torch tắt) + `bestEffort` (dòng có chữ đầu → normalize, cắt 10) + `ocrSnippet` (gộp whitespace, cắt 48 + …) + `extractCandidates` ghép **cặp dòng kề** (biển 2 dòng "65-AB/829.65" → `65AB82965`; dòng rác ghép vào quá dài/sai pattern tự rớt) + `AnprCrop`/`CropBox` (tỉ lệ overlay canh giữa → pixel, kẹp biên, vô lý → null/full-frame fallback). Toàn pure, test được |
| `lib/data/anpr_recognizer.dart` | + `AnprEngineException(code, message)` — `MlKitAnprRecognizer.recognize` wrap `PlatformException` (`TextRecognizerError` từ Kotlin) + `Exception` → typed, giữ message gốc; comment ghi rõ bằng chứng bundled + không có API pre-check |
| `lib/screens/anpr_sheet.dart` | `_capture`: `TimeoutException` → hint timeout; `AnprEngineException`/lỗi khác → hint engine; text rỗng → hint empty (+torch); có chữ không khớp biển → sang confirm với `_rawOcr` (banner "Máy đọc được: …" + field prefill best-effort để sửa/dùng) thay vì rớt "Chưa đọc được". Nút chính thành **"Thử lại"** sau thất bại. "Chụp lại" ở confirm/pick reset `_rawOcr`. Giữ nguyên: xóa frame trong `finally`, không gửi mạng, "Nhập tay" luôn sẵn |
| `test/anpr_mo017_test.dart` (mới, 23 tests) | classify 5 (timeout/engine/empty/unmatched/lỗi-thắng-text) + hintFor 4 + bestEffort/snippet 3 + cross-line 5 (gồm case screenshot + không ảo từ 2 biển kề dòng + hồi quy MO-014) + AnprCrop 4 + engine typed 2 (recognize trên VM → `AnprEngineException`) |
| Crop byte ảnh thật | **HOÃN sang P2** (ghi rõ, không stub): cần thêm dep `image` + đo trên thiết bị thật; `AnprCrop` đã sẵn công thức + test để P2 dùng ngay. Không đáng đổi lockfile khi chưa đo được lợi ích |

## Verification (12/11/2026)

- `flutter analyze` → **No issues found!** (toàn dự án)
- `flutter test` → **All tests passed! (115 tests: 92 cũ + 23 mới MO-017)**
- grep `print(|debugPrint(` trong `lib/` → 0 match
- KHÔNG chạy app (theo contract)

## Cần test thiết bị thật (chưa cover — ghi rõ cho QA)

- Timeout 8s lần đầu/khởi tạo lạnh + ảnh đêm thật (thiếu sáng/nhòe/rung).
- Nhánh engine thật (`TextRecognizerError` native) — VM chỉ mô phỏng bằng
  MissingPluginException.
- Crop byte vùng overlay (P2) + đo có tăng tỉ lệ đọc biển 2 dòng xa không.
- Torch auto-suggest chỉ là gợi ý text — chưa tự bật flash.

---

# MO-018 — Mobile ghi nhớ đăng nhập local (nối BE-023 concept)

## Quyết định (chỉ `mobile/`, KHÔNG gọi IPC/API desktop, KHÔNG chạy app)

- Học concept BE-023 (`specs/backend-summary.md` §BE-023 — đọc TRỰC TIẾP):
  token 32 bytes → base64url 43 ký tự, lưu **hash-only (SHA-256 hex)**,
  **single-use (xoay vòng mỗi lần dùng)**, hạn **30 ngày**, trần
  **5 token/user**, **thu hồi khi logout**. TRIỂN KHAI PHIÊN BẢN LOCAL.
- Khác biệt cố ý vs desktop: token THÔ trong Keystore/Keychain
  (`flutter_secure_storage`, đã có dep) + hash trong bảng
  `remember_tokens` của chính DB local (thay vì `sessions.json` cạnh DB
  desktop). KHÔNG brute-force counter như BE-023: token nằm trong secure
  storage gắn device-unlock OS — cầm DB mà không có token thô thì không
  resume được (chỉ có hash).
- **Checkbox "Ghi nhớ đăng nhập" default ON** (quyết định ghi rõ): mobile
  là máy cá nhân; token đã bọc secure storage + xoay vòng + thu hồi khi
  logout. Tắt = phiên chỉ tới khi thoát app (và thu hồi token cũ nếu có).
- Đăng ký cũng remember luôn (default ON như login, không checkbox riêng).

## File đã tạo/sửa

| File | Thay đổi |
|---|---|
| `lib/data/remember_session_store.dart` (mới) | `RememberBackend` (secure/Memory cho test) + `RememberSessionStore`: `generateToken/tokenHash/fingerprint/isExpired` (pure, `crypto` sẵn có), `saveSession` (prune hết hạn + trần 5 → INSERT → ghi 4 key secure), `readStored`, `isTokenKnown`, `clearDevice`/`clearSecureOnly` (thu hồi, best-effort). `checkResume` + `resumeMessage` pure (test được, không sqflite): thứ tự hết hạn → token lạ → user mất → khóa → đổi pass → ok |
| `lib/db/app_db.dart` | v3 → **v4**: bảng `remember_tokens(token_hash PK, user_id FK CASCADE, expires_at, created_at)` + index; `_create` + `_upgrade` idempotent (`IF NOT EXISTS`) |
| `lib/repos/auth_repo.dart` | + `userRowById/findById/passwordHashOf` — resume verify FRESH (không tin session cũ, mirror `establishSessionFromUserId` BE-023) |
| `lib/repos/hybrid_auth_repo.dart` | + `RestoreAttempt` (none/ok/failed) + `persistRememberMe/clearRemembered/restoreRemembered` (verify → xoay single-use → source remote nếu PB còn token, sync không gọi mạng lúc mở app) |
| `lib/state/providers.dart` | + `resumeNoticeProvider` (message bắt login 1 lần) + `sessionRestoreProvider` (chạy 1 lần lúc mở app) |
| `lib/state/session_actions.dart` (mới) | `signOut(ref)` tập trung: thu hồi remember + logout PB + null session — mọi nút Đăng xuất PHẢI qua đây |
| `lib/app.dart` | Splash "Đang mở…" trong lúc verify token (không nháy màn guest trước khi resume xong) |
| `lib/screens/auth.dart` | Checkbox "Ghi nhớ đăng nhập (30 ngày)" default ON + persist/clear sau login, persist sau register; banner resume fail 1 lần; AdminBlock qua `signOut` |
| `lib/screens/customer_profile.dart` | Cá nhân/Tôi qua `signOut`; message đổi MK nói rõ "Lần mở app sau vui lòng đăng nhập lại" (fingerprint lệch → resume fail đúng nhánh) |
| `lib/screens/server_settings.dart` | Đổi URL thu hồi luôn remember (phải login lại); thêm nút Đăng xuất ở card Trạng thái |
| `lib/screens/map_screen.dart`, `customer_main.dart` (Đặt chỗ), `customer_vehicles.dart` (Xe tôi), `customer_more.dart` (Vé), `staff_ops.dart` (Check-in/Thu phí), `staff_attendance.dart` (Chấm công) | Nút Đăng xuất (IconButton AppBar, thu hồi remember) — mọi màn hình chính đều có; Cá nhân/Tôi giữ nút đầy đủ |
| `test/remember_me_mo018_test.dart` (mới, 14 tests) | Token/fingerprint/expiry 4 + backend RAM/readStored/clear 3 + `checkResume` 6 nhánh + message Việt 1 |

## Luồng (theo hợp đồng)

- Login ON → `persistRememberMe`; OFF → `clearRemembered`. Mở app →
  `sessionRestoreProvider` → resume OK (xoay token) hoặc fail → thu hồi +
  `resumeNoticeProvider` → Login hiện banner 1 lần ("…vui lòng đăng nhập
  lại", riêng đổi pass: "Bạn đã đổi mật khẩu — vui lòng đăng nhập lại",
  khóa: "Tài khoản đã bị khóa…"). Đổi máy chủ → thu hồi + login lại.

## Verification (12/11/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed!** (115 cũ + 14 mới MO-018 = 129)
- grep `print(|debugPrint(` trong `lib/` → 0 match thật (3 hit là tên hàm `fingerprint`)
- KHÔNG chạy app, KHÔNG đụng desktop/Electron (theo contract).
- Chưa cover trên VM (ghi rõ): `saveSession/isTokenKnown/clearDevice`
  chạm sqflite + Keystore thật → cần test thiết bị thật: resume sau
  restart, xoay vòng (token cũ fail), logout thu hồi (mở lại không tự
  vào), đổi pass → bắt login + message, khóa user → bắt login, đổi máy
  chủ → bắt login.

---

# MO-019 — Sửa toàn bộ finding mobile (nối DS-015 design-audit-02 §K–§O)

## Quyết định (đọc `specs/design-audit-02.md` §K–§O + `lib/core/tokens.dart` trực tiếp)
- Giữ nguyên điểm tốt §Q (đặc biệt Q2/Q3/Q10): focus-trap/scroll-lock +
  trả focus, rationale Việt trước system prompt, remember-me ON (mobile
  máy cá nhân) / OFF (desktop máy quầy) — KHÔNG "thống nhất".
- Giữ nguyên O2 (`Colors.white` nền QR để quét) và K2 (default ON có chủ ý).
- KHÔNG đụng desktop, KHÔNG chạy app, KHÔNG đổi flow/auth/API, KHÔNG Firebase.

## File đã tạo/sửa (chỉ `mobile/`)
| Finding | File | Thay đổi |
|---|---|---|
| **L1 (High)** | `lib/core/tokens.dart` | `SpotUiState` + `reserved`: fill `warningTint`, border `warning`, semantic "đang giữ chỗ" |
| **L1** | `lib/screens/map_screen.dart` | `_cell` map `status:'reserved'` → Warning (không rớt free); legend + "Đang giữ chỗ"; tap ô reserved → sheet "Ô đang giữ chỗ — liên hệ quầy" (không đặt chồng); glyph ⏳ |
| **O1 (High)** | `lib/core/tokens.dart`, `lib/widgets/ui.dart` | `AppColors.dangerText = 0xFFB91C1C` (mirror desktop danger-strong); `AppBadge.danger` dùng `dangerText` trên tint (≥4.5:1, mirror success/warning) |
| **K1** | `lib/screens/auth.dart` | Login user+pass + register phone/name: `autocorrect:false`, `enableSuggestions:false`; ô user `textCapitalization.none` |
| **L2** | `lib/core/tokens.dart`, `lib/screens/map_screen.dart` | `AppColors.maintenance = 0xFF9AA0AA` (xám thay đỏ); ô bảo trì fill xám nhạt + `_HatchPainter` hatch chéo (đồng nhất desktop); legend xám |
| **L3** | `lib/core/tokens.dart` | `highContrast` hết nhánh chết: free→`success` đặc, reserved→`warning` đặc, maintenance→xám đậm hơn; viền 2dp đã có ở map |
| **L4** | `lib/screens/map_screen.dart` | `_zonesRet/_spotsRet/_availRet` (RetainedFuture, key `zones`/`spots-$id`/`avail`); `_refresh()` tường minh (nút Làm mới, timer 30s, đổi khu, resume); rebuild thường tái dùng future |
| **L5** | `lib/screens/customer_vehicles.dart` | Logged-out: `EmptyView` + `PrimaryButton('Đăng nhập')` → `/login` (thay text trơ) |
| **M1** | `lib/repos/staff_repo.dart`, `lib/screens/staff_attendance.dart` | `lastClosingCash()` (ca chốt gần nhất); prefill opening 1 lần + note "Két bàn giao: X₫ từ ca trước" (không ghi đè số user đã gõ). CTA sticky xác minh ĐÃ CÓ: check-in `SafeArea+PrimaryButton 52dp`, vào/ra ca 52dp — không đổi |
| **M2** | `lib/app.dart` | `colorScheme` copyWith từ tokens (`primary/secondary/error/surface`); dark scheme giữ primary/secondary + error sáng |
| **M3** | — (xác minh, không code) | `pubspec.yaml` KHÔNG có `fonts:`, không thư mục `assets/fonts`/`fonts` → Plus Jakarta Sans / JetBrains Mono rớt về Roboto/monospace hệ thống khi offline. **Thiếu thật — báo rõ, KHÔNG tải font lạ** (ngoài scope, chờ designer cung cấp file + license) |
| **N1** | `lib/widgets/ui.dart`, `lib/screens/anpr_sheet.dart`, `lib/screens/staff_ops.dart` | `useSafeArea:true` cho `showAppSheet`, `openAnprSheet`, QR scanner sheet |

## Verification (30/11/2026, `D:\flutter\bin\flutter.bat`)
- `flutter analyze` → **No issues found!** (1 warning `unused_field _tick` phát sinh giữa chừng → đã xóa field, analyze lại sạch)
- `flutter test` → **All tests passed!** (129 tests, không thêm test mới — toàn sửa UI/token theo 1-câu-fix của audit)
- grep `print(|debugPrint(` trong `lib/` → 0 match thật (3 hit là tên hàm `fingerprint`)
- KHÔNG chạy app, KHÔNG đụng desktop/Electron (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): hatch/dialog tai thỏ cần máy thật; prefill két cần 2 ca liên tiếp trên DB thật; font M3 cần designer chốt file.

---

# MO-020 — Sửa 15 issue luồng khách mobile (nối RV-005 review-customer-mobile)

## Phạm vi (theo contract MO-020)

- Chỉ `mobile/*`. Đọc `mobile/specs/review-customer-mobile.md` (RV5-01→15) TRỰC TIẾP.
- KHÔNG đụng desktop, KHÔNG chạy app, KHÔNG Firebase.
- Best-effort trên hạ tầng PB sẵn có (chỉ collection `users` + auth) — đồng bộ 2 chiều full là P2.
- Security: RV5-02/15 chạm auth — token cũ thu hồi thật cùng txn, MK mới thử đẩy server trước khi nhận local, KHÔNG log secret (grep `print|debugPrint` = 3 hit đều là tên hàm `fingerprint`, không phải log).

## Quyết định theo issue

| Issue | File | Thay đổi |
|---|---|---|
| **RV5-01** | `lib/app.dart` | `_goOrHold`: chưa login → giữ link vào `_pendingLink` + toast "Đăng nhập để xem mã." (không nuốt link nữa); login xong (`ref.listen session`) → `go` nốt link đã giữ. Guest vẫn ở map. |
| **RV5-02** | `lib/data/remember_session_store.dart` | `saveSession` đọc token cũ trong secure storage rồi DELETE `token_hash` cũ + prune + INSERT trong CÙNG `transaction` — token cũ chết ngay khi xoay vòng (restore + login đè đều dính). |
| **RV5-03** | `lib/repos/hybrid_auth_repo.dart` (+`peekRememberedUser`), `lib/screens/auth.dart` | Trước login peek máy đang nhớ ai; sau login user khác → SnackBar "Máy đang nhớ {SĐT cũ} — tài khoản đó cần đăng nhập lại trên máy này." (best-effort, không chặn login). |
| **RV5-04** | `lib/db/app_db.dart` (v5: `users.needs_server_sync`), `lib/repos/auth_repo.dart` (`needsServerSync/setNeedsServerSync`), `lib/repos/hybrid_auth_repo.dart` (`syncAccountNow`, cờ trong register + clear khi sync nền ok), `lib/screens/customer_profile.dart` (card Đồng bộ máy chủ + dialog nhập MK) | Cờ pending + banner/nút "Đồng bộ ngay" ở Cá nhân (đẩy THẬT qua `pbRegisterCustomer`/login+mirror). GIỚI HẠN (ghi rõ): retry tự động lúc mở app KHÔNG thể thiếu MK (app không bao giờ lưu password) → banner giữ tới khi user đồng bộ tay. |
| **RV5-05** | `lib/screens/customer_profile.dart` (StaffMe), `lib/repos/staff_repo.dart` (comment) | Chọn **đổi nhãn trung thực** (ưu tiên đẩy thật KHÔNG khả thi: PB sẵn có không có collection giao dịch để đẩy). Nút → "Ghi nhận kiểm tra (n)" + helper "Chưa đẩy lên máy chủ — đồng bộ thật ở P2." + SnackBar nói rõ sau bấm. `pushNow` giữ nguyên semantics (ghi `last_sync_at`). |
| **RV5-06** | `lib/repos/parking_repo.dart` (`availability` đếm `reserved`), `lib/models/entities.dart` (`ZoneAvailability.reservedSpots`, default 0, tương thích constructor cũ), `lib/screens/map_screen.dart` (banner `occupied+reserved`) | Ô giữ chỗ cộng vào occupancy; strip "Còn free/total · ĐÃ ĐẦY" đã đúng sẵn (free chỉ đếm available); dropdown khu dùng freeSpots không đổi. |
| **RV5-07** | `lib/screens/customer_main.dart` | Validate `_zoneId` sau mỗi lần tải zones: không còn trong list còn chỗ → fallback khu còn chỗ đầu tiên (null nếu tất cả đầy) + SnackBar 1 lần/zoneId; `didUpdateWidget` reset khi deep-link đổi. Value dropdown luôn hợp lệ (null hoặc item enabled) → hết assert đỏ/trống ở debug. |
| **RV5-08** | `lib/repos/customer_repo.dart` (`sweepExpired` → `Future<List<String>>`) | Trong cùng txn/db-call: SELECT mã hết hạn → trả từng `spot_id` còn `reserved` về `available` → UPDATE status. Trả về mã vừa hết hạn (caller hủy alarm E2). |
| **RV5-09** | `lib/repos/parking_repo.dart` (`checkIn`), `lib/repos/customer_repo.dart` (`cancelReservation`, quota) | Consume mã → lookup reservation `pending` (sai/hết → `RESERVATION_INVALID`), dùng ĐÚNG `spot_id` đã giữ (`reserved`→`occupied`), không chiếm ô mới; `active` khi consume. `cancelReservation` cho `pending` + `active` chưa check-in (ô vẫn `reserved` → trả ô); `active` đã check-in (ô `occupied`) → `ALREADY_CONSUMED` ("ra quầy"). Quota chỉ đếm `pending` (trước đếm cả `active` ăn oan). |
| **RV5-10** | `lib/core/reservations.dart` (`minutesToStart`), `lib/screens/customer_main.dart` (card + diff `_knownPending`) | Countdown card đếm tới `start_time` ("Bắt đầu sau Np · Bắt đầu lúc HH:MM" / "Đã tới giờ — ra quầy check-in" + "Tự hủy lúc HH:MM"); badge "Sắp tới giờ" (≤15p). Diff pending sau mỗi lần tải: mã vừa rớt → `cancelReservation` alarm E2 (post-frame, best-effort). |
| **RV5-11** | `lib/core/anpr.dart` (`isJunkLine`, triple merge, `bestEffort` lọc rác) | Nút quét: đã LUÔN hiện mọi mode (PlateField có suffix camera 48dp + mode dropdown có nút riêng) — giữ nguyên, không thêm. `extractCandidates` + ghép bộ ba dòng kề ("51H/123/45" → ok); `bestEffort` bỏ dòng rác (giờ/ngày/mảnh 1 ký tự) trước khi prefill; không lọc dòng không-số để giữ compat test cũ. |
| **RV5-12** | `lib/repos/parking_repo.dart` (`checkIn` bắt buộc `ownerPhone`), `lib/screens/staff_ops.dart` (ô "SĐT chủ xe *"), `lib/screens/customer_vehicles.dart` (hint trung thực) | Check-in bắt buộc SĐT chủ xe (validate 10 số); vehicle mới → gắn `owner_phone`; vehicle có sẵn trống → fill; khác SĐT → `PLATE_OWNED`. Cùng máy: vé/QR hiện đúng. Cross-device qua server là **P2** (2 DB local độc lập) — hint empty-state ghi rõ, không hứa "quầy nhập là hiện". |
| **RV5-13** | `lib/notifications/notification_content.dart` (`e2Copy` + `deadlineHm`), `lib/notifications/notification_logic.dart` (`shiftHm`), `lib/notifications/notification_scheduler.dart` | Body E2: "Tới trước {end+20p} nếu không chỗ sẽ tự hủy" (khớp `expires_at` sweep thật). Fallback banner: "tới quầy trước 20 phút sau giờ bắt đầu giữ chỗ". |
| **RV5-14** | `lib/notifications/notification_scheduler.dart` (`SweepAction.alsoMark`, `planPassSweep`, 2 caller mark thêm) | Key tóm tắt `e1.summary.<ngày>.<mốc>` cũng dedupe (mở app lại không bắn); khi gộp → đánh dấu luôn key riêng từng vé qua `alsoMark` (launch + background daily đều ghi). |
| **RV5-15** | `lib/repos/hybrid_auth_repo.dart` (`changePassword` → `PasswordChangeOutcome`), `lib/screens/customer_profile.dart` | Đổi MK: verify local → thử login + update password TRÊN SERVER trước; server ok → đổi local + tắt cờ; server từ chối → throw rõ (`SERVER_MISMATCH`/`SERVER_REJECT`), local GIỮ NGUYÊN; offline/PB null → đổi local + bật cờ `needs_server_sync`. Thành công → `signOut` + về `/login` (bắt login lại). Không log secret. |

## File đã tạo/sửa (chỉ `mobile/`)

- Sửa: `app.dart`, `data/remember_session_store.dart`, `db/app_db.dart` (v4→v5),
  `repos/auth_repo.dart`, `repos/hybrid_auth_repo.dart`, `repos/customer_repo.dart`,
  `repos/parking_repo.dart`, `repos/staff_repo.dart` (comment), `core/reservations.dart`,
  `core/anpr.dart`, `models/entities.dart`, `notifications/notification_content.dart`,
  `notifications/notification_logic.dart`, `notifications/notification_scheduler.dart`,
  `screens/auth.dart`, `screens/customer_main.dart`, `screens/map_screen.dart`,
  `screens/staff_ops.dart`, `screens/customer_profile.dart`, `screens/customer_vehicles.dart`
- Mới: `test/review_rv5_mo020_test.dart` (10 tests)

## P2 / giới hạn ghi rõ (không phải bug còn sót)

1. **Cross-device qua server** (RV5-12): quầy và khách là 2 DB local độc lập — vé chỉ "hiện" cùng máy. Đồng bộ thật chờ PB-merge.
2. **Sync giao dịch** (RV5-05): hạ tầng PB sẵn có không có collection sessions/payments/reservations → giữ nhãn trung thực, sync thật ở P2.
3. **Auto-retry mở app** (RV5-04): không thể thiếu MK (không lưu password) → banner + nút tay là luồng chính.
4. **RV5-09 desktop rule**: không đọc được desktop — implement tương đương (active-chưa-check-in hủy được, đã-check-in từ chối).

## Verification (30/11/2026, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (139 tests: 129 cũ + 10 mới MO-020)**
- grep `print(|debugPrint(` trong `lib/` → 3 hit đều là tên hàm `fingerprint`, không phải log
- KHÔNG chạy app, KHÔNG đụng desktop/Electron (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): xoay vòng token sau restart, deep-link tap lúc kill khi chưa login, sync tay qua dialog MK với PB thật, check-in bằng mã giữ chỗ trên máy thật, E2 không bắn lại sau sweep hết hạn.

---

# MO-021 — Sweep mobile dùng giờ tường local (nối DS-020 NEW-QA-M1 [High])

## Phạm vi (theo contract MO-021)

- Chỉ `mobile/*`. Đọc `mobile/specs/review-customer-mobile.md` §QA (NEW-QA-M1) TRỰC TIẾP.
- KHÔNG đụng desktop, KHÔNG chạy app.
- Security: không chạm auth/PII/payment — chỉ đổi predicate thời gian sweep.

## Bug (NEW-QA-M1)

- `sweepExpired` so `expires_at` (ghi bằng `stampOf(DateTime.now())` = giờ
  tường LOCAL, `core/reservations.dart:41-43`) với `datetime('now')` của
  SQLite (= UTC) → ở VN (UTC+7) sweep nổ trễ ~7h sau hạn thật.
- Hệ quả: countdown (local–local, đúng) đã báo "Đã quá giờ hẹn" nhưng status
  vẫn `pending`, ô vẫn `reserved` (ô ma), E2 vẫn bắn cho mã đã hết hạn thật
  (hủy alarm trễ theo sweep).

## Fix

- `lib/repos/customer_repo.dart` (`sweepExpired`): predicate chuyển sang
  local–local — `now = nowLocal ?? stampOf(DateTime.now())`, cả SELECT lẫn
  UPDATE dùng `expires_at < ?` với `[now]` (bound param, không còn
  `datetime('now')` trong SQL). Mirror desktop `sweepExpiredReservations(db,
  nowLocal)` (BE-029) mà QA đã gợi ý.
- API tương thích ngược: caller cũ (`myReservations`, `createReservation`)
  không truyền `nowLocal` → mặc định giờ máy; `nowLocal` inject được cho test.
- Giữ nguyên MO-020: trong cùng txn trả từng `spot_id` còn `reserved` về
  `available` + trả về mã vừa hết hạn để UI diff hủy alarm E2
  (`customer_main.dart` `_knownPending` — không đụng).
- `created_at/paid_at DEFAULT (datetime('now'))` (audit UTC) giữ nguyên,
  không đụng (đúng gợi ý QA).

## File đã tạo/sửa (chỉ `mobile/`)

- Sửa: `lib/repos/customer_repo.dart` (`sweepExpired` + param `nowLocal`)
- Mới: `test/sweep_local_mo021_test.dart` (4 tests: SQL không còn UTC +
  param local; case lệch múi giờ VN nổ ngay + UTC cũ trượt; default dùng
  `stampOf(now)`; không có mã hết hạn → không UPDATE + trả rỗng)

## Verification (30/11/2026, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test test/sweep_local_mo021_test.dart` → **All tests passed! (4 mới)**
- `flutter test` (full) → **All tests passed! (143 tests)**
- grep `datetime('now')|print(|debugPrint(` trong `customer_repo.dart` → 1 hit
  duy nhất là chữ trong comment (không phải SQL/log)
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): giữ chỗ → không check-in → qua
  `end+20p` → status `expired` + ô về `available` + E2 không bắn nữa (cần máy
  thật, múi giờ Asia/Ho_Chi_Minh).

---

# MO-022 — Tên khu + legend mobile có dấu/viết hoa (nối FE-040)

## Phạm vi (theo contract MO-022)

- Chỉ `mobile/*`. Đọc `lib/screens/map_screen.dart` (legend),
  `lib/core/tokens.dart`, `lib/db/app_db.dart` (seed zones) TRỰC TIẾP.
- KHÔNG đụng desktop, KHÔNG chạy app, KHÔNG Firebase.
- Chuẩn chữ giữ nguyên: khu "Khu A - Ô Tô", "Khu B - Xe Máy",
  "Khu C - Hỗn Hợp"; legend "Trống", "Đang Đỗ", "Đang Giữ",
  "Sắp Hết (≥85%)", "Đầy", "Bảo Trì".

## Quyết định

- Seed cài mới (`_seed`) dùng `AppDb.zoneSeedNames` (3 tên có dấu) —
  cài mới đúng luôn, không cần migration.
- Migration local v5 → **v6** (`_migrateZoneNamesToAccented`, idempotent):
  `UPDATE parking_zones SET name = ?, updated_at = datetime('now')`
  `WHERE code = ? AND name = ?` (legacy không dấu) cho từng mã A/B/C.
  Chạy lại 0 row; tên custom (user đã sửa) không khớp WHERE → giữ nguyên.
- Legend map (`map_screen.dart`): từ 4 mục → **6 mục** đúng hợp đồng
  (viết hoa): Trống (success) · Đang Đỗ (primary) · Đang Giữ (warning) ·
  Sắp Hết (≥85%) (warningText nâu-amber đậm — phân biệt Đang Giữ mà
  không thêm màu ngoài tokens) · Đầy (danger) · Bảo Trì (maintenance).
  Giữ nguyên semantic/detail ô ("đang giữ chỗ", sheet "Ô đang giữ chỗ…")
  — ngoài scope legend.

## File đã tạo/sửa (chỉ `mobile/`)

| File | Thay đổi |
|---|---|
| `lib/db/app_db.dart` | + `zoneSeedNames` / `zoneLegacyNames`; `version` 5→6; `_upgrade` nhánh `oldVersion < 6` → `_migrateZoneNamesToAccented`; `_seed` dùng `zoneSeedNames` |
| `lib/screens/map_screen.dart` | Legend 4→6 mục đúng chuẩn chữ + comment MO-022 (màu Sắp Hết = `warningText`) |
| `test/zone_names_mo022_test.dart` (mới, 3 tests) | Seed khớp 3 tên có dấu; legacy giữ đúng 3 giá trị cũ; seed ≠ legacy |

## Verification (03/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (146 tests: 143 cũ + 3 mới MO-022)**
- grep `print(|debugPrint(` trong `lib/` → 3 hit đều là tên hàm `fingerprint`, không phải log
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): cài mới kiểm tra 3 tên khu có dấu;
  máy cũ (DB v5) mở app → migration v6 đổi đúng 3 tên legacy, tên custom
  giữ nguyên; legend 6 mục hiển thị đủ trên màn nhỏ (wrap 2 hàng).


---

# MO-023 � �?y v� pending l�n server (c?u 1 chi?u, n?i BE-040)

## Ph?m vi (theo contract MO-023)

- Ch? `mobile/*`. �?c `D:\DA\api-contract.md` �19.3 + `D:\DA\specs\backend-summary.md`
  �BE-040 + `lib/repos/customer_repo.dart` TR?C TI?P.
- KH�NG d?ng desktop, KH�NG ch?y app, KH�NG Firebase m?i.
- Security: d�ng phi�n PB s?n c� (kh�ng c?m token th�), kh�ng log secret
  (grep `print|debugPrint` = 0 trong file d?i; ch? `dev.log` tr?ng th�i d?y).

## Quy?t d?nh

- POST d�ng CONTRACT �19.3 (t�n field ��NG schema server `monthly_passes`):
  `parking_lot*` + `customer*` (id auth record online) + `license_plate*`
  (UPPERCASE strip space) + `vehicle_type*` (ch? car/motorbike) + `price*` +
  `start/end_date*` + `status='"'"'suspended'"'"'` (KH�NG `pending` � enum server
  kh�ng c�, g?i sai ? 400) + `payment_status='"'"'unpaid'"'"'` + `note` prefix
  `[PENDING_REVIEW] code=�; name=�; phone=�; months=�` B?T BU?C. B? `vehicle`
  khi chua t?o du?c xe; KH�NG g?i `created_by` (server t? g�n).
- Best-effort tuy?t d?i: v� local t?o xong TRU?C (c? `remote_push_pending=1`),
  d?y ch?y n?n sau (KH�NG await, KH�NG ch?n flow local, KH�NG b�o d?).
  Thi?u m?ng/h?t phi�n/chua c?u h�nh b�i ? gi? c?, th? l?i l?n m? app sau
  (trong `_maybeLaunchSweep` sau login, d?ng s?m khi offline).
- Xe t?o best-effort tru?c (`vehicles`: license_plate* + parking_lot* +
  vehicle_type* + customer?); tr�ng bi?n ? t�m id cu t�i d�ng; m?i l?i ?
  POST v� kh�ng k�m `vehicle` (desktop b? qua id n�y � gi?i h?n 1).
- L?i ph�n 3 nh�m (pure `classifyPushStatus`): offline (null/timeout) ?
  gi? c?; 400 ? fatal, x�a c? (retry v� �ch, v� local gi?, qu?y duy?t tay);
  401/403/404/5xx ? gi? c?, l?n sau th? ti?p.

## File d� t?o/s?a (ch? `mobile/`)

| File | Thay d?i |
|---|---|
| `lib/data/remote_pass_push.dart` (m?i, pure) | Prefix, `isPushableVehicleType`, `passTypeForMonths` (1?monthly, 3?quarterly, 12?yearly, 6?null b? field), `buildPendingNote` (VD kh?p contract + `;`/xu?ng d�ng trong t�n ? space), `buildMonthlyPassBody`, `buildVehicleBody`, `escapePbFilterValue`, `classifyPushStatus`, `monthsBetween` (do�n g�i t? k? h?n cho retry v� cu) |
| `lib/data/pb_client.dart` | + `parkingLotKey`/`parkingLotId`/`setParkingLot` (validate `[A-Za-z0-9_-]{1,100}`, r?ng = x�a) � mirror desktop `pb_parking_lot` |
| `lib/db/app_db.dart` | version 6?7; `monthly_passes` + `remote_server_id TEXT` + `remote_push_pending INTEGER DEFAULT 0` (`_create` + `_migratePassRemotePush` idempotent + backfill pending cu ? 1) |
| `lib/models/entities.dart` | + `PendingPassPush` (localId/passCode/plate/type/dates/price/name/phone/months) |
| `lib/repos/customer_repo.dart` | `requestPass` INSERT + `remote_push_pending: 1`; + `pendingRemotePushes()` / `markRemotePushed()` / `clearRemotePending()` |
| `lib/repos/pass_push_repo.dart` (m?i) | `pushOne` (KH�NG throw � m?i l?i ? `PassPushResult`) + `retryPending` (d?ng s?m khi offline/h?t phi�n/thi?u b�i) + `_ensureVehicleId`/`_findVehicleId` best-effort |
| `lib/state/providers.dart` | + `passPushRepoProvider` (loader PB t�i d�ng `_loadPb`) |
| `lib/screens/customer_more.dart` | `_submit`: gi? `PassRow` tr? v? ? `unawaited(pushOne(...))` n?n sau khi toast local; months/vehicleType/t�n/S�T t? scope form |
| `lib/app.dart` | `_maybeLaunchSweep`: + `retryPending()` best-effort sau sweep E1/E4 (im l?ng) |
| `lib/screens/server_settings.dart` | + card "B�i xe (d?ng b? v�)": � ID b�i + Luu (validate field-level), helper "d? tr?ng = ch? luu tr�n m�y" |
| `test/remote_pass_push_mo023_test.dart` (m?i, 19 tests) | note format/marker/`;`-trong-t�n/extra; pass_type 4 case; vehicle guard 2; body d? field + c?p suspended/unpaid + b? vehicle/created_by + pass_type null + normalize; classify 3; escape 1; monthsBetween 2; vehicle body 1 |

## 4 gi?i h?n BE d� n�u (ghi r�, kh�ng ph?i bug c�n s�t)

1. **Xe chua c� tr�n server** � t?o best-effort tru?c, g?n id n?u du?c, fail
   th� POST v� kh�ng k�m `vehicle`; n?u server b?t `vehicle*` m� t?o xe cung
   fail ? 400 ? fatal (v� local gi?, qu?y duy?t tay).
2. **V� gi?i h?n khu ? m?i khu** � server passes KH�NG c� field zone n�n v�
   nh?p v? lu�n `zone NULL`; qu?y d?i so�t ph?m vi b?ng mi?ng.
3. **T�n/S�T/pass_code ch? s?ng trong `note`** � parse best-effort ph�a
   desktop; thi?u key n�o hi?n null, v?n nh?p du?c n?u d? bi?n/ng�y/gi�.
4. **1 chi?u** � duy?t/t? ch?i ch? d?i DB local qu?y, KH�NG vi?t ngu?c l�n
   server (sync tr?ng th�i + thanh to�n online l� P2).

## P2 c�n l?i (ghi r�)

1. Sync 2 chi?u (tr?ng th�i duy?t + thanh to�n vi?t ngu?c l�n server).
2. Test live 2 m�y th?t: mobile POST (c?n ID b�i + t�i kho?n online d� login)
   ? qu?y `passes:pending-remote` th?y d�ng ? `passes:import-remote` ? v�
   `pending` local ? `passes:confirm` duy?t thu ti?n; nh?p l?i c�ng v� ?
   message d� nh?p.
3. Vehicle server-side d�ng th?t (hi?n desktop b? qua id mobile g?i).
4. V� zone-scoped th?t khi server c� field zone (hi?n lu�n m?i khu).

## Verification (05/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (165 tests: 146 cũ + 19 mới MO-023)**
- grep `print(|debugPrint(` trong 10 file đổi → 0 match (`dev.log` không tính)
- KHÔNG chạy app, KHÔNG đụng desktop/Electron (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): POST thật lên PB (cần mạng + ID bãi +
  phiên online), retry sau restart, migration v7 trên DB v6 cũ (backfill
  pending), ô ID bãi lưu/xóa ở màn Máy chủ.

---

# MO-024 — Trạng thái đẩy vé + đúng loại xe (nối DS-024 design-qa-03 QA-3/QA-4)

## Phạm vi (theo contract MO-024)

- Chỉ `mobile/*`. Đọc `./specs/design-qa-03.md` (QA-3 FAIL + QA-4 must-fix),
  `mobile/lib/repos/pass_push_repo.dart`, `mobile/lib/data/remote_pass_push.dart`
  TRỰC TIẾP.
- KHÔNG đụng desktop, KHÔNG chạy app.
- KHÔNG đổi contract §19.3, KHÔNG báo đỏ khi offline (giữ nguyên best-effort).

## Quyết định

### QA-4 (must-fix): bỏ hardcode `vehicleType: 'car'`

- Form đăng ký vé có thêm **SegmentedButton [Ô tô | Xe máy]** (mirror
  `staff_ops.dart`), default `'car'` (giữ hành vi cũ cho biển mới khi user
  không đổi).
- `_submit` resolve **loại xe thật**: biển đã có xe trong máy → dùng
  `vehicle_type` của xe đó qua `CustomerRepo.findVehicleType` (chuẩn hóa biển
  y hệt `requestPass`, xe cũ THẮNG selector + dùng cho cả check `ZONE_MISMATCH`
  lẫn payload push); biển mới → dùng selector.
- **Xe lạ thì sao (quyết định ghi rõ):** form chỉ cho chọn car/motorbike nên vé
  mới luôn hợp lệ; vé cũ nào lọt `vehicle_type` lạ vào DB local → `pushOne`
  (MO-023, giữ nguyên) **chặn từ trước khi POST** (`skippedVehicleType`: xóa
  pending, giữ vé local, quầy xử lý tay) — **không bao giờ gửi sai loại lên
  server**. Snackbar nhánh này báo rõ "loại xe này quầy xử lý tay" (neutral,
  không đỏ).

### QA-3: snackbar + badge phản ánh thật trạng thái push

- `_submit` **await `pushOne`** (best-effort, không bao giờ throw) rồi mới hiện
  snackbar qua pure `passPushFeedback(PassPushResult)` — `stillPending` mirror
  đúng cờ `remote_push_pending` vừa ghi:
  - `pushed` → "Đã gửi tới quầy — mang tiền ra quầy để kích hoạt."
  - `offline/skippedNoSession/skippedNoLot/serverError` → "Đã lưu trên máy —
    quầy chưa thấy, sẽ tự gửi khi có mạng." (còn pending, retry lần mở app sau)
  - `skippedVehicleType` → "Đã lưu trên máy — loại xe này quầy xử lý tay…"
  - `fatal` → "Đã lưu trên máy — mang xe ra quầy để đối soát trực tiếp."
  - Toàn neutral SnackBar — KHÔNG banner đỏ (đúng hợp đồng best-effort).
- Timeout TOTAL 25s (`onTimeout → offline`) thắng mọi timeout nội bộ (8s loader
  + 15s/rpc) để spinner "Đang gửi…" không kẹt khi mạng treo.
- `PassRow.remotePushPending` (default `false`, tương thích vé cũ) + `myPasses`
  SELECT thêm `p.remote_push_pending` → dòng vé còn cờ hiện thêm badge warning
  **"Chờ mạng — quầy chưa thấy"** dưới badge trạng thái (giữ pulse khi highlight
  deep-link). `requestPass` trả vé mới với `remotePushPending: true`.

## File đã tạo/sửa (chỉ `mobile/`)

| File | Thay đổi |
|---|---|
| `lib/models/entities.dart` | `PassRow` + `remotePushPending` (default `false`) |
| `lib/repos/customer_repo.dart` | `myPasses` SELECT + map `remote_push_pending`; `requestPass` trả `remotePushPending: true`; + `findVehicleType(plate)` (null = biển mới) |
| `lib/screens/customer_more.dart` | + pure `passPushFeedback()`; `_submit` resolve loại xe thật + await push + snackbar trung thực (timeout TOTAL 25s); + SegmentedButton loại xe + helper; + `_passTrailing()` badge pending |
| `test/pass_push_status_mo024_test.dart` (mới, 8 tests) | mapping đủ 7 `PassPushResult` + không copy đỏ/lỗi + `PassRow` default/true |

## Verification (05/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (173 tests: 165 cũ + 8 mới MO-024)**
- grep `print|debugPrint` trong `customer_more.dart` → 0 match
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): snackbar/badge thật khi offline→online,
  selector xe máy → server nhận đúng `motorbike`, timeout TOTAL 25s khi mạng
  treo, badge pending mất sau retry mở app thành công.

---

# MO-025 — Nhắn rõ khi biển thuộc SĐT khác (nối BE-041)

## Phạm vi (theo contract MO-025)

- Chỉ `mobile/*`. Đọc `lib/repos/customer_repo.dart:150-175` (PLATE_OWNED) +
  màn hình đăng ký vé (`customer_more.dart` quanh form) TRỰC TIẾP.
- KHÔNG đụng desktop, KHÔNG chạy app, KHÔNG gọi IPC mới.
- Security: không chạm auth/PII/payment — chỉ đổi copy message lỗi.
- KHÔNG nới luật chặn: nguyên tắc 1 biển = 1 SĐT giữ nguyên (vẫn throw,
  vẫn chặn đăng ký).

## Quyết định

- `CustomerRepo.requestPass` giữ mã lỗi `PLATE_OWNED` (code cũ không đổi —
  caller bắt theo code vẫn chạy), chỉ đổi message:
  cũ "Biển số này đã thuộc SĐT khác — liên hệ quầy." →
  mới "Biển số này đang thuộc SĐT khác. Mang xe và giấy tờ ra quầy để
  chuyển chủ xe rồi đăng ký lại." — chỉ đúng đường ra quầy
  "Chuyển chủ xe" (BE-041 + FE-048 song song), không còn "liên hệ quầy"
  chung chung.
- `ParkingRepo.checkIn` (staff check-in, `parking_repo.dart:189`) GIỮ
  NGUYÊN message "kiểm tra lại SĐT chủ xe" — đó là ngữ cảnh quầy (staff
  đã đứng ở quầy), bảo "ra quầy" sẽ vô nghĩa. Ngoài scope form khách.
- Form đăng ký vé (`customer_more.dart`): error `Text` thêm
  `softWrap: true` tường minh — message dài wrap đủ dòng trên màn hẹp,
  không cắt chữ (ListView vốn đã cho wrap, đây là chốt tường minh).

## File đã tạo/sửa (chỉ `mobile/`)

| File | Thay đổi |
|---|---|
| `lib/repos/customer_repo.dart` | `PLATE_OWNED` message → copy mới chỉ đường ra quầy chuyển chủ xe (giữ code) |
| `lib/screens/customer_more.dart` | error `Text` + `softWrap: true` (MO-025, không cắt chữ) |

## Verification (05/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` → **No issues found!**
- `flutter test` → **All tests passed! (173 tests, không thêm test mới — chỉ đổi copy + softWrap)**
- grep `print(|debugPrint(` trong 2 file đổi → 0 match
- KHÔNG chạy app, KHÔNG đụng desktop (theo contract).
- Chưa cover trên VM (ghi rõ cho QA): nhập biển của SĐT khác trên máy thật →
  báo đúng message mới + wrap đủ dòng màn hẹp; sau BE-041/FE-048 xong, quầy
  chuyển chủ xe rồi đăng ký lại thành công.

---

# MO-026 MOB-1 � Lop dong bo mobile (pull + outbox)

## Quyet dinh (doc `specs/pb-sync-plan.md` �1��3 truoc khi code)
- Mirror desktop BE-043/044/045 (D1�D3) + BE-046 (pull reservations): outbox DDL
  y het `sync_outbox` + `sync_state` + `sync_idmap` (+ `sync_kv` giu device_id,
  mobile khong co bang `app_config` nhu desktop); LWW �2.3 (60s server-thang,
  device_id pha hoa); coalesce UNIQUE partial `(entity, entity_id) WHERE
  synced_at IS NULL`; idempotency qua idmap + tag `[PAY:<dev|local>:<id>]`;
  403 ? `[PERMANENT]` khong retry vo han; money-safety lite (3 loi payment
  lien tiep ? khoa nhom payments dot nay).
- Mobile KHONG push zones/spots (read-only) va KHONG sync shifts/attendance
  (out-of-scope); pull zones+spots cong khai, pull vehicles/passes/
  reservations/sessions/payments mine-only (filter lot + customer/guest_phone
  cua chinh SDT minh). Khong banner do khi offline (contract MO-024).
- Giu co legacy (`remote_push_pending`, `pending_sync`) + `PassPushRepo`
  (tuong thich man hinh cu + badge "Cho mang"); SyncRepo la worker moi chay
  sau login + nut refresh tay.

## File da tao/sua (chi `mobile/`)
| File | Thay doi |
|---|---|
| `lib/data/sync_engine.dart` (moi, pure) | LWW `resolveLww`/`parseSyncTime` (60s + tie-break device), echo-skip `[DEV:]`, map enum �1.1 (zone/spot/reservation pull + push, payment method), `mobilePushOrder` (�2.4: vehicles?passes?reservations?sessions?payments), `isPermanentError` (403) |
| `lib/db/app_db.dart` | version 7?8; `_create` giu nguyen (fresh install chua co sync tables � chay `_seed` binh thuong, migration v8 chay ngay sau); `_upgrade`: `migrateSyncTables` (static, idempotent: 4 bang + `idx_outbox_coalesce` partial UNIQUE + backfill pre-outbox flags ? outbox) |
| `lib/repos/sync_repo.dart` (moi) | `SyncRepo.enqueue` (static, coalesce, khong bao gio throw � dung trong transaction nghiep vu); `deviceId` (sync_kv, sinh 1 lan); `syncNow({user})` (refresh session ? push ? pull, best-effort, offline ? `SyncResult.offline`); push vehicles/passes/reservations/sessions/payments (dependency check �2.4: thieu cha ? deferred; 404 PATCH ? POST lai; 400 fatal + tat co local); pull zones/spots (LWW + echo-skip + spot derived) + mine-only vehicles/passes/reservations (chong trung plate+khung chong lan, user_id = me.id)/sessions/payments (append-only match session+amount+paid_at) |
| `lib/repos/customer_repo.dart` | `requestPass`/`cancelPass`/`createReservation`/`cancelReservation`/`sweepExpired` enqueue outbox trong CUNG transaction (sweep: expired?no_show mirror BE-045) |
| `lib/repos/parking_repo.dart` | `checkIn` enqueue vehicles+sessions (+reservations khi consume ma giu cho ? active); `checkOut` enqueue sessions+payments (query id payment vua insert) |
| `lib/state/providers.dart` | `syncRepoProvider` + `syncStatusProvider`/`SyncStatus` (at/offline � hien thi 1 dong xam) |
| `lib/app.dart` | `_maybeLaunchSweep`: sau `retryPending` legacy ? 1 vong `syncRepo.syncNow(user)` best-effort nen, ket qua ? `syncStatusProvider` |
| `lib/widgets/sync_status.dart` (moi) | `SyncStatusLine`: "Da dong bo HH:MM" / "Ngoai tuyen � se dong bo khi co mang." + nut refresh chay `syncNow` (khong chan UI) |
| `lib/screens/map_screen.dart` | Them `SyncStatusLine` tren list khu |
| `lib/screens/customer_more.dart` | Them `SyncStatusLine` tren "Ve dang dung"; sau `pushed` ? 1 vong `syncNow` + refresh list (pull ve khop server) |
| `test/sync_mo026_test.dart` (moi, 20 tests) | LWW 6 case, echo-skip 3, map enum 6, helpers pull 3, push-order + permanent 2 |

## Gioi han con lai (ghi ro � khong phai bug sot)
1. Pull single-page (200/page 1): bai >200 xe/ve/reservation thi thieu � can cursor pagination khi bai lon.
2. `pricing_rules`/anh entry-exit/`contracts`/`access_card`: bo qua (local-only nhu desktop D2).
3. Zone pull ve gia local = 0 (price local-only �1 #3 � khong tinh gia tu server).
4. Pass pull ve `zone NULL` (= Moi khu) va `remote_push_pending = 0` � quet duyet tay nhu luong MO-023.
5. Payment pull chi theo 20 sessions da map gan nhat (gioi han query PB).
6. Money-safety gate lite (khoa nhom payments trong dot chay) � chua co man hinh doi soat nhu desktop BE-045.
7. Test thiet bi that: PENDING user (sync that can mang + lot staging; VM chi cover pure engine).

## Verification (05/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)
- `flutter analyze` ? **No issues found!**
- `flutter test` ? **All tests passed! (193 tests: 173 cu + 20 moi MO-026)**
- grep `print(|debugPrint(` trong `lib/` ? 0 match that (3 match la `fingerprint` trong remember_session_store � khong phai print)
- KHONG chay app, KHONG dung desktop/Electron (theo contract).
---

# MO-027 - Sync trung thuc mobile (noi DS-027 S1/S2a/S3-mobile: 3 FAIL)

## Pham vi (theo contract MO-027)

- Chi `mobile/*`. Doc `D:\DA\specs\design-qa-05.md` S1/S2a/S3 (FAIL + file:dong),
  `lib/repos/sync_repo.dart`, `lib/widgets/sync_status.dart`,
  `lib/state/providers.dart`, `lib/screens/map_screen.dart`,
  `lib/data/sync_engine.dart` TRUC TIEP.
- KHONG dung desktop, KHONG sua server, KHONG man doi soat D4 full,
  KHONG cursor-pagination (>200 rows da khai o MO-026), KHONG doi engine LWW.

## Quyet dinh

### P1 - SyncStatusLine trung thuc (DS-027 S1 a/a2/b/c)

- `SyncResult` mo rong: `pushed/pulled` (giu) + `failed` (so collection pull
  fetch loi) + `payBlocked` (gate lite) + `pending` (outbox con ket) + `at`.
- Tung `_pull*` (7 collection) tra `int?`: `null` = fetch loi (phan biet voi
  `0` = khong co gi moi). `_pullAll` gom thanh `(pulled, ok, failed)`.
- `syncNow` CHI dong dau `at = now` khi `pullOk >= 1` (>=1 collection pull
  khong loi). Vong that bai toan phan -> `SyncResult(offline: true, at: null)`
  - caller giu `at` cu, UI hien "Ngoai tuyen (lan cuoi luc HH:MM)" (khong
  success gia, khong gio cu gia vo moi). `failed > 0` phan biet "keo ve 0 vi
  loi" voi "keo ve 0 vi khong co gi moi".
- `SyncStatus` + `pending`/`payBlocked` (mirror desktop `sync:status.pending`).
  `pendingOutboxCount()` dem `sync_outbox WHERE synced_at IS NULL`
  (loai `[PERMANENT]`, khong throw). Pure `syncLineText()` (test duoc):
  chua sync -> dong offline; offline + at cu -> "lan cuoi luc HH:MM";
  pending > 0 -> "Con N thay doi chua gui."
- 3 call site (`sync_status._refresh`, `app._maybeLaunchSweep`,
  `customer_more` sau push ve) deu truyen `pending`/`payBlocked`, giu `at` cu
  khi `r.at == null`.

### P2a - Gia zone pull 0d (DS-027 S2a)

- Pure `zonePriceLabel()`: `pricePerHour <= 0` -> "Khu X - Lien he quay"
  (KHONG render "0d/gio"); gia duong giu format `vnd()` ("5.000 d/gio").
- `map_screen.dart` (sheet chi tiet o) dung helper nay. Seed local van co
  gia that nen chi zone pull (gia local-only = 0) moi roi vao nhanh an.

### P3-mobile - Gate lite lo ra UI + persist (DS-027 S3)

- Co `pay_blocked` persist trong `sync_kv` (`_get/_setPayBlockedFlag`,
  idempotent, khong throw): 3 loi payment lien tiep -> khoa + luu co; 1 payment
  day thanh cong -> mo khoa + xoa co. Khong con reset im lang sang vong sau.
- `SyncResult.payBlocked` -> `SyncStatus.payBlocked` -> `SyncStatusLine` dong
  vang (`AppColors.warningText`, khong them mau ngoai tokens):
  "... Thanh toan tam giu dong bo - bao quay."

### P2b/P2c, #4 (ghi ro - ngoai scope, khong code)

- 2b (reservation trung bi skip im lang) + 2c (copy "pending" local vs
  "confirmed" server): chap nhan defer sang Phase D4 dung plan QA; khong them
  man xung dot/mock copy trong MO-027.
- #4 cursor-pagination + pull payments 20 sessions: giu nguyen gioi han MO-026.

## File da tao/sua (chi `mobile/`)

| File | Thay doi |
|---|---|
| `lib/repos/sync_repo.dart` | `SyncResult` + `failed/payBlocked/pending`; `_pull*` -> `int?` (null = loi fetch); `_pullAll` -> `(pulled, ok, failed)`; `_pushAll` -> `(pushed, payBlocked)` + persist co `sync_kv.pay_blocked` (khoa 3 loi, mo khi 1 payment qua); `syncNow` chi `at=now` khi `pullOk>=1`, else offline + giu at cu; + `pendingOutboxCount()` |
| `lib/state/providers.dart` | `SyncStatus` + `pending/payBlocked`; pure `syncLineText()` + `zonePriceLabel()` (dung `vnd()`) |
| `lib/widgets/sync_status.dart` | `_refresh` giu at cu + luu pending/payBlocked; offline+at cu -> "lan cuoi luc HH:MM"; payBlocked -> dong vang; tach `_line()` |
| `lib/screens/map_screen.dart` | Sheet chi tiet o dung `zonePriceLabel()` (gia 0 -> "Lien he quay") |
| `lib/app.dart`, `lib/screens/customer_more.dart` | Call site truyen `pending`/`payBlocked`, giu at cu khi `r.at == null` |
| `test/sync_truthful_mo027_test.dart` (moi, 8 tests) | `syncLineText` 5 + `zonePriceLabel` 3 |

## Verification (05/12/2026, Flutter 3.47.9, `D:\flutter\bin\flutter.bat`)

- `flutter analyze` -> **No issues found!**
- `flutter test` -> **All tests passed! (201 tests: 193 cu + 8 moi MO-027)**
- grep `print(|debugPrint(` trong `sync_repo.dart` + `sync_status.dart` -> 0 match
- KHONG chay app, KHONG dung desktop/Electron (theo contract).
- Chua cover tren VM (ghi ro cho QA): gate persist qua restart (sync_kv tren DB
  that), pending count voi outbox that, pull loi tung collection voi PB staging
  (timeout/500), dong vang gate tren man hinh that, "Lien he quay" voi zone pull moi.

---

# MO-028 — Build APK release co dong bo (noi MO-026/027)

## Xac nhan dau vao (doc TRUC TIEP, khong sua code nghiep vu)

- `implementation-summary.md` §MO-026 (193 tests) + §MO-027 (201 tests) da
  `verified`; HEAD `0080f1e` (chua MO-026 `1d8c603` + MO-027 `1f4bca9`
  + docs QA2) — APK build tu HEAD nen CO code sync moi (pull + outbox +
  gate trung thuc), du test 2 may that voi desktop BE-043→046.

## Build config (giu nguyen, KHONG doi gradle)

- `android/app/build.gradle.kts:56-57`: `isMinifyEnabled = false`,
  `isShrinkResources = false` — R8/minify DISABLED (JDK 25 fail, da biet
  tu truoc) → APK ~115MB, khong Firebase moi.
- Moi truong build: `JAVA_HOME=C:\Program Files\Java\jdk-25.0.2`
  (java 25.0.2 LTS), `ANDROID_HOME=D:\android-sdk`,
  Flutter 3.47.9 (`D:\flutter\bin\flutter.bat`).

## Ket qua

- `flutter analyze` → **No issues found!**
- `flutter build apk --release` → Built
  `build\app\outputs\flutter-apk\app-release.apk` (**115.6MB**,
  121.178.820 bytes, Gradle `assembleRelease` 170.2s).
  Warning vo hai: KGP workmanager_android (Built-in Kotlin P2), tree-shake
  MaterialIcons (99.6% reduction, binh thuong).
- Version `1.0.0+1` (`pubspec.yaml`), commit build `0080f1e`.
- Upload GoFile OK → **https://gofile.io/d/aO7ORN0O**
  (fileId `2f3dc56f-f0c5-473d-a11b-f8a0156d6116`, md5
  `2ebf2daefedcc3a3108762d3b807a369`).

## Verification

- `verified` (build scope): analyze sach + APK build xong + upload co link.
  APK cai duoc nhung CHUA test tren may that (khong chay camera/ANPR theo
  contract) — user cai tu link GoFile tren va test sync 2 may that voi
  desktop BE-043→046.

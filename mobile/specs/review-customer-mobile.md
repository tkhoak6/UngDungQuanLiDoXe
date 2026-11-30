# Review luồng khách hàng mobile (RV-005) — tĩnh, không sửa code

- **Phạm vi**: chỉ `D:\DA\mobile/*`, đọc tĩnh, KHÔNG chạy app, KHÔNG đụng desktop/Firebase.
- **File đã đọc trực tiếp**: `lib/repos/customer_repo.dart`, `lib/repos/hybrid_auth_repo.dart`,
  `lib/repos/auth_repo.dart`, `lib/repos/parking_repo.dart`, `lib/repos/qr_repo.dart`,
  `lib/repos/staff_repo.dart` (SyncQueue), `lib/screens/customer_main.dart` (đặt chỗ),
  `lib/screens/customer_vehicles.dart`, `lib/screens/customer_more.dart` (vé),
  `lib/screens/map_screen.dart`, `lib/screens/auth.dart`, `lib/screens/customer_profile.dart`,
  `lib/screens/anpr_sheet.dart`, `lib/app.dart`, `lib/main.dart`, `lib/state/providers.dart`,
  `lib/state/session_actions.dart`, `lib/data/remember_session_store.dart`,
  `lib/data/qr_key_store.dart`, `lib/core/{reservations,validators,anpr,qr_ticket}.dart`,
  `lib/widgets/qr_views.dart`, `lib/notifications/{notification_scheduler,notification_service,notification_logic,notification_content,notification_widgets}.dart`,
  `D:\DA\specs/mobile-app.md`, `D:\DA\specs/notifications.md`.
- **Kết quả**: 15 issue (5 Critical + 10 Major), sắp xếp theo hành trình khách
  (mở app → đăng ký → xem map → đặt chỗ → QR → nhắc → đổi pass).
- **Verification**: `partially_verified` — toàn bộ là đọc code tĩnh, mỗi issue có bước tái hiện
  bằng tay trên điện thoại nhưng chưa chạy app/không có test tự động xác nhận.

---

## §QA — Nghiệm thu DS-020 (Phase 3, nối RV-005 + MO-020)

Phạm vi: đọc tĩnh code thật (KHÔNG sửa code, KHÔNG chạy app, KHÔNG Firebase),
đối chiếu `review-customer-mobile.md` (15 issue) với
`mobile/specs/implementation-summary.md` §MO-020 + code trực tiếp (`mobile/lib/*`).
Điểm soi kỹ theo delegation: local wall-clock còn sót UTC; `requireCustomer`
fresh (desktop) / remember revoke-all; `spots:list` guest ẩn plate; sync card
lừa user (RV5-05 chọn đổi nhãn); cross-device P2 ghi rõ.

### Kết quả từng issue (PASS/FAIL)

- **RV5-01 — PASS.** `_goOrHold` giữ link + toast "Đăng nhập để xem mã."
  (`app.dart:335-349`); `ref.listen(session)` login xong `go` nốt link đã giữ
  (`:380-388`). Guest vẫn ở `/map` là đúng ý (không điều hướng lậu).
- **RV5-02 — PASS.** `saveSession` DELETE token cũ trong CÙNG transaction với
  INSERT token mới (`remember_session_store.dart:213-225`) — token cũ chết ngay
  khi xoay vòng (restore + login đè đều dính).
- **RV5-03 — PASS.** Peek máy đang nhớ ai trước login (`hybrid_auth_repo`
  `peekRememberedUser`) + SnackBar "Máy đang nhớ {SĐT cũ}…" sau login khác user
  (`auth.dart`) — best-effort, không chặn login.
- **RV5-04 — PASS (giới hạn đã ghi rõ).** Cờ `needs_server_sync` (DB v5) +
  banner/nút "Đồng bộ ngay" ở Cá nhân đẩy THẬT qua `pbRegisterCustomer`/login
  +mirror (`hybrid_auth_repo.ts:158-209`). Không auto-retry lúc mở app vì app
  KHÔNG lưu password — banner giữ tới khi user đồng bộ tay là luồng chính đã
  thống nhất (P2).
- **RV5-05 — PASS (đúng phương án đã chọn).** Nút đổi nhãn trung thực
  "Ghi nhận kiểm tra (n)" + helper "Chưa đẩy lên máy chủ — đồng bộ thật ở P2."
  + SnackBar nói rõ (`customer_profile.dart:571-587`; `staff_repo.dart:167`
  comment). `pushNow` giữ semantics cũ (ghi `last_sync_at`) — KHÔNG còn lừa
  user là "đã đồng bộ".
- **RV5-06 — PASS.** `availability` cộng `reserved` (`parking_repo.dart:51`,
  `ZoneAvailability.reservedSpots`) + banner `occupied+reserved`
  (`map_screen.dart:219-226`) — hết báo "ĐÃ ĐẦY (0/20)" oan.
- **RV5-07 — PASS.** Validate `_zoneId` sau mỗi lần tải zones: hết chỗ →
  fallback khu còn chỗ đầu tiên (null khi tất cả đầy) + SnackBar 1 lần/zoneId
  + `didUpdateWidget` reset khi deep-link đổi (`customer_main.dart:62,100,
  333,467-473`) — value dropdown luôn hợp lệ, hết assert đỏ/debug trống.
- **RV5-08 — PASS chức năng, FAIL đồng hồ (xem NEW-QA-M1).** Trả ô về
  `available` trong cùng txn + trả mã vừa hết hạn để hủy alarm E2
  (`customer_repo.dart:289-313`) — đúng. NHƯNG predicate so `expires_at` local
  với `datetime('now')` UTC nên sweep chạy trễ ~7h (giờ VN).
- **RV5-09 — PASS.** Consume dùng ĐÚNG `spot_id` đã giữ (`reserved→occupied`,
  không chiếm ô mới); `cancelReservation` cho `pending` + `active` chưa
  check-in (ô `reserved` → trả ô), `active` đã check-in → `ALREADY_CONSUMED`
  ("ra quầy"); quota chỉ đếm `pending` (`customer_repo.dart:342-350,
  409-446`; `parking_repo.dart:133-166`).
- **RV5-10 — PASS.** Countdown card đếm tới `start_time` (`minutesToStart`,
  `customer_main.dart:778`) + diff pending rớt → hủy alarm E2 post-frame —
  đúng (không còn đếm tới `end+20p`).
- **RV5-11 — PASS.** Nút quét đã LUÔN hiện mọi mode (PlateField suffix + nút
  dropdown); `extractCandidates` ghép bộ ba dòng kề ("51H/123/45" ok),
  `bestEffort` bỏ dòng rác (giờ/ngày/mảnh 1 ký tự) trước prefill (`anpr.dart`).
- **RV5-12 — PASS (P2 ghi rõ, không lừa user).** Check-in bắt buộc SĐT chủ xe
  (validate 10 số, gắn/fill `owner_phone` — `parking_repo.dart:73-90,167-179`,
  ô `staff_ops.dart:32-63`). Empty-state hint ghi rõ cùng máy thì hiện, khác
  máy chờ P2 (`customer_vehicles.dart:162`: "…(cùng máy). Đồng bộ khác máy là
  P2.").
- **RV5-13 — PASS.** Body E2 "Tới trước {end+20p} nếu không chỗ sẽ tự hủy."
  (`notification_content.dart:79-95`, `deadlineHm = end+20p` khớp `expires_at`
  sweep thật).
- **RV5-14 — PASS.** Key tóm tắt `e1.summary.<ngày>.<mốc>` cũng dedupe
  (`notification_scheduler.dart:152-153`); gộp → đánh dấu luôn key riêng từng
  vé qua `alsoMark` (launch + background daily).
- **RV5-15 — PASS.** Đổi MK verify local → thử server TRƯỚC (ok mới đổi local
  + tắt cờ; từ chối → throw `SERVER_MISMATCH`/`SERVER_REJECT`, local GIỮ
  NGUYÊN; offline → local + bật cờ) + thành công `signOut` bắt login lại
  (`hybrid_auth_repo` `changePassword`, `customer_profile.dart`).

### Issue mới phát hiện

- **NEW-QA-M1 [High] — sweep mobile so local với UTC (trễ ~7h, giữ ô ma).**
  File: `mobile/lib/repos/customer_repo.dart:292,309`
  (`expires_at < datetime('now')`). `expires_at` ghi bằng `stampOf(DateTime.now())`
  là **giờ tường local** (`core/reservations.dart:41-43`), còn `datetime('now')`
  của SQLite là **UTC** — ở VN (UTC+7) sweep chỉ nổ sau hạn thật ~7h. Hệ quả:
  countdown (local–local, đúng) đã báo "Đã quá giờ hẹn" nhưng status vẫn
  `pending`, ô vẫn `reserved`, E2 vẫn bắn cho mã đã hết hạn thật (hủy alarm
  trễ theo sweep). Đây đúng là lớp bug desktop RV04-04/08 mà desktop đã sửa
  bằng `localNowStr` param (BE-029) nhưng mobile còn sót. Fix gợi ý: so bằng
  giờ tường local từ Dart (truyền `stampOf(DateTime.now())` làm param thay
  `datetime('now')`), mirror desktop `sweepExpiredReservations(db, nowLocal)`;
  `created_at/paid_at DEFAULT (datetime('now'))` (`app_db.dart:73-262`) là audit
  UTC giữ nguyên, không đụng.
- (Không tính FAIL) `_goLink` (`app.dart:351-357`) vẫn `return` im lặng khi
  guest — chấp nhận được vì đường tap chính đã qua `_goOrHold` có toast+hold;
  cold-start `initialNotifLink` nên đi qua cùng đường hold khi chưa login.

### Verdict tổng: ❌ FAIL

15/15 issue gốc PASS (4 cái có giới hạn/P2 đã ghi rõ và đúng phương án), nhưng
**1 issue mới mức High (NEW-QA-M1)** — sweep UTC trễ 7h làm RV5-08/RV5-10 chỉ
đúng một nửa (trả ô + hủy alarm đều trễ). Sửa 2 dòng predicate sweep sang giờ
tường local rồi QA lại luồng: giữ chỗ → không check-in → qua `end+20p` → status
`expired` + ô về `available` + E2 không bắn nữa.

- Verification QA này: **partially_verified** (đọc tĩnh code trực tiếp, chưa
  chạy app/thiết bị thật).

---

## Mở app

### RV5-01 [Major] Tap thông báo khi chưa đăng nhập bị nuốt im lặng
- **File**: `lib/app.dart:329-335` (`_goLink`: `if (session == null) return;`).
- **Tái hiện tay**: đặt 1 giữ chỗ → nhận E2 → đăng xuất → tap vào push E2/E1 →
  app mở ở `/map` guest, không điều hướng, không báo gì, `initialNotifLink` đã bị xóa
  (`_consumeInitial` 304-313) nên tap lại cũng mất.
- **Gợi ý**: khi chưa login thì giữ link lại và sau khi login thành công mới `go`, nếu guest thì toast "Đăng nhập để xem mã".

### RV5-02 [Major] Xoay vòng remember-me không thu hồi token cũ (token cũ vẫn sống)
- **File**: `lib/data/remember_session_store.dart:191-231` (`saveSession` chỉ INSERT token mới,
  không DELETE token vừa dùng); gọi từ `lib/repos/hybrid_auth_repo.dart:285-293`.
- **Tái hiện tay**: login remember ON → kill app → mở lại (resume OK) → lấy token cũ
  (trước khi xoay) dùng lại — vẫn còn trong bảng `remember_tokens`, không bị thu hồi.
- **Gợi ý**: trong `saveSession` khi xoay vòng thì DELETE `token_hash` của token vừa verify xong.

### RV5-03 [Major] Máy dùng chung: login SĐT thứ hai đè slot, lần mở sau vào nhầm tài khoản
- **File**: `lib/data/remember_session_store.dart:164-168,227-230` (4 key đơn, 1 user duy nhất).
- **Tái hiện tay**: máy gia đình login SĐT A (remember ON) → đăng xuất? không —
  login luôn SĐT B → secure storage chỉ giữ B, token của A vẫn sống mồ côi trong DB;
  mở app luôn vào B, A phải login lại tay mà không được báo trước.
- **Gợi ý**: khi phát hiện `stored.userId != vừa login` thì toast rõ "Máy đang nhớ SĐT B — SĐT A cần đăng nhập lại".

## Đăng ký

### RV5-04 [Critical] Đăng ký offline: sync server chỉ thử 1 lần rồi bỏ, khách không có cách đồng bộ lại
- **File**: `lib/repos/hybrid_auth_repo.dart:139-144` (`unawaited(_syncNewAccountToServer…)` 1 lần),
  `:152-201` (rớt mạng → chỉ log "pending", không hàng đợi/không retry lần sau);
  `lib/screens/auth.dart:241-256` (set session → router đá sang `/c/map` ngay nên note vàng/snackbar
  "chưa đồng bộ" gần như không bao giờ đọc được); khách không có nút "Đồng bộ ngay"
  (chỉ staff có ở `customer_profile.dart:445-457`).
- **Tái hiện tay**: tắt mạng → Đăng ký SĐT mới → vào app bình thường → bật mạng lại,
  mở app nhiều lần → tài khoản vẫn chỉ nằm trên máy này; mất/cài lại máy là mất tài khoản.
- **Gợi ý**: thêm cờ `needs_server_sync` + thử lại lúc mở app có mạng và nút "Đồng bộ" ở Cá nhân.

### RV5-05 [Major] Nút "Đồng bộ ngay" là stub — số pending không bao giờ thực sự đẩy đi
- **File**: `lib/repos/staff_repo.dart:179-182` (`pushNow` chỉ ghi `last_sync_at`, không đẩy
  `pending_sync` nào); `lib/db/app_db.dart:434` (đếm pending).
- **Tái hiện tay**: làm vài giao dịch offline (giữ/hủy chỗ) → Tôi → "Đồng bộ ngay (n)" →
  số vẫn nguyên sau lần mở sau, không lỗi không báo, khách tưởng đã sync.
- **Gợi ý**: hoặc đẩy thật, hoặc đổi nhãn thành "Ghi nhận kiểm tra (chưa đẩy server)" để khỏi lừa user.

## Sơ đồ

### RV5-06 [Major] Ô "đang giữ chỗ" không được đếm ở đâu — map báo đầy sai, banner ghi "(0/20)"
- **File**: `lib/repos/parking_repo.dart:29-52` (`availability` chỉ đếm available/occupied/maintenance,
  `reserved` rơi vào hư không); `lib/screens/map_screen.dart:156-158` (`full = free == 0`);
  `:219-223` (banner đếm `occupied`, bỏ qua `reserved`).
- **Tái hiện tay**: giữ 1-2 chỗ trong khu gần đầy → quay lại Sơ đồ → strip "Còn 0/N · ĐÃ ĐẦY"
  trong khi chưa có xe nào đỗ, banner E3 ghi "Bãi đã đầy (0/20)" vô nghĩa với khách.
- **Gợi ý**: cộng `reserved` vào occupancy ở cả `availability()` lẫn banner, hoặc trừ khỏi mẫu số.

### RV5-07 [Major] Deep-link giữ chỗ từ map crash/trống khi khu vừa hết chỗ
- **File**: `lib/screens/customer_main.dart:442-460` (`initialValue: _zoneId` trong khi
  `items` disable/loại khu hết chỗ; `_zoneId` gán từ `widget.zoneId` ở `:74`).
- **Tái hiện tay**: ở map tap ô trống → "Giữ chỗ tại A" → nhờ máy khác giữ nốt chỗ cuối →
  màn form mở với khu đã đầy → dropdown giá trị không hợp lệ (đỏ/trống, debug còn assert).
- **Gợi ý**: khi zoneId không còn trong list còn chỗ thì fallback khu còn chỗ đầu tiên + toast.

## Đặt chỗ

### RV5-08 [Critical] Hết hạn không trả ô — "ma giữ chỗ" làm đầy khu dần dần
- **File**: `lib/repos/customer_repo.dart:285-290` (`sweepExpired` chỉ đổi status, không đụng
  `parking_spots`); so với `cancelReservation :403-411` có trả ô.
- **Tái hiện tay**: giữ chỗ → không check-in, đợi qua giờ kết thúc +20p → mở lại list thấy
  "Hết hạn" nhưng Sơ đồ vẫn mất 1 ô (⏳ mãi) → lặp vài lần là khu báo `ZONE_FULL` oan.
- **Gợi ý**: trong cùng transaction của `sweepExpired` trả các `spot_id` còn `reserved` về `available`.

### RV5-09 [Critical] Check-in bằng mã giữ chỗ không dùng ô đã giữ, vé `active` kẹt không hủy được
- **File**: `lib/repos/parking_repo.dart:157-164` (consume mã chỉ set `active`, vẫn chiếm ô mới/
  ô tự chọn, ô đã giữ nguyên `reserved`); `lib/repos/customer_repo.dart:320-327`
  (quota đếm cả `active`), `:384-395` (`cancelReservation` chỉ cho `pending`).
- **Tái hiện tay**: khách giữ chỗ → ra quầy check-in bằng mã → ô giữ cũ thành ma (không ai trả được
  vì đã `active`), quota "2 chỗ" bị ăn oan, khách không tự hủy được vé `active`.
- **Gợi ý**: lúc consume thì gán `spot_id` của reservation cho session và cho phép hủy/nhả khi `active` chưa check-in.

### RV5-10 [Major] Countdown đếm tới giờ kết thúc +20p, vé chết vẫn bắn nhắc
- **File**: `lib/screens/customer_main.dart:761-769` (`minutesToExpiry(expiresAt)`,
  `expiresAt = end + 20p` ở `customer_repo.dart:344`); hủy alarm chỉ có ở hủy tay
  (`customer_main.dart:293-298`, `notification_scheduler.dart:339-347`), sweep hết hạn không hủy.
- **Tái hiện tay**: giữ 60p → card luôn ghi "Hết hạn sau ~80p" (thừa 20p) → để vé tự hết hạn →
  tới giờ start −20p máy vẫn bắn E2 cho mã đã `expired`.
- **Gợi ý**: countdown đếm tới `start_time`, và `sweepExpired`/không check-in thì `cancelReservation` alarm E2.

### RV5-11 [Major] ANPR: đúng case khách phổ biến nhất lại không có nút quét, OCR 3 mảnh bó tay
- **File**: `lib/screens/customer_main.dart:477-548` (nút "Quét biển số" chỉ khi `vehicles.length > 1`,
  1 xe thì ô `PlateField` trơ); `lib/core/anpr.dart:73-81` (ghép 2 dòng chỉ thử cặp kề,
  "51H/123/45" thành 3 mảnh thì trượt), `:104-111` (`bestEffort` lấy dòng đầu — hay là logo/giờ).
- **Tái hiện tay**: tài khoản 1 xe → form đặt chỗ không có nút quét; chụp biển xe máy nhòe thành
  3 dòng → màn confirm prefill "BAIXE"/"51H", khách phải gõ lại toàn bộ.
- **Gợi ý**: luôn hiện nút quét cạnh ô biển số và thử ghép 3 mảnh + bỏ dòng rác trước khi prefill.

## Vé / QR

### RV5-12 [Critical] Vé đang đỗ không bao giờ hiện trên máy khách — QR luôn là ô "chưa có mã"
- **File**: `lib/repos/parking_repo.dart:124-134` (check-in tạo xe chỉ có plate/type, không
  `owner_phone`); `lib/repos/customer_repo.dart:40-51` (`myParkedSessions` lọc `owner_phone = ?`),
  `:14-24` (`myVehicles` tương tự) — hai DB local mỗi máy nên quầy và khách không chung dữ liệu.
- **Tái hiện tay**: quầy check-in biển số cho khách (đúng SĐT) → khách mở tab Vé/Xe tôi →
  "Không có xe nào đang đỗ"/"Bạn chưa có xe nào", QR chỉ là dòng "QR sẽ hiện khi có mạng".
- **Gợi ý**: bắt buộc nhập SĐT chủ xe lúc check-in (lưu `owner_phone`) và có luồng lấy vé về máy khách.

### RV5-13 [Major] Nhắc E2 ghi sai hạn — khách tới đúng giờ vẫn mất chỗ mà không hiểu vì sao
- **File**: `lib/notifications/notification_content.dart:79-91`
  (`'Tới trước $startHm nếu không chỗ sẽ tự hủy'`), mâu thuẫn `customer_main.dart:234`
  ("Tự hủy sau 20 phút quá giờ kết thúc").
- **Tái hiện tay**: giữ chỗ 14:00-16:00 → push ghi "Tới trước 14:00 nếu không…" → tới 14:05
  bị hỏi vì sao mất chỗ trong khi sheet trong app ghi được trễ tới 16:20.
- **Gợi ý**: sửa body thành "Tới trước {start+20p} (16:20) nếu không chỗ sẽ tự hủy".

## Nhắc E1 / đổi pass

### RV5-14 [Major] E1 tóm tắt không dedupe key tóm tắt — mở app là bắn lại
- **File**: `lib/notifications/notification_scheduler.dart:142-169` (key riêng `e1.…` được check,
  key `e1.summary.…` không được check trước khi dựng; key riêng không bao giờ được đánh dấu
  khi đi đường tóm tắt); `runLaunchSweep :475-487`, `runBackgroundDaily :569-580`.
- **Tái hiện tay**: có ≥2 vé cùng mốc D-3 → mở app thấy push tóm tắt → kill app mở lại →
  lại thấy đúng push đó (mỗi lần mở 1 lần).
- **Gợi ý**: check `sentKeys` cho cả `dedupeKey` tóm tắt trước khi dựng và đánh dấu key riêng khi gộp.

### RV5-15 [Critical] Đổi mật khẩu chỉ đổi local — server lệch, máy mới login bằng MK mới thất bại
- **File**: `lib/repos/auth_repo.dart:150-170` (chỉ UPDATE `users` local);
  `lib/screens/customer_profile.dart:202-222` (không sync, session hiện tại vẫn sống);
  login online-first ở `lib/repos/hybrid_auth_repo.dart:88-120` (thử MK mới lên server → rớt
  về local im lặng, badge "Ngoại tuyến" gây hiểu nhầm).
- **Tái hiện tay**: có mạng → Cá nhân → đổi MK → OK → sang máy khác (hoặc xóa app cài lại)
  login bằng MK mới → báo sai MK; máy cũ vẫn hiển thị như không có gì.
- **Gợi ý**: đẩy đổi MK lên server (hoặc chặn + báo rõ "chỉ đổi trên máy này"), và bắt login lại phiên hiện tại.

---

## §QA2 — Phúc tra NEW-QA-M1 (nối MO-021 + BE-031/FE-038)

Phạm vi: đọc tĩnh, KHÔNG viết code. Đối chiếu `review-customer-mobile.md`
§QA + `mobile/specs/implementation-summary.md` §MO-021 + code trực tiếp
(`mobile/lib/repos/customer_repo.dart` predicate sweep, `customer:ticket-qr`
không áp dụng mobile — ghi rõ, `passes:cancel` desktop BE-031 không áp dụng
mobile — ghi rõ).

### Kết quả từng mục (PASS/FAIL)

- **M1-1 — predicate SELECT local–local — PASS.** `sweepExpired`
  (`customer_repo.dart:295-300`): `now = nowLocal ?? stampOf(DateTime.now())`,
  SELECT `WHERE status='pending' AND expires_at < ?` với `[now]` (bound param
  Dart, không còn `datetime('now')` trong SQL). `stampOf` = giờ tường local
  (`core/reservations.dart`) — khớp `expires_at` ghi bằng `stampOf(now)` lúc
  tạo giữ chỗ. Hết trễ ~7h ở VN.
- **M1-2 — UPDATE + trả ô ma — PASS.** UPDATE cùng predicate `expires_at < ?`
  với `[now]` (`:315-318`); loop trả từng `spot_id` còn `reserved` về
  `available` (`:306-311`, guard `status='reserved'` giữ nguyên MO-020, không
  đụng ô đã consume `reserved → occupied`). Trả về `codes` để caller hủy
  alarm E2 — đúng chuỗi MO-020 (`customer_main.dart` `_knownPending` không đụng).
- **M1-3 — tương thích caller + test — PASS.** Chữ ký
  `sweepExpired(d, {String? nowLocal})` — caller cũ (`myReservations`,
  `createReservation` qua `sweepExpired(txn)` không param) mặc định giờ máy,
  không vỡ. `nowLocal` inject được cho test. Comment `:291-294` ghi rõ KHÔNG
  dùng `datetime('now')` + lý do UTC→trễ 7h. Test `sweep_local_mo021_test`
  (4 tests, §MO-021) + full 143 tests pass theo summary.
- **M1-4 — không hồi quy (audit UTC + RV5-08/10) — PASS.**
  `created_at/paid_at DEFAULT (datetime('now'))` giữ nguyên (audit UTC, đúng
  gợi ý QA — không đụng). RV5-08 (trả ô trong cùng txn) + RV5-10 (countdown
  tới `start_time` + diff rớt hủy alarm E2 post-frame) giữ nguyên logic
  MO-020, chỉ đúng giờ hơn vì sweep nay nổ đúng hạn. Grep `datetime('now')`
  trong `customer_repo.dart` chỉ còn 1 hit là chữ trong comment (không phải
  SQL/log). `passes:cancel` fresh-lock (BE-031) và `ticketQr` `{pass_code}`
  (FE-038) là desktop-only — mobile không có IPC tương đương, không áp dụng.

### Verdict tổng §QA2: ✅ PASS

4/4 PASS. NEW-QA-M1 đã đóng: sweep mobile local–local, hết ô ma trễ 7h,
E2 không còn bắn cho mã đã hết hạn thật. RV5-08/RV5-10 nay đúng cả giờ.

- Verification QA này: **partially_verified** (đọc tĩnh code trực tiếp,
  chưa chạy app/thiết bị thật múi giờ Asia/Ho_Chi_Minh).

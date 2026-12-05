# DS-027 — Design QA nghiệm thu đồng bộ 2 chiều (Phase D1–D3.5 + MOB-1)

> Scope: QA tĩnh, KHÔNG code. Ngày: 2026-12-05.
> Đọc trực tiếp: `specs/pb-sync-plan.md` (§2 LWW/60s, §3 phase), `specs/backend-summary.md`
> §BE-043/044/045/046 + `specs/be-044-sync-push.md` §3 QA manual,
> `mobile/specs/implementation-summary.md` §MO-026 (7 giới hạn),
> `src/main/sync-worker.ts`, `src/main/sync-engine.ts`,
> `mobile/lib/repos/sync_repo.dart`, `mobile/lib/widgets/sync_status.dart`,
> `mobile/lib/screens/map_screen.dart` + `customer_more.dart`.
> Phương pháp: `/impeccable critique` (heuristic review) + `/impeccable audit`
> (truthfulness/edge-case) + `/impeccable clarify` (copy). Không runtime 2 máy thật.

## Verdict tổng: ❌ FAIL

3/4 điểm FAIL. Điểm 4 PASS có ghi chú. Chi tiết từng điểm dưới đây
(file + dòng cụ thể để @leader chuyển @frontend / @node-developer / @flutter).

---

## 1. SyncStatusLine mobile có trung thực không — ❌ FAIL

**Kết luận:** trung thực khi online lần đầu / offline hoàn toàn (đúng tinh thần
MO-024 "không báo đỏ"), nhưng **báo sai 2 trường hợp**: (a) success giả khi
push/pull fail im lặng, (b) giờ sync cũ (stale) hiển thị như mới khi offline sau
đó. Pending của sessions/payments/reservations không có tín hiệu nào.

- (a) `mobile/lib/repos/sync_repo.dart:152-156` — khi `pushed == 0 && pulled == 0`
  vẫn trả `SyncResult(offline: false, at: now)` ("1 lần đồng bộ thành công").
  Nhưng `_pushAll`/`_pullAll` nuốt mọi lỗi bằng `catch (_) → return 0 / continue`
  (vd `_pullZones:793`, `_pushOne:267-269`), nên vòng sync **thất bại toàn phần**
  (mất mạng giữa chừng sau auth, PB 500, timeout từng collection) vẫn có thể rơi
  vào nhánh này và đóng dấu `at = now`. Dòng trạng thái sau đó hiện
  "Đã đồng bộ HH:MM" dù không có byte nào đi/về.
- (a2) `sync_repo.dart:140-151` — push fail một phần + pull fail toàn phần nhưng
  `pushed > 0` → trả success, `pulled = 0` bị giấu (không phân biệt
  "đẩy được N, kéo về 0 vì lỗi" với "kéo về 0 vì không có gì mới").
- (b) `mobile/lib/widgets/sync_status.dart:29` + `:45-47` — sau 1 lần sync thành
  công (`st.at != null`), các vòng offline sau giữ `at` cũ và
  `offline: r.offline && r.at == null` → `false`, text rơi vào nhánh
  "Đã đồng bộ HH:MM" (giờ cũ). User mở app offline 2 tiếng sau vẫn thấy giờ sync
  cũ như vừa xong — **im lặng gây hiểu nhầm**, đúng kiểu QA-3 cũ đã từng fail.
- (c) `mobile/lib/state/providers.dart:100-111` — `SyncStatus` chỉ có
  `{at, offline}`, **không có pending count** (desktop có `getPendingCount` ở
  `src/main/sync-engine.ts:91` và trả qua `sync:status.pending`, nhưng mobile
  không mirror). Vé có badge "Chờ mạng" (MO-024, `customer_more.dart:454`) nhưng
  sessions/payments/reservations kẹt pending thì **không chỗ nào hiện** —
  thu ngân/khách không biết còn N thay đổi chưa đẩy.
- Điểm tốt (ghi nhận): offline lần đầu hiện "Ngoại tuyến — sẽ đồng bộ khi có
  mạng." xám + nút refresh không chặn UI — đúng hợp đồng best-effort, không báo
  đỏ oan như MO-010 đã sửa.

**Đề xuất cho frontend (không code ở đây):** (i) chỉ set `at = now` khi ít nhất
1 collection pull về không lỗi (hoặc phân biệt pulled/failed); (ii) khi offline
mà `at` quá cũ (> N phút) thêm chữ "lúc HH:MM" hoặc quay về dòng offline;
(iii) mirror `pending` count vào `SyncStatusLine` ("Còn N thay đổi chưa gửi").

## 2. LWW 60s server-thắng + chống trùng có lộ gì ra UI — ❌ FAIL

**Kết luận:** luật LWW/de-dup dưới engine là đúng và có test, nhưng **3 chỗ rò
ra UI gây khó hiểu**, trong đó 1 chỗ hiển thị giá sai trắng trợn.

- (2a — nặng nhất) Zone pull về **giá local = 0** rồi render thẳng:
  `mobile/lib/repos/sync_repo.dart:841-842` insert zone mới với
  `'price_per_hour': 0, 'price_per_day': 0` (đúng §1 #3 local-only, MO-026 giới
  hạn 3 đã tự khai), nhưng `mobile/lib/screens/map_screen.dart:422` render
  `'Khu ${zone.code} · ${vnd(zone.pricePerHour)}/giờ'` từ chính row đó →
  **zone mới pull về hiện "0₫/giờ"**. Khách hiểu là gửi miễn phí. Desktop không
  dính vì giá desktop là nguồn viết, nhưng mobile read-only mà hiện 0đ là sai sự
  thật hiển thị. Fix gợi ý: ẩn giá khi zone có nguồn pull (hoặc "Liên hệ quầy").
- (2b) Chống trùng im lặng cả 2 đầu, **không có màn đối soát D4**:
  desktop `src/main/sync-engine.ts:709` `skipped-duplicate` (giữ bản local, chỉ
  `syncLogEvent` ra file log) và mobile `sync_repo.dart:1327` `return false`
  khi overlap — user đặt chỗ trên mobile trùng khung quầy đã giữ thì **không
  thấy gì**: không toast, không badge, không màn "xung đột sync" (plan §D4
  "màn hình xung đột" chưa build — đúng là out-of-scope, nhưng từ góc nhìn UX
  thì vé/đặt chỗ "biến mất" không lời giải thích). Tối thiểu cần 1 dòng trạng
  thái/b still-pending cho reservation bị skip.
- (2c) `confirmed → pending` (desktop `sync-engine.ts:418-432`, mobile
  `sync_engine.dart:120-134`) là quyết định đúng để quầy check-in được ngay,
  nhưng **copy trạng thái local hiện "pending"** trong khi server đã
  `confirmed` — nếu 2 máy cùng xem, một bên "đã xác nhận" một bên "chờ duyệt".
  Chấp nhận được ở V1 nhưng nên ghi chú trong helper text cho thu ngân, hiện
  chưa có.
- Điểm tốt (ghi nhận): `completed` terminal không bao giờ bị ghi đè
  (`sync-engine.ts:663`, mobile `sync_repo.dart:1305`); spot `occupied` giữ khi
  còn xe parked (ngoại lệ §2.3, cả 2 nền); echo-skip `[DEV:]` tránh flip-flop —
  engine đúng, chỉ thiếu mặt UI.

## 3. Money-safety gate có tín hiệu nào cho thu ngân — ❌ FAIL

**Kết luận:** gate tồn tại ở cả 2 nền nhưng **hoàn toàn vô hình với user**.
Tiền là nhóm rủi ro "Cao" theo ma trận plan (§3) mà khi gate kích hoạt, quầy
không biết mình đang ở chế độ chặn.

- Desktop: `src/main/ipc-handlers.ts:561-571` đã trả `payment_blocked` /
  `payment_block_reason` qua `sync:status`, nhưng **renderer không consume**:
  grep `payment_blocked|sync:status` trong `src/renderer/` = **0 match**.
  Không badge, không banner, không dialog — thu ngân tiếp tục thu tiền mặt
  trong khi push payments đang bị khóa, đối soát cuối ca mới phát hiện lệch.
- Mobile: `sync_repo.dart:186-212` có gate lite (3 lỗi payment liên tiếp →
  `payBlocked` bỏ qua payments phần còn lại của đợt), nhưng là **biến local
  trong 1 vòng chạy**: không persist, không đưa vào `SyncResult`, không provider
  nào đọc, `SyncStatusLine` không hiện. Sang vòng sau gate tự mở lại mà không ai
  hay đã từng khóa. Đúng như MO-026 giới hạn 6 đã tự khai
  ("chưa có màn hình đối soát như desktop BE-045") — và phía desktop thì màn đó
  cũng chưa tồn tại.
- Điểm tốt (ghi nhận): gate không xóa/undo local (`giữ row pending`), đúng
  "dừng khi lệch + báo đỏ" ở tầng engine; chỉ thiếu tầng hiển thị.

**Đề xuất:** desktop renderer đọc `sync:status.payment_blocked` → banner đỏ ở
màn Thu phí/Đối soát ca; mobile `SyncResult` thêm `payBlocked` → dòng vàng trong
`SyncStatusLine`. Đây là must-fix trước khi nghiệm thu tiền thật 2 máy.

## 4. Thứ tự pull/push có chỗ nào thấy dữ liệu nửa vời — ✅ PASS (ghi chú)

**Kết luận:** thứ tự đúng §2.4 cả 2 nền, dependency-check + deferred đầy đủ.
Không phát hiện case nửa vời nghiêm trọng. 2 ghi chú nhỏ:

- Desktop pull `zones → spots → reservations` (`sync-worker.ts:232-267`, đúng thứ
  tự §2.4); push `PUSH_ENTITY_ORDER` có `reservations → sessions → payments →
  refunds` (BE-045 §quyết định) — link correctness, đúng. Row thiếu cha →
  `deferred` retry batch sau (mobile `sync_repo.dart:193`, `593`, `654`).
- Mobile `_pullAll` (`sync_repo.dart:740-754`): `zones → spots → vehicles →
  passes → reservations → sessions → payments` — reference trước, transaction
  sau; session đòi zone mapped (`1505`), payment đòi session/pass mapped
  (`653-655`). Không có chỗ vé về trước zone.
- Ghi chú 1: pull mobile **single-page** (`perPage: 200/100`, page 1 duy nhất —
  `_pullZones:784`, `_pullSessions:1445`) trong khi desktop page-loop tới 50
  pages (`sync-worker.ts:71-91`). Bãi >200 xe/vé (MO-026 giới hạn 1 đã tự khai)
  → list nửa vời thật, nhưng đã được khai báo + ngoài scope MOB-1. Không trừ
  điểm, nhắc lại để @leader xếp cursor-pagination khi bãi lớn.
- Ghi chú 2: mobile pull payments chỉ theo **20 sessions đã map gần nhất**
  (`sync_repo.dart:1575-1576`, giới hạn 5 đã khai) → lịch sử thu tiền của vé cũ
  có thể thiếu row. Là giới hạn query PB đã biết, không phải bug thứ tự.

---

## Bảng tổng hợp

| # | Điểm soi | Verdict | File:dòng chính |
|---|----------|---------|-----------------|
| 1 | SyncStatusLine trung thực | ❌ FAIL | `mobile/lib/repos/sync_repo.dart:152-156`, `mobile/lib/widgets/sync_status.dart:29,45-47`, `mobile/lib/state/providers.dart:100-111` |
| 2 | LWW/chống trùng lộ UI | ❌ FAIL | `mobile/lib/repos/sync_repo.dart:841-842` + `mobile/lib/screens/map_screen.dart:422`; `src/main/sync-engine.ts:709`; `mobile/lib/repos/sync_repo.dart:1327` |
| 3 | Money-gate tín hiệu thu ngân | ❌ FAIL | `src/main/ipc-handlers.ts:561-571` vs `src/renderer/` (0 match); `mobile/lib/repos/sync_repo.dart:186-212` |
| 4 | Thứ tự pull/push nửa vời | ✅ PASS | `src/main/sync-worker.ts:232-267`; `mobile/lib/repos/sync_repo.dart:740-754` |

## Khuyến nghị cho @leader

1. **Must-fix trước runtime 2 máy:** 2a (giá 0đ/giờ trên map mobile) + 3
   (banner `payment_blocked` desktop renderer + tín hiệu gate mobile).
2. **Should-fix:** 1a/1b (success giả + stale time) và 1c (pending count).
3. 2b/2c (conflict UI D4) chấp nhận defer sang Phase D4 đúng plan, nhưng phải
   nói rõ trong hướng dẫn thu ngân rằng bản trùng bị giữ im lặng.
4. QA manual `be-044-sync-push.md` §3 (tạo zone → outbox → `sync:now` → PATCH
   không trùng, ngắt mạng retry) vẫn là checklist đúng cho vòng 2 máy; bổ sung
   case "mobile đặt trùng khung quầy" (expect: không bản sao, có log
   `skipped-duplicate`) và "sửa tiền server → gate đỏ + banner".

**Verification: `partially_verified`** (QA tĩnh trên code + spec, 193 mobile /
181 desktop tests đã xanh theo summary; chưa chạy runtime 2 máy thật nên 3 FAIL
trên là findings tĩnh chờ confirm live).

---

# QA2 — Phúc tra sửa sync (nối MO-027 / FE-049, ngày 2026-12-05)

> Scope: QA tĩnh, KHÔNG code. Đọc TRỰC TIẾP `./specs/design-qa-05.md` §1–§3
> (3 FAIL P1/P2a/P3) + `./specs/implementation-summary.md` §FE-049 +
> `mobile/specs/implementation-summary.md` §MO-027 +
> `mobile/lib/repos/sync_repo.dart`, `mobile/lib/state/providers.dart`,
> `mobile/lib/widgets/sync_status.dart`, `mobile/lib/screens/map_screen.dart`,
> `src/renderer/components/PaymentBlockedBanner.tsx`,
> `src/renderer/lib/useSyncStatus.ts`, `SessionsPage.tsx`/`AttendancePage.tsx`.
> Phương pháp: `/impeccable critique` (đối chiếu claim summary ↔ code thật) +
> `/impeccable audit` (truthfulness/a11y) + `/impeccable clarify` (copy).
> Không runtime 2 máy thật.

## Verdict tổng: ✅ PASS

4/4 điểm PASS (P1, P2a, P3-desktop, P3-mobile). 3 FAIL vòng trước đã được
đóng đúng file:dòng. Còn 2 ghi chú nhỏ (không trừ điểm, xem P1-ghi chú +
P3-mobile-ghi chú).

## P1 — SyncStatusLine trung thực (DS-027 §1 a/a2/b/c) — ✅ PASS

- (a/a2 success giả) **đóng**: `mobile/lib/repos/sync_repo.dart:202-215` —
  chỉ `at = DateTime.now()` khi `pullOk >= 1` (≥1 collection pull không lỗi);
  vòng thất bại toàn phần → `SyncResult(offline: true, at: null)`
  (caller giữ `at` cũ). `_pullAll:821-851` gom `(pulled, ok, failed)`,
  từng `_pull*` trả `int?` (`null` = fetch lỗi, phân biệt với `0` = không có
  gì mới) → `failed > 0` phân biệt "kéo về 0 vì lỗi" với "kéo về 0 vì không
  có gì mới". Claim MO-027 khớp code thật.
- (b stale time) **đóng**: `mobile/lib/widgets/sync_status.dart:32-39` —
  `r.at == null` → giữ `at` cũ + `offline: true`; `syncLineText`
  (`mobile/lib/state/providers.dart:132-141`) offline + at cũ →
  "Ngoại tuyến (lần cuối lúc HH:MM) — sẽ đồng bộ khi có mạng."
  (giờ cũ gắn chữ "lúc", không giả vờ vừa xong). Chưa sync → dòng offline.
- (c pending) **đóng**: `SyncStatus` + `pending/payBlocked`
  (`providers.dart:113-124`), `pendingOutboxCount()`
  (`sync_repo.dart:104`, loại `[PERMANENT]`, không throw), 3 call site
  (`sync_status._refresh`, `app._maybeLaunchSweep`, `customer_more`)
  đều truyền `pending`/`payBlocked`; text "Còn N thay đổi chưa gửi."
  (`providers.dart:134`). Mirror desktop `sync:status.pending` đúng đề xuất QA.
- Ghi chú (không trừ điểm): vòng pull **thành công một phần**
  (`pullOk ≥ 1` nhưng `failed > 0`) vẫn đóng dấu `at = now` + `offline: false`
  — `failed` có lưu trong `SyncResult` nhưng `syncLineText` không hiện số
  collection lỗi. Chấp nhận ở V1 (đúng hợp đồng "≥1 collection không lỗi"),
  nếu muốn chặt hơn thì thêm "Kéo về thiếu N nhóm" khi `failed > 0`.

## P2a — Giá zone pull 0đ (DS-027 §2a) — ✅ PASS

- `mobile/lib/state/providers.dart:146-149` `zonePriceLabel()`:
  `pricePerHour <= 0` → "Khu X · Liên hệ quầy" (không render "0₫/giờ");
  giá dương giữ format `vnd()`.
- `mobile/lib/screens/map_screen.dart:422-425` sheet chi tiết ô đã dùng
  helper này (comment MO-027 P2a). Không còn chỗ nào render `0₫/giờ` gây
  hiểu "miễn phí". Seed local vẫn có giá thật nên chỉ zone pull (giá
  local-only = 0) mới rơi vào nhánh ẩn — đúng ý đồ QA.

## P3-desktop — Banner `payment_blocked` renderer (DS-027 §3 desktop) — ✅ PASS

- Điểm đặt đúng contract: `SessionsPage.tsx:481-483` (đỉnh màn Thu phí,
  trên cả 2 tab check-in/out) + `AttendancePage.tsx:382-384` (tab đối soát
  ca, trên banner "chốt bù"). KHÔNG đặt ở RevenuePage/ManagementReports
  (read-only hậu kiểm — quyết định đúng, không ồn sai chỗ).
- `useSyncStatus.ts:50-53` poll 30s cùng nhịp poll sẵn có + skip khi
  `document.hidden` (không spam IPC); `syncNow` xong refresh cờ ngay
  (`:71-73`). `blocked = payment_blocked === true`,
  `reason = payment_block_reason`, `online` đọc từ `sync:status`
  (`:79-81`) — consume đúng IPC mà QA-1 từng grep 0 match.
- `PaymentBlockedBanner.tsx`: 5 states — loading (`role="status"`,
  không đỏ oan boot, `:20-26`) · error (warning + "Thử lại", `:29-41`) ·
  offline-chưa-blocked (warning "Mất kết nối… vẫn thu tiền bình thường",
  `:44-52`, đúng tinh thần MO-010 không báo đỏ oan) · blocked (danger
  `role="alert"`, copy contract "Đồng bộ thanh toán đang tạm giữ{reason} —
  vẫn thu tiền bình thường, báo kỹ thuật đối soát." + nút "Đồng bộ ngay"
  `aria-busy`/`aria-label` + kết quả inline `role="status"` + "Kiểm tra
  lại trạng thái", `:57-93`) · unblocked ẩn hẳn (`:55`, không banner xanh
  ồn). Copy trung thực "vẫn thu tiền bình thường" — không chặn quầy sai
  như gate. A11y: `role="alert/status"`, `aria-busy`, label nút đầy đủ.

## P3-mobile — Gate lite lộ ra UI + persist (DS-027 §3 mobile) — ✅ PASS

- Persist **có thật**: `_get/_setPayBlockedFlag`
  (`mobile/lib/repos/sync_repo.dart:115-136`, cờ `sync_kv.pay_blocked`,
  idempotent, không throw); `_pushAll:257-294` khóa khi 3 lỗi payment
  liên tiếp + lưu cờ, mở khi 1 payment qua + xóa cờ. Không còn reset im
  lặng sang vòng sau (đúng MO-026 giới hạn 6 đã tự khai).
- Lộ ra UI: `SyncResult.payBlocked` (`:1786-1805`) → `SyncStatus.payBlocked`
  (`providers.dart:113-124`) → `SyncStatusLine` dòng vàng
  (`sync_status.dart:58-65`, `AppColors.warningText` trong tokens, không
  màu ngoài hệ): "… Thanh toán tạm giữ đồng bộ — báo quầy."
- Ghi chú (không trừ điểm): dòng vàng dùng chung `syncLineText` (giờ +
  pending) rồi nối thêm cảnh báo — khi gate khóa lúc offline + at cũ thì
  text hơi dài ("Ngoại tuyến (lần cuối lúc HH:MM)… Còn N… Thanh toán tạm
  giữ…"). Vẫn đọc được, vẫn đúng tone; V1 chấp nhận.

## Bảng tổng hợp QA2

| Điểm | Verdict | File:dòng chính |
|------|---------|-----------------|
| P1 SyncStatusLine trung thực | ✅ PASS | `mobile/lib/repos/sync_repo.dart:202-215`; `mobile/lib/widgets/sync_status.dart:32-39`; `mobile/lib/state/providers.dart:132-141` |
| P2a giá zone pull 0đ | ✅ PASS | `mobile/lib/state/providers.dart:146-149`; `mobile/lib/screens/map_screen.dart:424` |
| P3-desktop banner payment_blocked | ✅ PASS | `src/renderer/components/PaymentBlockedBanner.tsx`; `src/renderer/lib/useSyncStatus.ts`; `SessionsPage.tsx:483`; `AttendancePage.tsx:384` |
| P3-mobile gate lộ UI + persist | ✅ PASS | `mobile/lib/repos/sync_repo.dart:115-136,257-294`; `mobile/lib/widgets/sync_status.dart:58-65` |

**Verification: `partially_verified`** (QA tĩnh claim↔code khớp 100%, FE-049
`tsc` + vite build xanh + MO-027 201 tests xanh theo summary; chưa chạy
runtime 2 máy + click-through Electron/máy thật).

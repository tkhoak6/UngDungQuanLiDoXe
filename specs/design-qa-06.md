# DS-029 — Design QA nghiệm thu luồng vé thật (nối MO-031 / BE-047, REAL-CONTRACT v2)

> Scope: QA tĩnh, KHÔNG code. Ngày: 2026-12-05.
> Đọc TRỰC TIẾP: `./specs/design-qa-05.md` (nền QA-3/QA2), `./specs/backend-summary.md`
> §BE-047 (filter OR + expand + đối soát chủ), `mobile/specs/implementation-summary.md`
> §MO-031 (profile → xe → vé, deferred, 5 giới hạn) + đối chiếu code:
> `mobile/lib/repos/server_profile_repo.dart`, `mobile/lib/repos/pass_push_repo.dart`
> (`pushOne` thứ tự cha→con), `mobile/lib/repos/sync_repo.dart` (`ensureServerProfile` +
> `_pushVehicle`/`_pushPass` deferred + `_pullVehicles`/`_pullPasses` filter mới),
> `mobile/lib/screens/customer_more.dart` (`passPushFeedback` + badge),
> `src/main/remote-passes.ts` (`mapRemotePass` + expand + fallback),
> `src/main/ipc-handlers.ts` (hint transfer-owner),
> `src/renderer/pages/PassesPage.tsx` (tab "Vé từ mobile").
> Phương pháp: `/impeccable critique` (truthfulness heuristic) + `/impeccable audit`
> (null-safety/edge-case) + `/impeccable clarify` (copy). Không runtime 2 máy ở vòng này
> (kế thừa kết quả LIVE đã verify trong MO-031/BE-047: A thấy 1 / B thấy 0 / guest rỗng /
> khách không tạo active được; desktop 190 tests, mobile 225 tests + analyze sạch).

## Verdict tổng: ✅ PASS

4/4 điểm PASS. Không phát hiện hiểu nhầm kiểu QA-3 cũ (success giả / giá 0đ / tiền lệ
im lặng). Còn 2 ghi chú nhỏ (không trừ điểm, xem điểm 1-ghi chú + điểm 4-ghi chú).

---

## 1. Thứ tự profile → vehicle → pass khi thiếu cha — ✅ PASS

**Kết luận:** deferred giữ pending + message trung thực, không success giả. Đúng bài học
QA-3 cũ (DS-027 §1).

- `mobile/lib/repos/pass_push_repo.dart:102-127` — thứ tự bắt buộc profile → xe → vé;
  thiếu cha bất kỳ bước nào → `return` deferred (`skippedNoLot` khi thiếu profile,
  `serverError` khi thiếu xe), KHÔNG POST thiếu cha, KHÔNG throw ra UI.
- `mobile/lib/screens/customer_more.dart:26-54` (`passPushFeedback`) — mọi nhánh
  deferred (`offline`/`skippedNoSession`/`skippedNoLot`/`serverError`) map cùng 1 copy
  trung thực: `"Đã lưu trên máy — quầy chưa thấy, sẽ tự gửi khi có mạng."` +
  `stillPending: true` (mirror đúng cờ `remote_push_pending`). Chỉ `pushed` mới báo
  `"Đã gửi tới quầy…"`. Không còn nhánh nào báo success khi chưa POST — đóng đúng
  kiểu fail QA-3 cũ (`sync_repo:152-156` success giả).
- Badge per-vé `mobile/lib/screens/customer_more.dart:450-464` (`_passTrailing`) —
  vé còn cờ pending hiện thêm `"Chờ mạng — quầy chưa thấy"` dưới badge trạng thái;
  vé `skippedVehicleType`/`fatal` (không bao giờ retry) thì `stillPending: false` nên
  KHÔNG gắn badge chờ — đúng (tránh treo "chờ mạng" vĩnh viễn cho vé sẽ không đẩy).
- Đường outbox `mobile/lib/repos/sync_repo.dart:484-487,536-550` (`_pushVehicle`/
  `_pushPass`) — thiếu `serverCustomerId` → `return _PushOutcome.deferred`, caller
  `:322-323` `continue` (retry batch sau). Row giữ `synced_at NULL` nên vẫn đếm trong
  pending (mirror QA2-P1c) — không mất tín hiệu như MO-024 từng thiếu.
- Ghi chú (không trừ điểm): `pass_push_repo.dart:104-113` gộp mọi nguyên nhân thiếu
  profile (thiếu lot thật / offline / list bị chặn) thành `skippedNoLot` với 1 message
  chung `"sẽ tự gửi khi có mạng"`. Trường hợp thiếu lot thật (chưa cấu hình bãi) thì
  "khi có mạng" hơi lệch — có mạng cũng không gửi cho tới khi cấu hình. Chấp nhận ở
  V1 (message vẫn đúng phần quan trọng "quầy chưa thấy", không báo đỏ oan); nếu muốn
  chặt hơn thì tách `skippedNoLot` (thiếu lot) thành copy riêng `"…quầy chưa thấy —
  báo quầy kiểm tra cấu hình bãi."`.

## 2. Map expand thiếu (customer/vehicle null) ở tab "Vé từ mobile" — ✅ PASS

**Kết luận:** null-safe cả 2 đầu (BE map + FE render), không crash, không hiện sai
tên/biển. Không tái diễn lỗi "0₫/giờ" kiểu DS-027 §2a.

- `src/main/remote-passes.ts:254-339` (`mapRemotePass`) — mọi field đọc qua
  `strOf`/`relIdOf`/`numOf` (thiếu/sai kiểu → `null`, không throw); `expandOf`
  (`:205-222`) chịu cả 2 dạng (`expand.customer` SDK lẫn object nhúng trực tiếp);
  tên/SĐT ưu tiên expand (`customerNameOf`/`customerPhoneOf`) rồi mới fallback parse
  note legacy; biển số top-level trước + fallback vehicle expand + UPPERCASE/strip-space;
  thiếu biển/loại xe/ngày/giá → `import_block_reason` Việt + `importable: false`
  (quầy vẫn thấy dòng, nút bị khóa) thay vì crash như record rác (`:254` null →
  caller skip).
- `src/renderer/pages/PassesPage.tsx:313-328` — mọi ô đều có fallback `?? '—'`:
  mã mobile, tên (`trim ? name : '—'`), SĐT (rỗng → `''`), biển số, gói
  (`package_months ?? pass_type ?? '—'`), hiệu lực, giá (`price !== null ? formatVND :
  '—'`). Không có chỗ nào render `null`/`undefined` hay `0₫` sai sự thật.
- Thiếu danh tính (BE cố ý không chặn import thiếu name/phone/code) được FE bù cue:
  badge warning `:317-321` + dialog xác nhận trước nhập (`handleImportClick :194-201`)
  + toast nhắc đối soát sau nhập (`:184-186`) — đúng quyết định FE-047 đã QA.
- Trạng thái import `:330-348` phân biệt 4 nhãn đúng: `Đã nhập` (muted) / `Trùng vé
  local` (warning + hint "duyệt vé sẵn có", `isLocalClash :156-165`) / `Chờ nhập`
  (warning) / `Chưa nhập được` (danger + `import_block_reason` Việt). Nút `:351-355`
  disable + `aria-disabled`/`title` đúng từng trạng thái.

## 3. Fallback legacy (suspended+marker) + luồng mới (pending) song song — ✅ PASS

**Kết luận:** không thể hiện trùng 2 lần cùng 1 vé. OR-filter là 1 query, mỗi record
server trả về đúng 1 lần.

- `src/main/remote-passes.ts:73-78` (`buildPendingRemoteFilter`) — 1 filter duy nhất
  `(status="pending" || (suspended+unpaid+marker)) && lot`. Một record chỉ có 1 status
  nên chỉ khớp tối đa 1 nhánh OR; PB `getList` không trả trùng record trong cùng 1
  page. Không có chuyện cùng `server_id` render 2 dòng.
- Trường hợp 1 xe có cả row legacy (demo cũ) + row pending mới: đó là 2 record server
  thật sự khác nhau (khác `server_id`, khác status) — hiện 2 dòng là đúng sự thật
  hiển thị, và quầy được bảo vệ bởi 2 lớp: `already_imported` (memory + clash plate
  local, `ipc-handlers.ts:1641-1650`) + nhãn `Trùng vé local` ở FE (`PassesPage.tsx:
  331-335`). Nhập row nào thì row kia chuyển nhãn, không nhập trùng vé local thứ hai
  (handler chặn `"Biển số này đã có vé … — duyệt vé đó thay vì nhập mới"`).
- Sau import: `markRemoteImported` (`remote-passes.ts:346-352`) + refetch cả 2 tab
  (`PassesPage.tsx:188-189`) — row vừa nhập chuyển `Đã nhập`, vé mới hiện ở tab
  "Chờ xác nhận". Không kẹt dòng "Chờ nhập" giả sau khi nhập xong.

## 4. `users.customer` không link được có lộ ra UI gây khó hiểu — ✅ PASS

**Kết luận:** cả 2 nền đều giấu chi tiết nội bộ này; không chỗ nào hiện link/id hay
báo lỗi khó hiểu cho user.

- Mobile `mobile/lib/repos/server_profile_repo.dart:14-24,54-56` + `MO-031 §41` —
  identity đi qua `customers.user = auth.id` + cache idmap; comment ghi rõ KHÔNG
  đọc/ghi `users.customer`. UI (`customer_more.dart`, profile, sync line) không nhắc
  gì tới link này; thất bại ensure (list bị chặn/trùng unique/offline) đều → `null`
  deferred với message chung `"quầy chưa thấy…"` — user không bao giờ thấy chữ
  `users.customer`/id quan hệ.
- Desktop `src/main/remote-passes.ts:37-39` — `server_customer_id`/`server_vehicle_id`
  chỉ là field đối soát nội bộ trong type; tab "Vé từ mobile" (`PassesPage.tsx:
  296-380`) KHÔNG render 2 id này, chỉ hiện tên/SĐT/biển/gói/hiệu lực/giá. Quầy
  không phải hiểu gì về link.
- Điểm cộng: trường hợp SĐT chủ xe local khác SĐT mobile, `ipc-handlers.ts:1658-1672`
  giữ xe local + gắn hint Việt `"…đối soát giấy tờ trước khi duyệt (cần thì dùng
  Chuyển chủ xe)."` — đúng là chỗ duy nhất "lộ" sự không khớp danh tính, nhưng lộ
  một cách có hướng dẫn hành động (BE-041 `vehicles:transfer-owner`), không phải
  trạng thái khó hiểu.
- Ghi chú (không trừ điểm): pull mobile (`sync_repo.dart:1195,1278`) dùng filter
  `customer.user = auth.id` — đúng link đã mở; nếu server sau này đổi rule list,
  pull fail im lặng (`catch → return null`, `:1198-1200,1281-1283`) và SyncStatus
  chỉ hiện pending chung (QA2-P1-ghi chú đã biết: `failed > 0` chưa hiện số nhóm
  lỗi). V1 chấp nhận.

---

## Bảng tổng hợp

| # | Điểm soi | Verdict | File:dòng chính |
|---|----------|---------|-----------------|
| 1 | Thứ tự profile→xe→vé thiếu cha (deferred) | ✅ PASS | `mobile/lib/repos/pass_push_repo.dart:102-127`; `mobile/lib/screens/customer_more.dart:26-54,450-464`; `mobile/lib/repos/sync_repo.dart:484-487,536-550,322-323` |
| 2 | Map expand thiếu ở tab "Vé từ mobile" | ✅ PASS | `src/main/remote-passes.ts:205-222,254-339`; `src/renderer/pages/PassesPage.tsx:313-328,142-201,330-376` |
| 3 | Fallback legacy + luồng pending song song (trùng dòng) | ✅ PASS | `src/main/remote-passes.ts:73-78`; `src/main/ipc-handlers.ts:1641-1650,1689-1690`; `src/renderer/pages/PassesPage.tsx:188-189,330-348` |
| 4 | `users.customer` không link lộ UI | ✅ PASS | `mobile/lib/repos/server_profile_repo.dart:14-24,54-56`; `src/main/ipc-handlers.ts:1658-1672`; `src/renderer/pages/PassesPage.tsx:296-380` (không render id link) |

## Khuyến nghị cho @leader

1. Không có must-fix UI ở vòng này — 4 điểm đều PASS, có thể nghiệm thu luồng vé thật.
2. Should-fix nhẹ (không chặn): tách copy `skippedNoLot`-thiếu-lot thật khỏi copy
   offline chung ở `passPushFeedback` (điểm 1-ghi chú).
3. Giữ nguyên giới hạn đã khai MO-031 (zone NULL, tên/SĐT trong note, 1 chiều, chưa
   cover POST thật trên VM cho migration idmap) — không phải bug, đã trung thực
   trong code + summary.

**Verification: `partially_verified`** (QA tĩnh đối chiếu code thật 100% file:dòng
trên + kế thừa LIVE MO-031/BE-047 và 190 desktop / 225 mobile tests xanh theo summary;
chưa chạy click-through Electron + app máy thật ở vòng này).

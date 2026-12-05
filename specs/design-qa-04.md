# DS-026 — Design QA nghiệm thu chuyển chủ xe (BE-041 / FE-048 / MO-025)

Phase 3 — QA tĩnh trên code, không chạy app, không sửa code, không đụng DB.
Nguồn đọc trực tiếp: `specs/backend-summary.md` §BE-041, `specs/implementation-summary.md`
§FE-048, `mobile/specs/implementation-summary.md` §MO-025,
`src/renderer/pages/SessionsPage.tsx` (dialog chuyển chủ),
`src/main/vehicle-transfer.ts` (validate), `src/main/ipc-handlers.ts` (guard),
`mobile/lib/repos/customer_repo.dart` (PLATE_OWNED), `mobile/lib/repos/parking_repo.dart`
(staff check-in), `mobile/lib/screens/customer_more.dart` (message mới),
`src/renderer/App.tsx` (PAGE_PERM gating).

## QA-1 — Dialog đủ 4 field + validate client khớp BE (SĐT 10 số, reason ≥5) → PASS ✅

- Đủ 4 field đúng contract (`SessionsPage.tsx:812-828`): Biển số \* (mono,
  auto-uppercase) · SĐT chủ mới \* (10 số đầu 0) · Tên chủ mới tùy chọn
  (trống = giữ tên cũ) · Lý do \* (≥5 ký tự, hint đối soát). Không thiếu,
  không thừa field.
- Validate client khớp BE từng luật:
  - SĐT: FE `:81` `/^0\d{9}$/` ≡ BE `VN_PHONE_RE` (`vehicle-transfer.ts:25,37-42`) —
    cùng regex, cùng message Việt.
  - Reason: FE `:85` `trim().length < 5` ≡ BE `:43-49` `reason.length < 5` —
    cùng ngưỡng, cùng copy đối soát ca.
  - Plate: FE `:76` normalize UPPERCASE + strip space + `<4` từ chối ≡ BE
    `normalizeTransferPlate` (`:19-23`) cùng chuẩn hóa; FE chặn `<4` chặt hơn
    BE (`<2`) nhưng là chiều an toàn (server không bao giờ nhận input mà
    client đã chặn).
  - Tên: FE bỏ rỗng → không gửi ≡ BE `null = giữ tên cũ` (`:51-60`).
- Lỗi BE/guard hiện inline `Alert` danger trong dialog, không đóng dialog
  (`:105-108`) — staff sửa ngay tại chỗ, đúng pattern các dialog quầy khác.
- Note nhỏ (không trừ điểm): FE không pre-check `new_name >100` (BE `:55-56`
  từ chối) và chặn `reason >200` trong khi BE không cap max — cả hai đều
  vô hại (reason KHÔNG persist theo BE-041; lỗi server rơi vào inline Alert
  sẵn có). Ghi nhận để FE bổ sung nếu muốn, không bắt buộc.

## QA-2 — Nút ở tab Check-out: dễ thấy với đúng người (staff) → PASS ✅ (kèm 2 should-fix)

- Vị trí đúng: tab Check-out (`SessionsPage.tsx:626-631`) — điểm staff xử lý
  xe hàng ngày, có lookup biển số + prefill (`openTransfer` `:64-72`: lấy biển
  xe đang chọn, fallback text đang tra, `—`/rỗng → để trống cho staff gõ tay).
  Không đặt ở PassesPage là đúng (row vé chỉ giữ snapshot `customer_name/phone`
  lúc bán — đổi ở đó gây nhầm "đổi chủ vé" vs "đổi chủ xe", FE-048 đã ghi rõ).
- Đúng người: page `sessions` gate `checkin` (`App.tsx:25`), staff mất `checkin`
  bounce về Dashboard (`:153`) — khách/guest không bao giờ thấy nút.
  Backend enforce `staff + pass_sale` (`ipc-handlers.ts:1064-1068`), fail trả
  message Việt hiện inline.
- **Should-fix 1 (mock guard lệch backend):** `mockApi.transferVehicleOwner`
  guard `checkin` (`mockApi.ts:2118`) trong khi backend thật guard `pass_sale`.
  Staff có `checkin=1/pass_sale=0` sẽ pass trên bản web-dev nhưng fail ở
  Electron thật. Align mock sang `pass_sale` để QA browser-dev trung thực.
- **Should-fix 2 (nút không gate theo flag):** nút luôn render với mọi staff
  vào được tab Check-out; staff thiếu `pass_sale` bấm mới biết bị từ chối
  (dù lỗi hiện inline đàng hoàng). Nên ẩn/disable + `title` "cần quyền bán vé"
  theo pattern `canUseReservation` (`SessionsPage.tsx:23,116`) để đúng người
  hơn nữa. Không phải must-fix vì backend vẫn chặn chắc.

## QA-3 — Message mobile mới chỉ đúng đường ra quầy → PASS ✅ (kèm 1 should-fix)

- Copy đúng contract MO-025 từng chữ (`customer_repo.dart:173-174`):
  "Biển số này đang thuộc SĐT khác. Mang xe và giấy tờ ra quầy để chuyển chủ
  xe rồi đăng ký lại." — nêu đúng tên luồng quầy "chuyển chủ xe" (BE-041 +
  FE-048 song song), không còn "liên hệ quầy" chung chung. Code `PLATE_OWNED`
  giữ nguyên nên caller bắt theo code không vỡ.
- Không nới luật chặn: vẫn `throw` (không đăng ký được), `RepoException`
  bắt ở `_submit` → `_err` inline (`customer_more.dart:162-163`), không banner
  đỏ chặn luồng.
- Ngữ cảnh staff giữ nguyên đúng (`parking_repo.dart:189-190` "kiểm tra lại SĐT
  chủ xe") — staff đã đứng ở quầy, bảo "ra quầy" sẽ vô nghĩa. Ngoài scope form
  khách, không đụng là đúng.
- `softWrap: true` tường minh (`customer_more.dart:379-384`) — message dài
  wrap đủ dòng màn hẹp, không cắt chữ.
- **Should-fix (a11y):** `_err` là `Text` màu danger đơn thuần, không icon/không
  prefix "Lỗi:" — cue màu-only với người mù màu. Thêm `Icon` cảnh báo hoặc
  prefix text theo pattern badge các màn khác. Không phải must-fix vì text đầy
  đủ nghĩa khi đọc bằng screen reader.

## QA-4 — Vé/session cũ của biển sau chuyển chủ có gây hiểu nhầm → PASS ✅

- BE không đụng pass/session (chỉ `UPDATE vehicles.owner_*`,
  `vehicle-transfer.ts:68-80`) — không có data lạ sinh ra để UI hiển thị sai.
- UI không lộ gì lạ:
  - Dialog copy trung thực (`SessionsPage.tsx:814-815`): "Đổi SĐT/tên chủ sở
    hữu của xe (áp dụng cho lần gửi sau). Không đổi luật check-in/duyệt vé."
    → staff hiểu vé cũ giữ nguyên, không hứa hẹn sai.
  - Sessions hiển thị theo biển số (`plateOf`) — biển không đổi nên list xe
    đang đỗ/history không xáo trộn; check-in mới dùng SĐT mới là đúng.
  - Vé cũ giữ snapshot tên/SĐT lúc bán (lịch sử bán hàng) — đúng bản chất
    chứng từ, không phải bug. Toast success `:111` chỉ nêu plate + SĐT mới,
    không khoe tên/PII thừa.
- Gợi ý copy (optional, không bắt buộc): dòng dialog có thể nói rõ hơn
  "Vé đã bán giữ tên/SĐT lúc bán" thay cho "áp dụng cho lần gửi sau" để ca sau
  khỏi thắc mắc khi thấy vé cũ còn tên cũ. Để @leader quyết có đáng 1 dòng sửa.

## A11y (nhanh)

- PASS: dialog qua `Dialog` có sẵn (focus-trap/Esc), `Field` label đầy đủ,
  nút `aria-label` "Chuyển chủ xe (sang tên chủ xe)", busy có `aria-busy` +
  nhãn "Đang chuyển…", lỗi trong `Alert` danger, mobile error là `Text` đầy đủ
  (screen reader đọc được).

## Verdict tổng: PASS ✅

4/4 PASS (QA-1, QA-2, QA-3, QA-4). 0 must-fix, 3 should-fix không chặn nghiệm thu:

1. Mock guard `checkin` → align sang `pass_sale` (trung thực browser-dev).
2. Gate nút theo `pass_sale` (ẩn/disable + title) như pattern `canUseReservation`.
3. Mobile `_err` thêm icon/prefix chống màu-only.

Đề nghị @leader đóng DS-026, cho qua Phase 3. Nếu làm 3 should-fix → QA lại đúng
3 điểm đó là đủ, không cần review lại toàn bộ.

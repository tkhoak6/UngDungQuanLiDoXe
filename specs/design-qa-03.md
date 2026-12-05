# DS-024 — Design QA: cầu vé mobile → quầy (BE-040 / MO-023 / FE-046)

Phase 3 — QA tĩnh trên code, không chạy app. Nguồn đọc trực tiếp:
`api-contract.md` §19 (+ §19.3), `specs/backend-summary.md` §BE-040,
`mobile/specs/implementation-summary.md` §MO-023, `src/main/remote-passes.ts`,
`src/main/ipc-handlers.ts` (pending-remote/import-remote),
`src/renderer/pages/PassesPage.tsx` (seg/tab mobile), `mobile/lib/repos/pass_push_repo.dart`,
`mobile/lib/screens/customer_more.dart` (`_submit`).

## QA-1 — Field server thiếu (pass_code/name/phone) có hiện rõ "dữ liệu từ mobile, cần đối soát" không → FAIL ❌

- `src/renderer/pages/PassesPage.tsx:271-275` — `mobile_code`/`customer_name`/`customer_phone`
  null render lặng lẽ thành `'—'`, không có nhãn cảnh báo nào ở cấp dòng.
- `mapRemotePass` (`src/main/remote-passes.ts:211-224`) cố ý KHÔNG chặn import khi thiếu
  name/phone/code (block chỉ xét plate/type/ngày/giá) — đúng luật BE — nhưng FE không
  bù lại bằng cue "cần đối soát".
- `src/main/ipc-handlers.ts:1499-1500` — import persist `custName = 'Khách mobile'`,
  `custPhone = ''` khi note thiếu key: danh tính không xác minh được chìm luôn vào DB
  local mà quầy không hề được báo.
- Điểm cộng duy nhất: `Alert` "hiện vé mọi bãi (chưa cấu hình mã bãi)" + footnote giá
  giữ nguyên — nhưng đó là cảnh báo lot, không phải cảnh báo danh tính.
- **Yêu cầu sửa (must-fix):** dòng nào có `customer_name/phone/mobile_code` null →
  badge/warning inline "Thiếu tên/SĐT từ mobile — đối soát tại quầy khi duyệt";
  dialog "Nhập về quầy" confirm lại khi thiếu danh tính.

## QA-2 — Nút "Nhập về quầy" với vé đã nhập/trùng có bị bấm 2 lần không → PASS ✅ (kèm should-fix)

- Chống double-submit đủ 2 lớp: FE khóa toàn cục `importingId`
  (`PassesPage.tsx:143,299` — đang nhập 1 vé thì disable mọi nút + `aria-busy` +
  nhãn "Đang nhập…"); BE idempotent (`ipc-handlers.ts:1445-1449` memory hit trả vé
  cũ, `1492-1494` clash plate local chặn đẻ vé thứ hai). Không thể tạo 2 vé local
  từ 1 `server_id`.
- **Should-fix 1:** `PassesPage.tsx:299` `disabled` không xét `already_imported` —
  vé "Đã nhập" vẫn bấm được, chỉ nhờ BE trả message mềm. Nên disable + đổi nhãn
  "Đã nhập — xem tab Chờ xác nhận".
- **Should-fix 2:** `ipc-handlers.ts:1426-1430` gộp clash-plate-local vào
  `already_imported`, FE render chung badge "Đã nhập" (`PassesPage.tsx:283-284`) —
  copy sai: vé chưa từng nhập nhưng trùng xe local cần badge riêng
  "Trùng vé local — duyệt vé sẵn có".

## QA-3 — Mobile báo gì khi push fail (hợp đồng: KHÔNG báo đỏ) → ĐÚNG CONTRACT NHƯNG FAIL UX ❌

- Đúng contract: `pass_push_repo.dart:12-13,43` không bao giờ throw ra UI, mọi lỗi chỉ
  `dev.log`; không có banner đỏ nào — PASS phần "không báo đỏ".
- Nhưng im lặng hẳn gây hiểu nhầm: `customer_more.dart:98-105` hiện Snackbar success
  "Đã gửi đăng ký — mang tiền ra quầy để kích hoạt." **vô điều kiện**, kể cả khi push
  offline/giữ pending. Không có indicator nào (badge dòng vé, note vàng kiểu RV5-04
  của tài khoản) cho biết "mới lưu trên máy — quầy CHƯA thấy".
  DB đã có sẵn cờ `remote_push_pending` nhưng UI vé không đọc nó.
- **Yêu cầu sửa (must-fix):** giữ KHÔNG báo đỏ, nhưng thêm trạng thái trung thực
  (note neutral + badge "Chờ mạng — quầy chưa thấy" khi còn cờ pending; success chỉ
  khi `pushed`).

## QA-4 — Luồng duyệt sau import có dùng đúng giá mobile không → PASS ✅ (kèm must-fix ngoài giá)

- Giá đi đúng 1 mạch: BE giữ `m.price` lúc INSERT (`ipc-handlers.ts:1497,1509-1517`,
  comment "không tính lại giá quầy"); dialog duyệt hiện đúng giá vé
  (`PassesPage.tsx:753` "Thu tại quầy: {price}") + toast thu đúng số (`:461`);
  `passes:confirm` approve thu theo `pass.price` (luồng cũ). Bảng mobile hiện cột
  "Giá mobile" (`:281`). PASS.
- **Must-fix ngoài giá (phát hiện thêm):** `customer_more.dart:73,89` hardcode
  `vehicleType: 'car'` cả lúc tạo vé local lẫn payload push — vé xe máy bị đẩy lên
  server và nhập về quầy sai loại xe. Phải lấy loại xe từ form/xe đã chọn.

## A11y (nhanh)

- PASS: seg có `aria-pressed`, nút nhập có `aria-busy` + `aria-label` từng vé,
  `th scope="col"` + header action `sr-only`. Không phát hiện pattern inaccessible mới.

## Verdict tổng: FAIL ❌ (3 must-fix + 2 should-fix)

Must-fix: QA-1 (cue đối soát danh tính thiếu), QA-3 (trạng thái pending trung thực,
không đỏ), QA-4 phụ (vehicleType hardcode 'car'). Should-fix: QA-2 (disable nút đã
nhập + tách badge trùng local). Sau khi FE/mobile sửa → QA lại đúng 4 điểm này là đủ,
không cần review lại toàn bộ.

---

## QA2 — Phúc tra FE-047 + MO-024 (05/12/2026, QA tĩnh — không chạy app)

Nguồn đọc trực tiếp: `src/renderer/pages/PassesPage.tsx` (§import remote),
`src/renderer/lib/mockApi.ts` (seed `pb-demo-0004`), `mobile/lib/screens/customer_more.dart`
(`passPushFeedback`/`_submit`/SegmentedButton/`_passTrailing`), `mobile/lib/repos/pass_push_repo.dart`
(`skippedVehicleType`), đối chiếu `./specs/implementation-summary.md` §FE-047 +
`mobile/specs/implementation-summary.md` §MO-024.

### QA-1 — Cue đối soát danh tính thiếu → PASS ✅

- `PassesPage.tsx:149-151` `isMissingIdentity` check cả 3 field nullable; dòng thiếu
  hiện `<Badge tone="warning">` inline trong ô Khách (`:317-321`, text không màu-only),
  tên null vẫn render `—` nhưng không còn lặng lẽ.
- Nút dòng thiếu → `handleImportClick` (`:194-201`) mở `Dialog` xác nhận
  "Nhập vé thiếu thông tin?" (`:813-835`: Alert warning lưu tạm "Khách mobile" +
  chi tiết biển số/gói/hiệu lực/giá mobile, 2 nút [Để sau]/[Nhập + đối soát sau]);
  đủ danh tính nhập thẳng như cũ. Sau import thiếu → toast success + toast warning
  (`:183-186`) đúng copy hợp đồng.
- Seed `mockApi.ts:623-643` `pb-demo-0004` (3 field null, `importable: true`) đủ
  để QA luồng cảnh báo ngay trên web.

### QA-2 — Chống bấm lại vé đã nhập/trùng → PASS ✅

- Nút disable `!importable || already_imported || importingId !== null` (`:353` +
  `aria-disabled` `:355`), nhãn "Đã nhập" (`:374`), `title`/`aria-label` phân biệt
  (`:356-372`); `handleImportRemote` + `handleImportClick` (`:168,195`) early-return
  khi đã nhập — không còn bấm được rồi mới nhận message mềm.
- `isLocalClash` (`:156-165`) đối chiếu plate cache + kỳ giao nhau + status
  pending/active → badge riêng "Trùng vé local" + hint "duyệt vé sẵn có" (`:331-335`),
  title nút riêng (`:358-359`). Vé đã nhập thật (vd `51G-24680`) vẫn badge "Đã nhập".
- Chống double-submit 2 lớp FE-046 giữ nguyên (`importingId` + `aria-busy`).

### QA-3 — Mobile báo trung thực khi push fail (không báo đỏ) → PASS ✅

- `passPushFeedback` (`customer_more.dart:25-54`) map đủ 7 `PassPushResult`: `pushed`
  → success duy nhất; `offline/skippedNoSession/skippedNoLot/serverError` → neutral
  "Đã lưu trên máy — quầy chưa thấy, sẽ tự gửi khi có mạng."; `fatal`/`skippedVehicleType`
  → neutral riêng; không copy đỏ/lỗi nào.
- `_submit` (`:133-158`) **await `pushOne`** (best-effort, không throw) + timeout TOTAL
  25s rồi mới `showSnackBar` — hết success vô điều kiện MO-023.
- Dòng vé còn cờ hiện thêm badge `AppBadge.warning('Chờ mạng — quầy chưa thấy')`
  (`_passTrailing` `:424-438`, dưới badge trạng thái, giữ pulse deep-link).
  `pushOne` mọi lỗi chỉ `dev.log`, không throw ra UI — giữ đúng contract "không báo đỏ".

### QA-4 (phụ) — Loại xe đúng, không hardcode 'car' → PASS ✅

- SegmentedButton [Ô tô | Xe máy] (`customer_more.dart:345-353`, default `'car'`
  giữ hành vi cũ) + resolve loại xe thật (`:114-117` `findVehicleType` — xe cũ
  THẮNG selector cho cả check ZONE_MISMATCH lẫn payload push).
- `pass_push_repo.dart:66-71` chặn `!isPushableVehicleType` TRƯỚC POST → return
  `skippedVehicleType` + `_safeClear` (xóa pending, giữ vé local) — không bao giờ
  gửi sai loại lên server. Snackbar nhánh này neutral (`passPushFeedback:40-47`).
- Giá mobile đi đúng 1 mạch (FE-046 giữ nguyên, ngoài scope QA2 này).

### A11y (nhanh, QA2)

- PASS: dialog confirm dùng `Dialog` có sẵn (focus-trap/Esc); badge text không
  màu-only; nút đã nhập có `aria-disabled` + `aria-label` 2 trạng thái; đang nhập
  giữ `aria-busy`; mobile badge warning text + snackbar text đầy đủ.

## Verdict tổng QA2: PASS ✅

4/4 PASS (QA-1, QA-2, QA-3, QA-4 phụ). Không phát hiện must-fix/should-fix mới.
Đề nghị @leader đóng DS-024, cho qua Phase 3.

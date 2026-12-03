# Spec nâng cấp thanh toán — VietQR + Hóa đơn K80 + Đối soát cuối ca (DS-022)

> Tokens: Primary `#1677FF`, Success `#16A34A`, Warning `#D97706`, Danger `#DC2626`, Surface `#FFFFFF`, Text `#111827`. Font Plus Jakarta Sans (UI), JetBrains Mono (tiền/mã/timestamp/QR payload). Scale 12/14/16/20/24/32. Spacing 4/8/12/16/24/32. Quy ước shell/dialog/toast/keyboard/`/`-focus/Esc: xem `./specs/parking-app.md` §Global shell + §Cross-screen rules. Pattern chấm công/két: `./specs/staff-area.md` S3. Pattern cấu hình bãi: `./specs/management-area.md` M2. Code hiện tại: `SessionsPage.tsx` (dialog thu phí + receipt + `.print-area`), `AttendancePage.tsx` + `AttendanceShifts.tsx` (vào/ra ca + prefill két), `TicketQrDialog.tsx` (pattern hiện QR), `index.css` (print CSS hiện tại). Specs only — no code.

**Phạm vi 3 món (all offline-first, quầy 1 máy):** P1 VietQR hiện QR đúng số tiền (không tự verify) → P2 Hóa đơn K80 80mm + nút "In lại" → P3 Đối soát chốt ca khóa ca. Thứ tự triển khai + DB/API mới: xem §4.

---

## P1 — VietQR thu phí (chuẩn EMVCo, xác nhận tay)

### P1.1 Quyết định chốt (không thương lượng)

| Quyết định | Lý do |
|---|---|
| QR = VietQR EMVCo tĩnh: `BIN ngân hàng + số TK + số tiền + nội dung = mã vé` (VD `T-2026-000123`) | Máy quầy offline-first, không gọi API ngân hàng; QR chứa sẵn số tiền để khách không nhập sai |
| Config BIN/STK/chủ TK nằm ở Quản lý → Cấu hình (M2 card "Thông tin bãi" mở rộng), KHÔNG hard-code trong frontend | Đổi TK không deploy lại; mỗi bãi 1 TK |
| Thu ngân bấm **"Đã nhận tiền"** mới hoàn tất check-out (không auto-verify qua webhook/callback) | Offline-first: không mạng vẫn thu được; tránh thu nhầm khi khách chụp màn hình nhưng chưa chuyển |
| Phương thức `transfer` giữ nguyên trong DB; VietQR chỉ là *cách hiện QR* của `transfer` | Không thêm `payment_method` mới, không vỡ báo cáo M1/S2 |

### P1.2 Flow màn Check-out (sửa `SessionsPage.tsx` tab Check-out)

**Bước 1 — chốt số tiền (giữ nguyên):** tra biển/mã vé → chọn xe → `serverFee` (source of truth `sessions:preview-fee`) → nhập Giảm giá + Lý do (bắt buộc khi >0, giữ FE-030 C4) → chọn Phương thức.

**Bước 2 — rẽ nhánh theo phương thức:**

- `cash` / `card` / `e_wallet`: nút "Thu phí & Check-out" như hiện tại → gọi `checkOut` ngay → receipt P2.
- `transfer` (= chuyển khoản): nút đổi label thành **"Hiện QR thu tiền"** (primary, block). Bấm → KHÔNG gọi `checkOut` ngay → mở **Dialog "QR chuyển khoản" 480px** (xem P1.3).

**Bước 3 — dialog QR:** hiện QR + số tiền + nội dung → thu ngân nhìn điện thoại khách / báo có → bấm **"Đã nhận tiền — hoàn tất"** → mới gọi `checkOut({…, payment_method:'transfer'})` → đóng dialog QR → mở receipt P2 (đã có QR xác thực in kèm). Nút phụ **"Chưa nhận — quay lại"** (neutral) đóng dialog, giữ nguyên xe đã chọn (không mất discount/reason đã nhập).

```
[Check-out] chọn transfer → [Dialog QR VietQR] "Đã nhận tiền" → checkOut IPC → [Receipt K80 + In]
                                    ↳ "Quay lại" → về form (giữ state)
```

### P1.3 Layout dialog "QR chuyển khoản" (mới, 480px)

- Header: `QR chuyển khoản — {Tổng tiền}` (20/bold, tổng tiền mono 24 Success).
- Body:
  - Khung QR 220×220 căn giữa (canvas/img render từ payload EMVCo; fallback khi chưa config TK xem P1.6). Dưới QR: dòng mono 14 `Nội dung: T-2026-000123` + nút copy (pattern `TicketQrDialog.tsx`: nút "Sao chép nội dung" + toast "Đã sao chép").
  - Tóm tắt 3 dòng (14): Người nhận `NGUYEN VAN A — 1903…8888 (Vietcombank)` (mask giữa? KHÔNG mask — thu ngân cần đối chiếu đủ; mono STK) | Số tiền `mono 20 bold 125.000₫` | Nội dung `mono T-2026-000123`.
  - Warning line 12 (Warning tint, không chặn): "Chưa tự kiểm tra tiền về — chỉ bấm “Đã nhận tiền” khi đã thấy tiền về tài khoản."
- Footer: [Chưa nhận — quay lại (neutral)] [Đã nhận tiền — hoàn tất (primary)].
- Khi `checkOut` đang gọi: primary `aria-busy` "Đang hoàn tất…" + disable cả 2 nút.

**Nếu lib QR chưa có:** dùng cùng cách `TicketQrDialog` (hiện `qr_text` mono + copy) là PASS V1; render ảnh QR là P1-đủ (frontend chọn lib nhẹ `qrcode` / canvas nội bộ, không CDN vì offline).

### P1.4 Copy Việt (chốt — frontend dùng nguyên văn)

| Vị trí | Copy |
|---|---|
| Nút mở dialog (khi `payMethod==='transfer'`) | "Hiện QR thu tiền" |
| Title dialog | "QR chuyển khoản — {Tổng tiền}" |
| Gợi ý dưới QR | "Khách quét mã bằng app ngân hàng — số tiền và nội dung đã điền sẵn." |
| Cảnh báo xác nhận tay | "Chưa tự kiểm tra tiền về — chỉ bấm “Đã nhận tiền” khi đã thấy tiền về tài khoản." |
| Nút hoàn tất | "Đã nhận tiền — hoàn tất" |
| Nút quay lại | "Chưa nhận — quay lại" |
| Toast thành công | "Đã thu {Tiền} chuyển khoản — vé {Mã}" |
| Chưa config TK (xem P1.6) | "Chưa cấu hình tài khoản nhận — liên hệ quản lý." |

### P1.5 Validation

- Tổng tiền ≤ 0 (vé tháng miễn phí / ≤ grace): KHÔNG hiện QR — dialog chặn ngay với note "Vé được miễn phí — không cần chuyển khoản." + nút duy nhất "Hoàn tất miễn phí" (gọi checkOut `amount 0`, giữ `payment_method='transfer'`? KHÔNG — ép `payment_method='cash'`? Quyết định: **giữ nguyên method user chọn nhưng amount 0, backend cho phép** — để báo cáo M1 không lệch; ghi rõ cho BE).
- `discount > 0` mà thiếu `discount_reason` → block mở dialog (giữ rule handleCheckOut hiện tại): Danger "Vui lòng nhập lý do giảm giá khi có giảm giá."
- Số tiền vượt 99.999.999₫ → Warning "Số tiền lớn — kiểm tra lại trước khi hiện QR." (không chặn).
- Nội dung QR = `ticket_code` uppercase, strip dấu cách; max 25 ký tự VietQR `Addtional data` — mã vé hiện tại `T-YYYY-NNNNNN` (~12 ký tự) luôn vừa.

### P1.6 States & Edge case

- **Chưa config TK** (BIN/STK trống): bấm "Hiện QR thu tiền" → Danger inline trong form (không mở dialog): "Chưa cấu hình tài khoản nhận — liên hệ quản lý." + link "Mở Cấu hình" (admin) / text (staff). Staff không deep-link sang Quản lý (bị guard chặn — chỉ text).
- **Mất mạng giữa chừng (offline-first):** QR render local từ config cache (`localStorage parking.settings.v1` — đã có M2), không cần mạng. Nếu `checkOut` IPC fail sau khi khách đã chuyển → Danger "Đã nhận tiền khách nhưng chưa ghi được vé — KHÔNG thu lại. Bấm Thử lại." + nút "Thử lại hoàn tất" (retry cùng payload, idempotent bằng `ticket_code` — BE chặn check-out 2 lần `ALREADY_CHECKED_OUT`). Tuyệt đối không nút "Hủy giao dịch" ở bước này.
- **Mất điện / sập app khi dialog QR đang mở:** chưa gọi `checkOut` → xe vẫn `parked`, mở app lại tra lại thu bình thường. Nếu sập sau khi gọi `checkOut` thành công nhưng chưa in → dùng "In lại" ở Lịch sử (P2.4).
- **Khách chuyển sai số tiền:** thu ngân bấm "Chưa nhận — quay lại", sửa Giảm giá nếu cần, hiện QR mới. Không có luồng "thu bù phần chênh" V1 — thu lại từ đầu 1 lần duy nhất (ghi rõ, tránh bịa thanh toán 2 lần).
- A11y: dialog `role="dialog"` + focus trap + Esc = "quay lại"; số tiền mono + `vi-VN ₫` + `aria-live="polite"` khi render QR; QR img `alt="Mã QR chuyển {Tiền} nội dung {Mã vé}"`; nút copy announce "Đã sao chép"; zoom 200% QR vẫn 220px không vỡ layout.

---

## P2 — Hóa đơn K80 (khổ in 80mm)

### P2.1 Quyết định chốt

| Quyết định | Lý do |
|---|---|
| Khổ **80mm** (`width: 72–80mm`, font 11–12px, font-family monospace-friendly) | Máy in nhiệt quầy phổ biến K80; K58 quá hẹp vỡ layout明细 |
| 1 nguồn sự thật: receipt sau `checkOut` + nút "In lại" ở Lịch sử (P2.4) | Mất điện sau thu vẫn in được |
| QR xác thực trên hóa đơn = `ticket_code` (text QR, không phải QR ngân hàng) | Quầy quét đối soát nhanh; không lộ STK lên giấy |
| Tiền khách đưa + tiền thối CHỈ với `cash`; `transfer/card/e_wallet` ẩn 2 dòng này | Tránh in "tiền thối 0₫" gây hiểu lầm |

### P2.2 Layout hóa đơn (sửa `.print-area` trong receipt dialog + reuse cho "In lại")

```
         [Logo 96px] (nếu có, M2 card Thông tin bãi)
     BÃI GIỮ XE {lot_name} (14 bold, center)
  {address} — {phone} (11 center)
 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
 PHIẾU THU GIỮ XE (13 bold center)
 Mã vé:  T-2026-000123 (mono 12)
 Biển số: 51H-12345 (mono 12 bold)
 Vào: 24/10/2026 08:15 (mono 11)
 Ra:  24/10/2026 11:40 (mono 11)
 Thời gian đỗ: 3 giờ 25 phút (11)
 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
 3 giờ × 20.000₫        60.000₫   ←明细 theo serverFee:
 Qua đêm/áp giá ngày → "Qua đêm × N ngày"
 Vé tháng miễn → "Vé tháng (P-…)  0₫"
 Giảm giá (−lý do):    −5.000₫
   Lý do: Khách quen (11 italic)
 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
 TỔNG THU:            55.000₫ (16 bold mono)
 Phương thức: Chuyển khoản (12)
 Tiền khách đưa:     100.000₫ (chỉ cash)
 Tiền thối:           45.000₫ (chỉ cash)
 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
 [QR ticket_code 120px center]
 Mã xác thực: T-2026-000123 (mono 11)
 Thu ngân: Nguyen Van A (12)
 {paid_at dd/mm/yyyy HH:mm} (mono 11)
 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
 Cảm ơn quý khách! (12 center)
 Giữ phiếu để đối chiếu khi cần. (11 center, Text-60)
```

- Header bãi (logo/tên/địa chỉ/SĐT) lấy từ `ParkingSettings` (M2 card 4 — frontend đã cache `lot_name`; mở rộng thêm `logo_data_url/address/phone` đã có trong contract `app-config:get`).
-明细 phí render từ `serverFee` đã có (giờ×đơn giá / áp giá ngày×số ngày / vé tháng 0₫) + `discount_amount + discount_reason`. Không bịa dòng phí mới.
- `card/e_wallet/transfer`: ẩn "Tiền khách đưa / Tiền thối".

### P2.3 Tiền khách đưa / tiền thối (chỉ `cash` — mới)

- Khi `payMethod==='cash'` và tổng > 0: dialog thu phí thêm 1 field **"Tiền khách đưa (VND)"** (numeric, optional, default trống = đúng số tiền). Live tính **"Tiền thối: X₫"** (mono Success khi ≥0).
- Validation: `tendered < tổng` → Danger inline "Tiền khách đưa thiếu {Y}₫." + disable nút "Thu phí & Check-out". `tendered` rỗng = coi như đúng số tiền (không chặn quầy đông). Không cho số âm / chữ.
- Sau `checkOut`: receipt lưu `{ tendered, change }` trong state dialog để in (V1 không lưu DB — xem §4 BE bổ sung `payments.tendered/change` P2). "In lại" sau này không có 2 dòng này nếu check-out cũ không nhập (ghi rõ — in lại hiện "—").

### P2.4 Nút "In lại" ở Lịch sử

- Vị trí: màn Lịch sử/Tra cứu (nơi list `payments`/sessions đã check-out) — mỗi row đã thanh toán thêm icon-button "In lại" (Lucide `Printer`, `aria-label="In lại hóa đơn {Mã vé}"`). Nếu màn Lịch sử chưa có: gắn vào màn Báo cáo chi tiết M1 (`reports:transactions` row-click drawer 360px — drawer thêm nút "In hóa đơn K80" primary).
- Hành vi: bấm → fetch lại `session + payment` (đủ field P2.2; vé tháng pass_code nếu có) → render hidden `.print-area` K80 → `window.print()` ngay (không dialog xác nhận). Receipt cũ không có `tendered` → in "Tiền khách đưa: —".
- Giới hạn: chỉ hóa đơn ca chưa khóa? KHÔNG — in lại được mọi lúc (giấy không ảnh hưởng đối soát). Ghi log `activity`? KHÔNG V1 (tránh phình log).

### P2.5 CSS in K80 (sửa `index.css` `@media print` hiện tại)

```css
/* Ghi đè print hiện tại: khổ hẹp K80 */
@media print {
  @page { size: 80mm auto; margin: 0 4mm; }
  body { background: #fff; }
  body * { visibility: hidden; }
  .print-area, .print-area * { visibility: visible; }
  .print-area {
    position: absolute; left: 0; top: 0;
    width: 72mm; max-width: 72mm;
    border: none; box-shadow: none; color: #000;
    font-size: 11px; line-height: 1.45;
    padding: 0;
  }
  .print-area .mono, .print-area .total { color: #000; }
  .print-area .total { font-size: 16px; }
  .print-area img.qr { width: 120px; height: 120px; margin: 8px auto; display: block; }
  .no-print { display: none !important; }
}
```

- Màn hình (non-print): `.print-area` giữ style `.receipt` hiện tại (không thu hẹp theo K80 trên màn hình — chỉ khi in).
- Test in: Chrome → Print → khổ 80mm / máy in nhiệt Xprinter 80mm; nếu chữ quá to tràn → giảm `font-size` xuống 10.5px (ghi threshold cho QA).

### P2.6 States / A11y

- Loading "In lại": nút `aria-busy` + disable 1s chống double-click in 2 lần.
- Logo thiếu → ẩn img, giữ tên bãi text (không khung vỡ).
- QR xác thực fail render → fallback mono `Mã xác thực: {ticket}` (vẫn in được).
- A11y màn hình: hóa đơn `role="region" aria-label="Hóa đơn giữ xe {Mã}"`; tiền mono + `vi-VN ₫`; ngày `dd/mm/yyyy HH:mm`.

---

## P3 — Đối soát cuối ca (chốt ca + khóa ca)

### P3.1 Quyết định chốt (user yêu cầu "cảnh báo/bắt ghi chú + khóa ca")

| Quyết định | Nội dung |
|---|---|
| Công thức lệch | `chênh lệch = tiền cuối két (đếm tay) − tiền đầu ca − thu trong ca` (thu = Σ `payments.amount` trong khoảng ca của NV đó) |
| Khớp = 0 → chốt ngay. Lệch ≠ 0 → **Warning + bắt nhập ghi chú** (≥10 ký tự) mới cho chốt | Ghi chú là bằng chứng giải trình, không chặn thực tế két |
| **Khóa ca sau chốt:** row `attendance` đã `check_out` không cho sửa `closing_cash/handover_note` nữa; nút "Ra ca" → "Đã chốt ca" disabled | Chống sửa số sau đối soát |
| Thu trong ca hiển thị **chia theo từng phương thức** (cash/transfer/card/e_wallet) | Biết lệch nằm ở tiền mặt hay chuyển khoản |

### P3.2 Flow chốt ca (sửa `CheckOutDialog` ở `AttendancePage.tsx`)

**Mở dialog "Ra ca — đối soát" (640px, rộng hơn dialog vào ca vì có bảng số):**

1. Header: `Ra ca — {Tên ca} · ngày {dd/mm/yyyy}` + badge "Đang trực Xh Ym" (giữ).
2. **Bảng đối soát (mới, 4 dòng + tổng):**
   | Dòng | Nguồn |
   |---|---|
   | Tiền đầu ca | `attendance.opening_cash` (read-only, mono) |
   | Thu tiền mặt trong ca | Σ payments `cash` từ `check_in_at` → now của NV (BE trả — xem §4) |
   | Thu chuyển khoản | Σ `transfer` (kèm note "đã gồm VietQR") |
   | Thu thẻ / ví | Σ `card` + `e_wallet` gộp 1 dòng (chi tiết hover/tooltip tách) |
   | **Tổng thu trong ca** | Σ tất cả (bold mono) |
3. Field **"Tiền cuối két — đếm thực tế (VND)"** (numeric, required — khác hiện tại cho phép trống; xem P3.3 vì sao).
4. Live dòng **kết quả đối soát** (tính client khi đã nhập cuối két):
   - `= 0` → Success line "Đối soát khớp — {Tổng thu}." 
   - `≠ 0` → Warning line "Lệch {±X}₫ (cuối két − đầu ca − thu trong ca)." + field **"Ghi chú chênh lệch * (≥10 ký tự)"** hiện ra (bắt buộc).
   - Chưa nhập cuối két → hint "Nhập tiền cuối két để đối soát."
5. Field "Ghi chú bàn giao" hiện tại giữ nguyên (optional, max 500) — tách khỏi ghi chú chênh lệch (2 fields khác nhau; BE lưu chung hay riêng xem §4).
6. Footer: [Hủy (neutral)] [Xác nhận chốt ca (primary, disabled đến khi valid)].

**Sau chốt:** toast + banner kết quả giữ nguyên (`AttendancePage` result Alert) nhưng bổ sung breakdown: "Đã chốt ca — thu {Tổng} (mặt {A} · CK {B}) · đối soát khớp/lệch ±X." + row trong table gắn badge "Khớp" (Success) / "Lệch ±X" (Warning) — text, không màu-only.

### P3.3 Validation (chặt hơn hiện tại — lý do)

- `closing_cash` **bắt buộc** (hiện tại cho `null` → banner "admin đối soát sau"). Lý do: không có số đếm thì công thức lệch vô nghĩa. Ca cũ đã chốt thiếu số → hiển thị "— (chưa đếm)" + badge Warning, admin chốt bù bằng dialog riêng (P3.5).
- `closing_cash` số nguyên ≥ 0, ≤ 9007199254740991 (giữ rule hiện tại).
- Lệch ≠ 0 → `variance_note` required ≥10 ký tự (đếm live `12/10…`); <10 → Danger "Ghi rõ lý do lệch (tối thiểu 10 ký tự) — VD: thối thừa khách 20k."
- `handover_note` optional max 500 (giữ).
- Double-submit: disable nút khi `saving` (giữ).

### P3.4 Khóa ca (lock rule — cho FE + BE)

- Frontend: row đã `check_out_at != null` → nút "Ra ca"/"Chốt bù" ẩn, thay bằng badge "Đã chốt ca" + nút disabled "Đã chốt ca" (giữ pattern hiện tại). Dialog chốt ca không mở được nữa (guard `currentOpen` đã có — giữ).
- Backend (cho BE — xem §4): `attendance:check-out` khi đã có `check_out_at` → `ALREADY_CLOSED`; `attendance:update` sau chốt → `SHIFT_LOCKED`. Không có luồng "mở lại ca" cho staff; admin mở lại = P2 (ghi rõ, không làm V1).
- Lịch sử table "Ca của tôi": thêm cột **Đối soát** (mono: `khớp` / `lệch +X₫` / `— (chưa đếm)` cho ca cũ) — thay cột "Chênh lệch" hiện tại (đổi label cho đúng nghĩa).

### P3.5 States & Edge case

- **Quên chốt ca hôm trước:** giữ banner "Chốt bù" hiện tại. Dialog chốt bù = cùng dialog P3.2 nhưng thêm dòng Warning "Ca treo ngày {dd/mm} — số thu tính đến lúc chốt." Thu trong ca tính từ `check_in_at` ca treo → now.
- **Mất điện giữa ca:** tiền đầu ca + thu trong ca nằm ở DB (không mất); mở app lại → thẻ ca hiện tại vẫn "Đang trực", chốt bình thường.
- **Mất điện lúc đang chốt (đã bấm xác nhận):** IPC `checkOutShift` idempotent — mở lại nếu row đã `check_out` → hiện "Đã chốt ca" (không chốt 2 lần). Nếu chưa chốt → làm lại.
- **Thu ngân khác chốt hộ:** KHÔNG cho (backend ép `me.id` đã có — giữ). Admin bù vào ca (M5) không được chốt hộ — chỉ bù vào, người trực tự chốt.
- **Lệch lớn (>500.000₫ hoặc >20% tổng thu):** thêm Danger line "Lệch lớn — kiểm tra lại tiền đếm trước khi chốt." (không chặn, chỉ cảnh báo 2 cấp Warning → Danger).
- A11y: bảng đối soát `<table>` + `<th scope>`; tiền mono `vi-VN ₫`; kết quả `aria-live="polite"` (debounce như fee preview, tránh chatter khi gõ); chênh lệch luôn có text "khớp"/"lệch"; focus trap + Esc; zoom 200% bảng scroll ngang.

---

## §1 Config mới ở Quản lý (field mới — KHÔNG hard-code)

Mở rộng **M2 card "Thông tin bãi xe"** (frontend + `app-config:get/set`, không bảng DB mới):

| Field | Key | Validate | Dùng ở |
|---|---|---|---|
| Tên ngân hàng | `bank_name` | required nếu dùng VietQR, 2–50 ký tự (VD "Vietcombank") | Dialog QR P1.3 + hóa đơn (không in STK? CÓ in? KHÔNG — hóa đơn không in STK, chỉ in "Chuyển khoản") |
| Mã BIN ngân hàng | `bank_bin` | required nếu dùng VietQR, `^\d{6}$` (VD VCB `970436`) + helper link tra cứu BIN | Build payload EMVCo |
| Số tài khoản nhận | `bank_account` | required nếu dùng VietQR, `^\d{6,19}$`, strip space/dấu `-` | Build payload EMVCo |
| Chủ tài khoản | `bank_owner` | required nếu dùng VietQR, 2–100 ký tự, uppercase auto | Hiện dưới QR |
| Bật VietQR ở quầy | `vietqr_enabled` | boolean, default `false` (bật tay sau khi nhập đủ 3 field trên) | Ẩn/hiện nhánh transfer→QR ở Check-out; `false` = transfer thu kiểu cũ (không QR, bấm thu ngay) |

- Quy tắc chéo: `vietqr_enabled=true` chỉ lưu được khi `bank_bin + bank_account + bank_owner` valid — backend chặn `VIETQR_INCOMPLETE` + message "Nhập đủ mã BIN, số TK, chủ TK trước khi bật VietQR."
- Preview trong card Cấu hình: QR mẫu với số tiền 10.000₫ + nội dung `TEST` để admin test quét trước khi bật.
- Offline: config cache `localStorage parking.settings.v1` (đã có M2) — quầy mất mạng vẫn hiện QR.

**Payload EMVCo (cho FE — build local, không gọi API):** `vietqr_payload(bank_bin, bank_account, amount, addtional=ticket_code)` theo chuẩn VietQR (field 26 GUID `A000000727`, 01 = bank_bin+account, 54 = amount, 62-08 = nội dung). Ghi test vector trong code: BIN/STK test → quét ra đúng số tiền. Nếu lib EMVCo nặng → BE trả sẵn `qr_payload` trong `sessions:preview-fee` (xem §4 option B).

---

## §2 Bảng số liệu đối soát (hiển thị + công thức)

```
Tiền đầu ca (A)              1.200.000₫   (attendance.opening_cash)
Thu tiền mặt (B1)              850.000₫
Thu chuyển khoản (B2)          325.000₫   (đã gồm VietQR)
Thu thẻ / ví (B3)               50.000₫
Tổng thu trong ca (B)        1.225.000₫   (B1+B2+B3)
Tiền cuối két đếm (C)        2.425.000₫   (nhập tay)
Chênh lệch (C − A − B)              0₫   → khớp / lệch ±X₫
```

- Kỳ tính thu: `paid_at BETWEEN check_in_at AND check_out(now)` + `received_by = me` (chỉ thu của NV đang chốt, không gom cả quầy).
- Hoàn tiền/điều chỉnh âm (nếu có `kind='adjust'` M1): trừ vào tổng thu đúng phương thức gốc.

---

## §3 Dữ liệu cần backend bổ sung (liệt kê để BE làm tiếp — frontend KHÔNG bịa)

| # | Kênh / thay đổi | Input / Output | Ghi chú |
|---|---|---|---|
| BE-1 | `app-config` mở rộng 5 keys P-§1 | `bank_name/bank_bin/bank_account/bank_owner/vietqr_enabled` + validate + error `VIETQR_INCOMPLETE` | File JSON cạnh DB (M2 pattern), không bảng mới |
| BE-2 | `attendance:shift-revenue {attendance_id}` **mới** (hoặc nhúng vào `attendance:today` + `attendance:list`) | → `{ cash, transfer, card, e_wallet, total, from, to }` theo kỳ ca + ép `me` | Nguồn cho bảng P3.2; V1 frontend KHÔNG tự aggregate từ `activity:list` (sai kỳ ca đêm + thiếu phân quyền) |
| BE-3 | `attendance:check-out` chặt lại | `closing_cash` required (trừ ca cũ) + `variance_note` required khi lệch ≠ 0 + lock `ALREADY_CLOSED`/`SHIFT_LOCKED` | Kèm `revenue_in_shift + variance` trả về đã có — thêm breakdown theo method |
| BE-4 | `payments` lưu thêm (optional P2) | `tendered_amount`, `change_amount` nullable (cash only) | "In lại" hiện tiền đưa/thối cho hóa đơn mới; cũ = "—" |
| BE-5 | `checkOut` idempotent | cùng `ticket_code` gọi 2 lần → `ALREADY_CHECKED_OUT` (trả receipt cũ, không thu 2 lần) | Chống double-charge khi mất mạng retry P1.6 |
| BE-6 (option B) | `sessions:preview-fee` thêm `qr_payload?` | payload EMVCo build sẵn từ config server | Nếu FE không muốn nhúng logic EMVCo; chọn A (FE build) hoặc B (BE build) — 1 trong 2 |

**Không đổi:** `payment_method` enum (không thêm `vietqr`), `shifts`/`attendance` schema (trừ rule BE-3), `activity:list`, `reports:transactions`.

---

## §4 Thứ tự triển khai + verification

| Bước | Việc | Phụ thuộc |
|---|---|---|
| 1 | BE-1 config VietQR + BE-2 shift-revenue + BE-3 check-out chặt | Không — làm trước |
| 2 | FE dialog QR P1 + nối `vietqr_enabled` | Bước 1 |
| 3 | FE hóa đơn K80 P2 (layout + CSS + tendered/change + In lại) | Bước 1 (header bãi); BE-4 optional song song |
| 4 | FE đối soát P3 (dialog 640px + lock UI) | BE-2 + BE-3 |
| 5 | QA: quét QR thật (đúng tiền/nội dung) + in K80 máy nhiệt + chốt ca lệch/khớp + mất mạng retry + mất điện giữa chừng | Tất cả |

**Handoff check (cho QA):** demo 3 flows (QR đúng tiền → Đã nhận tiền; in K80 đủ明细 + QR xác thực; chốt ca khớp + chốt ca lệch bắt ghi chú + ca đã chốt không sửa được) + keyboard-only + zoom 200% + `prefers-reduced-motion`.

**Status: verified** (đủ 3 món + config 5 keys + bảng đối soát + 6 mục BE; mỗi món có flow/màn/nút + copy Việt nguyên văn + validation + edge case mất mạng/mất điện; tương thích tokens/shell/a11y + pattern staff-area S3 / management-area M2 / TicketQrDialog / print CSS hiện tại; không sửa code).

---

## §QA — Design QA tĩnh DS-023 (Phase 3, nối BE-038/FE-041/FE-042)

> Phạm vi: QA tĩnh trên code (không chạy app, không sửa code). Đối chiếu spec P1/P2/P3 + P-§1
> với `VietQrDialog.tsx`, `ReceiptK80.tsx`, `SessionsPage.tsx` (dialog thu phí),
> `AttendancePage.tsx` + `AttendanceDialogs.tsx` (chốt ca), `AttendanceTable.tsx`,
> `ManagementConfig.tsx` (card VietQR), `MyHistoryPage.tsx` (nút In lại), `index.css`
> (print), `package.json` (dep `qrcode`). Dùng `/impeccable critique` + `audit` (a11y,
> copy, states) + `harden` (edge case) ở mức đọc code.

### P1 — Dialog QR VietQR: PASS ✅

- 3 dòng tóm tắt đủ (Người nhận mono · Số tiền mono 20 bold Success · Nội dung mono) —
  `VietQrDialog.tsx:122-135`. Cảnh báo xác nhận tay nguyên văn P1.4 —
  `:137`. Gợi ý dưới QR nguyên văn — `:70-72`.
- Footer đúng 2 nút đúng copy P1.4 ("Chưa nhận — quay lại" / "Đã nhận tiền — hoàn tất",
  busy "Đang hoàn tất…" + disable cả 2 + `aria-busy`) — `:144-149`.
  Title `QR chuyển khoản — {Tổng}` (mono 24 Success qua `formatVND`) — `:69`.
  Toast thành công nguyên văn — `SessionsPage.tsx:402-404`.
- Ảnh QR 220×220 căn giữa + nền trắng padding 8 + `alt="Mã QR chuyển {Tiền} nội dung {Mã vé}"`
  (đúng P1.6) — `VietQrDialog.tsx:86-94`; `width:220/margin:1/ECL-M` — `:38`.
  States đang render (`role="status"` + `aria-busy`) / fallback text mono + `aria-live`
  (PASS V1 giữ nguyên) / nút "Sao chép nội dung" disabled khi không payload — `:81-121`.
- P1.5: discount >0 thiếu reason block mở dialog + block checkout (giữ FE-030 C4) —
  `SessionsPage.tsx:303-306,322-326`; vé 0đ → nút "Hoàn tất miễn phí" + hint
  "Vé được miễn phí — không cần chuyển khoản." (`:626-627,642-643`), giữ method user
  chọn như spec; số tiền >99.999.999₫ Warning không chặn — `:629-633`.
- P1.6: chưa config → Danger inline "Chưa cấu hình tài khoản nhận — liên hệ quản lý."
  (staff text, không deep-link) + thu kiểu cũ trực tiếp — `:307-311,623-625`;
  retry sau mất mạng Danger trong dialog QR "Đã nhận tiền khách nhưng chưa ghi được vé —
  KHÔNG thu lại. Bấm lại 'Đã nhận tiền — hoàn tất'." (retry idempotent
  `ALREADY_CHECKED_OUT`, không nút "Hủy") — `:361-363`; dialog `role="dialog"` +
  focus trap + Esc + `aria-modal` qua `Dialog` dùng chung (`ui.tsx:100-153`, Esc = quay lại
  giữ state `:726`); dep `qrcode@1.5.4` + `@types/qrcode` có trong `package.json:67`.

### P2 — Hóa đơn K80 + In lại: PASS ✅

- `ReceiptK80.tsx` đủ dòng P2.2 theo thứ tự: logo 96px (thiếu → ẩn, giữ tên —
  `:46-48`) · tên bãi 14 bold center + địa chỉ/SĐT 11 center · "PHIẾU THU GIỮ XE" ·
  mã vé / biển số (bold mono) / giờ vào-ra (mono) / thời gian đỗ · feeLines
  (giờ×đơn giá / áp giá ngày×N / vé tháng 0đ) · giảm giá + lý do italic 11 ·
  TỔNG THU mono 16 · phương thức (map `METHOD_LABEL_K80`) · đưa/thối **chỉ cash**
  (non-cash ẩn 2 dòng — `:80-85`, hóa đơn cũ = "—") · thu ngân · paid_at mono ·
  footer "Cảm ơn quý khách!" + "Giữ phiếu để đối chiếu khi cần." · `role="region"` +
  `aria-label="Hóa đơn giữ xe {Mã}"` (`:45`).
- Tiền khách đưa chỉ `cash` + tổng >0 (rỗng = đúng số tiền), live "Tiền thối: X₫"
  (`aria-live="polite"`), thiếu → Danger + disable nút "Thu phí & Check-out",
  chặn số âm/chữ — `SessionsPage.tsx:298-299,327-339,602-621,637`.
- "In lại" ở Lịch sử: icon-button Printer + `aria-label="In lại hóa đơn {Mã}"`
  (chỉ vé đã check-out) → render hidden `.print-only` → `window.print()` sau 60ms
  (không dialog xác nhận) — `MyHistoryPage.tsx:344-360,140-144`; hóa đơn cũ in
  1 dòng tổng + đưa/thối "—" + cashier "—" (đúng P2.4) — `:146-175`.
- CSS in K80 đúng P2.5 (`index.css:412-433`): `@page 80mm auto, margin 0 4mm`,
  `.print-area` 72mm/11px/1.45, `.total` 16px, mono/total đen, `.no-print` ẩn
  (footer receipt dialog có `no-print` — `SessionsPage.tsx:734`), `.print-only`
  ẩn trên màn hình. Màn hình giữ style `.receipt` (không thu hẹp K80).

### P3 — Đối soát chốt ca + khóa ca: PASS ✅

- Dialog 640px `dialog-wide` — `AttendanceDialogs.tsx:107`; bảng đối soát `<table>` +
  `<th scope>` 5 dòng (đầu ca · mặt · CK kèm note "đã gồm VietQR" · thẻ/ví gộp +
  tooltip tách · tổng bold) từ `attendance:shift-revenue` (tải lúc mở, lỗi →
  Warning "vẫn chốt được, admin đối soát sau") — `:113-126`;
  "Tiền cuối két — đếm thực tế (VND) *" bắt buộc — `:127-143`
  (client chặn + server mock chặn `fields.closing_cash`).
- Live `aria-live="polite"`: khớp → Success "Đối soát khớp — {Tổng}." / lệch →
  Warning "Lệch {±X}₫ (cuối két − đầu ca − thu trong ca)." + hiện field
  "Ghi chú chênh lệch * (tối thiểu 10 ký tự)" đếm live `12/10`, <10 → Danger +
  disable "Xác nhận chốt ca" — `:144-174,197`; lệch lớn (>500k hoặc >20%) →
  Danger cấp 2 "Lệch lớn — kiểm tra lại tiền đếm trước khi chốt." (không chặn) —
  `:103-104,152-156`; `handover_note` tách riêng optional max 500 — `:175-189`.
- Sau chốt: toast + banner breakdown đúng ý spec ("Đã chốt ca — thu {Tổng}
  (mặt {A} · CK {B}) · đối soát khớp/lệch ±X") — `AttendancePage.tsx:270-278,397-408`;
  khóa ca: badge "Đã chốt ca" + nút disabled (thay "Ra ca"), `openCheckOut` khi đã
  chốt → toast "Ca này đã chốt" (`ALREADY_CLOSED`), chốt bù = cùng dialog +
  Warning "Ca treo ngày {dd/mm} — số thu tính đến lúc chốt." —
  `AttendancePage.tsx:186-201,256-264,429-467`, `AttendanceDialogs.tsx:108-112`;
  table "Đối soát" (`khớp` Success / `lệch — xem ghi chú` Warning + title=note /
  `— (chưa đếm)`, text không màu-only) + hint công thức — `AttendanceTable.tsx:168-232`.

### Config VietQR (P-§1): PASS ✅

- Card "VietQR thu phí" đủ 5 keys: tên NH (2–50) · BIN (6 số + hint tra cứu) ·
  STK (6–19 số, strip space/`-`) · chủ TK (+ hint "Tự viết hoa khi lưu") · switch
  `role="switch"` "Bật VietQR ở quầy" — `ManagementConfig.tsx:406-491`;
  client warn khi bật mà thiếu — `:478-480`; backend chặn `VIETQR_INCOMPLETE` →
  Danger inline + field errors — `:210-216`; preview mẫu 10.000₫ · TEST dạng text
  summary (không QR giả — đúng) — `:481-489`.

### Issue mới (không blocking — follow-up, không tính FAIL)

- NEW-1 [Low] `ReceiptK80.tsx:86-93` — QR xác thực chỉ text mono + `role="img"`,
  chưa có ảnh QR ticket_code 120px như layout P2.2; CSS `.print-area img.qr`
  (`index.css:426`) không dùng tới. P2.6 cho phép fallback khi render fail nhưng
  hiện tại không thử render ảnh. Đề xuất: render QR ticket_code 120px bằng lib
  `qrcode` đã có (tái dùng `VietQrDialog`), lỗi → giữ text hiện tại.
- NEW-2 [Low] `AttendanceDialogs.tsx:107` — title dialog chốt ca generic
  ("Ra ca — đối soát"), thiếu `{Tên ca} · ngày {dd/mm}` + badge "Đang trực Xh Ym"
  trong dialog (spec P3.2 mục 1; thông tin này mới chỉ có ở card ngoài
  `AttendancePage.tsx:423-433`). Đề xuất truyền shift name/work_date vào title.
- NEW-3 [Info, đã ghi nhận ở FE-041] `AttendanceTable.tsx:174-182` — cột Đối soát
  suy từ `variance_note` (khớp / lệch text) thay vì `khớp / lệch ±X₫` vì
  `attendance:list` không trả thu từng row; muốn ±X₫/row cần BE bổ sung revenue
  vào list (ngoài scope V1).
- NEW-4 [Info] `VietQrDialog.tsx:118-121` — nút copy đổi label "Đã sao chép" nhưng
  không có announce `aria-live` riêng như spec P1.6 ("nút copy announce"). Đề xuất
  thêm toast "Đã sao chép" (pattern `TicketQrDialog`) hoặc `aria-live` cho label.
- NEW-5 [Info] `SessionsPage.tsx:736` — nút in receipt ghi "In vé" trong khi copy
  P2.4 ở Lịch sử là "In lại hóa đơn K80"; nhất quán hóa thành "In hóa đơn" ở cả 2 nơi.

### Verdict

**PASS ✅** — Dialog QR đủ 3 dòng tóm tắt + cảnh báo tay + 2 nút đúng copy P1.4;
ảnh QR 220px + alt P1.6; tiền thối chỉ cash; K80 đủ dòng P2.2 + ẩn phần thừa khi in;
chốt ca note ≥10 ký tự + 2 cấp cảnh báo + khóa sau chốt; `VIETQR_INCOMPLETE` chặn
đúng. 5 issue mới đều Low/Info, không blocking. Còn lại duy nhất runtime thật
(quét QR bằng app ngân hàng + in máy nhiệt K80 80mm + chốt ca khớp/lệch trên DB có
native binding) — chờ QA tay click-through.

**Verification: partially_verified** (QA tĩnh code PASS toàn bộ; IPC/runtime +
quét QR thật + in nhiệt chưa chạy trong môi trường này).

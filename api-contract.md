# API Contract — Parking Management (SQLite + Electron)

> Nguồn sự thật cho schema: `./specs/schema.sql` + seed `./specs/seed.sql`.
> File này để **@node-developer** (IPC handlers / better-sqlite3 queries) và **@frontend-react**
> (UI types) dùng chung — tránh schema drift. Mọi đổi cột/bảng PHẢI sửa cả 3 file.
>
> Quy ước: datetime = `string` ISO8601 UTC (`YYYY-MM-DD HH:MM:SS`),
> tiền = `number` nguyên **VND**, boolean SQLite = `0 | 1`.

---

## 1. Enums dùng chung

```ts
export type RoleName = 'admin' | 'staff' | 'guest' | 'customer';
export type VehicleType = 'car' | 'motorbike';
export type ZoneVehicleAllowed = 'car' | 'motorbike' | 'both';
export type SpotStatus = 'available' | 'occupied' | 'reserved' | 'maintenance';
export type SessionStatus = 'parked' | 'completed' | 'cancelled';
export type PassStatus = 'pending' | 'active' | 'expired' | 'cancelled' | 'suspended';
export type ReservationStatus = 'pending' | 'active' | 'completed' | 'cancelled' | 'expired';
export type PaymentMethod = 'cash' | 'transfer' | 'card' | 'e_wallet';
export type ShiftCode = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export type AttendanceStatus = 'present' | 'late' | 'missing';
```

---

## 2. `roles` — vai trò (seed cố định id 1/2/3 + 4 customer từ migration-002)

```ts
export interface Role {
  id: number;                       // 1 admin / 2 staff / 3 guest / 4 customer (DB chuẩn)
  name: RoleName;
  description: string;
  created_at: string;
}
```

- Quan hệ: `roles 1—N users`.
- Ghi chú: `guest` read-only, **không có row trong `users`**, không login.
  `customer` resolve `role_id` **bằng name** (`SELECT id FROM roles WHERE name='customer'`),
  không hardcode 4 (DB cũ migrate vẫn ra đúng row, id có thể lệch nếu DB từng có id 4 lạ).

---

## 3. `users` — Admin / Nhân viên / Khách tự đăng ký

```ts
export interface User {
  id: number;
  username: string;          // UNIQUE, >= 3 ký tự. Customer: username = SĐT
  password_hash: string;     // bcrypt hash — KHÔNG BAO GIỜ trả về frontend
  full_name: string;         // Customer: họ tên lúc đăng ký
  phone: string | null;      // v002: UNIQUE qua idx_users_phone (NULL distinct);
                             // staff/admin cũ NULL được, customer bắt buộc (validate ở app)
  address: string | null;    // v005 S1: địa chỉ, optional, max 255 (app trim + validate)
  start_date: string | null; // v005 S1: ngày vào làm 'YYYY-MM-DD', optional, <= today (app)
  notes: string | null;      // v005 S1: ghi chú nội bộ, optional, max 500 (app),
                             // ADMIN-ONLY — SELECT loại khỏi DTO khi role='staff'
                             // (kể cả xem chính mình); users:profile:update không nhận
  permissions: string | null; // v007 S4: JSON 5 flags per-user, NULL = full staff cũ
                             // (resolve = STAFF_DEFAULTS, không backfill).
                             // Canonical keys 0|1 (app chấp nhận true/false lúc parse):
                             // {"checkin":1,"pass_sale":1,"report_self":1,
                             //  "profile_self":1,"reservation":1}
                             // Partial JSON thiếu key = default 1; key lạ → bỏ qua;
                             // admin → bỏ qua (luôn full). Xem §11 + staff-area.md S4.
  role_id: number;           // FK → roles.id (RESTRICT khi xóa role còn user)
  is_active: 0 | 1;
  must_change_password: 0 | 1; // v010 C1 BE-026: 1 = phai doi pass mac dinh
                               // truoc khi dung app (seed/admin reset -> 1;
                               // tu doi pass -> 0). login/me/resume/list/update
                               // deu tra co; co 1 -> moi IPC tru doi pass bi
                               // chan ('Vui long doi mat khau mac dinh truoc.');
                               // renderer ep man doi pass khi = 1.
                               // BE-029 RV04-02: TU doi pass thanh cong → backend
                               // thu hoi HET remember sessions cua minh
                               // (revokeAllUserSessions) + message
                               // 'Đã đổi mật khẩu — các phiên khác đã đăng xuất.'
                               // lam flag de FE hien toast.
  created_at: string;
  updated_at: string;
}

// DTO trả về UI (đã lược bỏ password_hash; staff KHÔNG bao giờ thấy notes)
export interface UserDTO extends Omit<User, 'password_hash'> {
  role_name: RoleName;
}

// Hồ sơ staff tự xem (users:profile GET — KHÔNG có notes, staff-area.md S1.3)
export interface StaffSelfProfile {
  id: number;
  username: string;
  full_name: string;
  phone: string | null;
  address: string | null;
  start_date: string | null;
  role_name: RoleName;
  is_active: 0 | 1;
  created_at: string;
}
// users:profile:update — staff chỉ được tự sửa { phone?, address? } (S1.4);
// full_name/username/start_date đổi qua "Đề xuất sửa đổi" V1 = note liên hệ quản lý.
// Admin sửa full hồ sơ (gồm notes) qua users:update patch mở rộng.
// Migration: ./specs/migration-005-staff-profile.sql (backup .bak-005).

// Phân quyền chi tiết S4 (staff-area.md S4, migration-007, backup .bak-007)
// Giữ role làm mặc định + fallback; permissions chỉ thu hẹp/nới trong biên staff.
export interface StaffPermissions {
  checkin: 0 | 1;      // check-in/out + thu phí (mặc định 1)
  pass_sale: 0 | 1;    // bán/gia hạn vé tháng (mặc định 1)
  report_self: 0 | 1;  // báo cáo + hiệu suất ca mình (mặc định 1)
  profile_self: 0 | 1; // tự sửa SĐT/địa chỉ của mình (mặc định 1, khóa S1.4)
  reservation: 0 | 1;  // xác nhận/hủy đặt chỗ §13 (mặc định 1)
}
export const STAFF_DEFAULTS: StaffPermissions =
  { checkin: 1, pass_sale: 1, report_self: 1, profile_self: 1, reservation: 1 };
// Rule resolve (backend, lúc login + mọi guard liên quan):
// resolvePerm(user, key) = user.role === 'admin' ? 1 : (parse(user.permissions)?.[key] ?? 1)
// (parse chấp nhận true/false → normalize 0/1; JSON hỏng → defaults + warn log).
// users:list SELECT thêm permissions; users:update patch thêm permissions?
// (whitelist 5 keys, giá trị 0/1; set cho admin → bỏ qua; không tự hạ quyền mình).
// Error mới: FORBIDDEN('NO_PERMISSION:<key>') → toast "không có quyền {label}".
// Tương thích ngược: NULL = full staff cũ (guard role cũ giữ nguyên mọi IPC hiện có).
// Migration: ./specs/migration-007-permissions.sql (backup .bak-007).
```

- Quan hệ: `users N—1 roles`; `users 1—N parking_sessions` (qua `created_by`/`closed_by`);
  `users 1—N payments` (qua `received_by`).
- Ghi chú: xóa user → FK `SET NULL` ở sessions/payments (giữ lịch sử).
  Customer đăng nhập bằng **login-by-username hiện có** (`username = SĐT`) — không sửa login.
  UNIQUE DB cho nhiều NULL cùng tồn tại nên staff cũ `phone NULL` không vi phạm;
  app bắt buộc `phone` non-null + duy nhất riêng cho customer (xem §12).

---

## 4. `parking_zones` — khu vực đỗ xe

```ts
export interface ParkingZone {
  id: number;
  code: string;                       // UNIQUE, vd 'A'
  name: string;                       // vd 'Khu A - Ô Tô'
  vehicle_type_allowed: ZoneVehicleAllowed;
  capacity: number;                   // > 0
  price_per_hour: number;             // VND
  price_per_day: number;              // VND
  is_active: 0 | 1;                   // tắt = không nhận xe mới, xe đang đỗ giữ nguyên
  created_at: string;
  updated_at: string;
}
```

- Quan hệ: `parking_zones 1—N parking_spots` (CASCADE: xóa zone xóa spots);
  `parking_zones 1—N parking_sessions` (RESTRICT: còn lịch sử thì không xóa zone).
- Seed: `A` ô-tô 20k/h, `B` xe-máy 5k/h, `C` hỗn hợp 10k/h.

---

## 5. `parking_spots` — chỗ đỗ vật lý

```ts
export interface ParkingSpot {
  id: number;
  zone_id: number;                    // FK → parking_zones.id (CASCADE)
  spot_number: string;                // vd 'A-01', UNIQUE theo (zone_id, spot_number)
  status: SpotStatus;
  created_at: string;
  updated_at: string;
}
```

- Quan hệ: `parking_spots N—1 parking_zones`; `parking_spots 1—N parking_sessions`
  (qua `spot_id`, `SET NULL` khi xóa spot để giữ lịch sử vé).
- Luồng: check-in `available → occupied`; check-out `occupied → available`.
  App tự update — không có trigger DB ẩn.

---

## 6. `vehicles` — xe (định danh bằng biển số)

```ts
export interface Vehicle {
  id: number;
  license_plate: string;              // UNIQUE, app chuẩn hóa UPPERCASE
  vehicle_type: VehicleType;
  owner_name: string;
  owner_phone: string;
  created_at: string;
  updated_at: string;
}
```

- Quan hệ: `vehicles 1—N parking_sessions`, `vehicles 1—N monthly_passes`
  (RESTRICT: còn vé/pass thì không xóa xe — dùng lịch sử).

### 6.1. `vehicles:transfer-owner` — chuyển chủ xe tại quầy (BE-041, nối PLATE_OWNED mobile)

```ts
'vehicles:transfer-owner': {
  input: {
    plate: string;       // biển số — chuẩn hóa như check-in (trim + UPPERCASE + strip space)
    new_phone: string;   // SĐT VN 10 số, bắt đầu bằng 0
    new_name?: string;   // optional — bỏ trống/thiếu = giữ tên cũ
    reason?: string;     // BẮT BUỘC ≥5 ký tự (đối soát ca sau) — KHÔNG persist (không cột phù hợp, không migration)
  };
  output: IpcResult<Vehicle>; // vehicle sau update
}
```

- Guard: `staff` (admin qua được) + flag **`pass_sale`** (đồng bộ vé — bán/gia
  hạn vé tháng cũng đổi chủ xe gián tiếp qua `sellPass` nên cùng quyền).
  Guest (chưa login) → "Chưa đăng nhập"; customer → "Không có quyền thực hiện
  thao tác này"; staff bị thu `pass_sale` → `FORBIDDEN (NO_PERMISSION:pass_sale)`.
- Validate (message Việt, field lỗi qua `IpcResult.errors` khi sai định dạng):
  plate không tồn tại → "Không tìm thấy xe với biển số …"; `new_phone` sai
  định dạng → "SĐT mới không đúng định dạng (10 số, bắt đầu bằng 0).";
  trùng SĐT hiện tại → "SĐT mới trùng với SĐT hiện tại của xe — không cần chuyển";
  `reason` <5 ký tự → "Lý do chuyển chủ xe tối thiểu 5 ký tự (để đối soát ca sau).".
- Chỉ `UPDATE vehicles.owner_phone (+ owner_name khi có tên mới)` — vé tháng /
  lượt gửi hiện có (`monthly_passes`, `parking_sessions`) giữ nguyên, KHÔNG
  đụng luồng pending/sync, KHÔNG đổi luật check-in M2.
- Lưu ý đối soát: `reason` chỉ validate ở IPC, không lưu DB — quầy ghi sổ tay /
  FE log riêng nếu cần tra cứu sau.

---

## 7. `monthly_passes` — vé tháng

```ts
export interface MonthlyPass {
  id: number;
  pass_code: string;                  // UNIQUE, vd 'MT-2026-0001'
  vehicle_id: number;                 // FK → vehicles.id
  zone_id: number | null;             // NULL = áp dụng mọi zone
  customer_name: string;
  customer_phone: string;
  start_date: string;                 // YYYY-MM-DD
  end_date: string;                   // YYYY-MM-DD, CHECK end > start
  price: number;                      // VND
  status: PassStatus;
  cancel_reason: string | null;       // v011 BE-027 (M4): lý do hủy/từ chối vé
                                      // (staff nhập lúc cancel/reject, customer
                                      // lúc tự hủy pending); NULL = hủy không
                                      // ghi lý do (mọi vé cũ)
  created_by: number | null;          // FK → users.id
  created_at: string;
  updated_at: string;
}

// v011 BE-027 (H7): bản ghi hoàn tiền / bút toán điều chỉnh khi hủy vé active
// đã thu. Bảng RIÊNG (không chèn payment âm) để giữ `payments` append-only +
// `v_revenue_daily` nguyên vẹn; quầy đối soát trừ tay qua bảng này.
export interface PassRefund {
  id: number;
  monthly_pass_id: number;            // FK → monthly_passes.id (RESTRICT)
  amount: number;                     // VND hoàn (0 = bút toán điều chỉnh không hoàn tiền mặt)
  payment_method: PaymentMethod;      // hình thức hoàn
  reason: string;                     // copy lý do hủy lúc nhập
  refunded_at: string;
  created_by: number | null;
  created_at: string;
}

// passes:cancel input (BE-027 H7)
export interface PassCancelInput {
  pass_code: string;
  reason?: string;                    // bắt buộc khi hủy vé active (đối soát ca)
  refund_method?: PaymentMethod;      // bắt buộc khi vé active ĐÃ thu tiền
  refund_amount?: number;             // VND 0..giá vé — bắt buộc khi vé active ĐÃ thu
}
```

- Quan hệ: `monthly_passes N—1 vehicles`; `monthly_passes N—1 parking_zones` (nullable);
  `monthly_passes 1—N parking_sessions` (xe vé tháng check-in vẫn tạo session, `total_fee = 0`).
- Logic hết hạn: app cron/job đánh `active → expired` khi `date('now') > end_date`
  (không trigger DB để dễ test).
- Chống vé chồng (BE-027 H6): `passes:create` (bán thẳng) chặn vé `active` **và**
  `pending` giao nhau cùng xe + zone scope (kể cả vé chờ xác nhận khách đăng ký
  online) — gia hạn đúng luồng (start = ngày sau expiry cũ) không giao nhau nên
  vẫn qua được; `passes:confirm` approve kiểm tra lại active chồng trong cùng
  transaction (trừ chính vé này). `passes:renew` từ chối vé `pending`
  ("đang chờ xác nhận") — không đẻ vé thứ hai (M3).
- Hủy vé (BE-027 H7/M4): staff —
  `pending` → hủy + persist `cancel_reason` (không cần hoàn tiền);
  `active` → BẮT BUỘC `reason` + (khi vé ĐÃ thu: `refund_method` +
  `refund_amount` 0..giá vé → INSERT `pass_refunds` cùng transaction);
  `expired`/`suspended`/`cancelled` → từ chối, không cho hủy khô.
  Từ chối vé (`passes:confirm` reject) persist `cancel_reason`.
  Customer chỉ được tự hủy vé `pending` của mình (+ persist lý do).
  Migration: `./specs/migration-011-pass-cancel-reason.sql` (backup `.bak-011`).
- Luồng P3 (`customer-area.md`): khách tự đăng ký → `pending`; staff xác nhận khi
  thu tiền tại quầy → `active` (+ `INSERT payments` cùng transaction), hoặc từ
  chối/khách hủy → `cancelled`. Migration: `./specs/migration-003-pass-pending.sql`.

---

## 8. `parking_sessions` — vé / lượt gửi (check-in/out)

```ts
export interface ParkingSession {
  id: number;
  ticket_code: string;                // UNIQUE, vd 'T-20261016-0001'
  vehicle_id: number;                 // FK → vehicles.id
  spot_id: number | null;             // FK → parking_spots.id (nullable giữ lịch sử)
  zone_id: number;                    // FK → parking_zones.id
  monthly_pass_id: number | null;     // FK → monthly_passes.id (vé tháng còn hiệu lực)
  check_in_at: string;
  check_out_at: string | null;        // CHECK > check_in_at
  status: SessionStatus;              // 'parked' => check_out_at IS NULL
  hourly_rate_applied: number;        // snapshot giá zone lúc check-in (VND)
  daily_rate_applied: number;         // snapshot giá zone lúc check-in (VND)
  total_fee: number | null;           // chốt lúc check-out; vé tháng = 0
  discount_amount: number;            // VND, default 0
  discount_reason: string | null;     // v009 BE-025: lý do giảm giá (đối soát ca);
                                      // NULL = không giảm; giảm >0 bắt buộc non-empty ≤200 (app)
  created_by: number | null;
  closed_by: number | null;
  created_at: string;
  updated_at: string;
}

// Payload check-in (staff)
export interface CheckInInput {
  license_plate: string;
  vehicle_type: VehicleType;
  zone_id: number;
  spot_id?: number;                   // nếu không chỉ định, app auto-pick spot trống
  owner_name?: string;                // upsert xe mới (họ tên chủ xe)
  owner_phone?: string;               // upsert xe mới + BẮT BUỘC khớp SĐT đặt chỗ
                                      // khi check-in bằng `reservation_code` mà xe
                                      // chưa từng vào bãi (BE-027 M2)
  reservation_code?: string;          // P4: mã giữ chỗ R-… — consume pending → completed
                                      // + dùng đúng spot đã giữ
}

// Payload check-out (staff) — phí do backend tính, frontend chỉ hiển thị
export interface CheckOutInput {
  ticket_code: string;
  discount_amount?: number;
  discount_reason?: string;           // v009 BE-025 (nối FE-030 C4): giảm >0 bắt buộc
                                      // non-empty ≤200 ký tự; giảm =0 → backend ép null
  payment_method: PaymentMethod;
  amount_given?: number | null;       // v014 BE-038 (P2.3): tiền khách đưa (VND,
                                      // cash only, optional — rỗng = đúng số tiền);
                                      // non-cash gửi kèm bị bỏ qua; thiếu so với
                                      // tổng → lỗi `amount_given: Tiền khách đưa thiếu X₫.`
  qr_payload?: string;                // BE-018: quét QR thay gõ tay (verify SIG →
                                      // resolve ticket_code; lệch mã tay → lỗi)
}
// sessions:preview-fee {ticket_code, discount_amount?} → FeePreview + `qr_payload`
//   v014 BE-038 (option B — BE build): payload EMVCo VietQR build sẵn từ config
//   server (bank_bin/bank_account + total_fee + ticket_code); null khi VietQR
//   tắt/chưa đủ config/amount 0. FE chỉ render QR, KHÔNG nhúng logic EMVCo.
// sessions:check-out {CheckOutInput} → {session, payment} (1 transaction:
//   UPDATE session + UPDATE spot available + INSERT payment CÙNG tendered/change)
//   Idempotent v014 BE-038 (BE-5): cùng ticket_code gọi 2 lần (retry mất mạng)
//   → KHÔNG thu 2 lần, trả receipt cũ + message chứa `ALREADY_CHECKED_OUT`.
```

- Công thức phí (khớp spec `./specs/parking-app.md` §d — backend chốt, frontend preview):
  `phút = (out - in)`; `phút <= grace` (settings `fee_grace_minutes`, default 30 —
  **nguồn chuẩn duy nhất**, BE-027 H1) → **miễn phí 0đ** (`billed_hours = 0`);
  ngược lại `giờ = ceil(phút / 60)`; nếu qua đêm / `giờ >= day_threshold`
  (settings `fee_day_threshold_hours`, default 12) → áp `daily_rate_applied`,
  ngược lại `giờ × hourly_rate_applied`; `total = max(0, fee - discount)`;
  vé tháng gắn lúc check-in còn hạn tại lúc vào → `total = 0` (M1 dưới).
- Quy tắc vé tháng hết hạn giữa lượt (BE-027 M1 — chốt 1 cách): snapshot
  `monthly_pass_id` lúc check-in được **miễn cả lượt NẾU còn hạn tại lúc vào**
  (`start_date <= date(check_in_at) <= end_date`), kể cả vé hết hạn giữa chừng
  lúc ra. Ngoại lệ: vé đã hủy/khóa (`cancelled`/`suspended`) → mất ưu đãi, thu
  phí như thường. Frontend render copy miễn phí từ settings.
- Check-in bằng mã giữ chỗ (BE-027 M2): SĐT snapshot lúc đặt phải khớp chủ xe —
  **kể cả xe chưa từng vào bãi** (staff phải nhập đúng `owner_phone` đã đặt;
  thiếu/lệch → từ chối + message Việt).
- Sinh mã giờ cao điểm (BE-027 H5): mã vé/giữ chỗ sinh bằng COUNT trong
  transaction + retry tối đa 5 lần khi dính `UNIQUE` (2 quầy bấm cùng lúc) —
  hết retry mới báo "Trùng mã — bấm lại".
- Phân quyền tra cứu (BE-027 M6): `sessions:active`, `sessions:history`,
  `vehicles:find` yêu cầu flag `checkin` (staff bị thu quyền không xem được).
- Tìm kiếm vé (BE-027 M7): `passes:list {search}` escape `%`/`_`/`\` +
  `ESCAPE '\\'` như `reports:transactions` (tìm `%` không trả cả bảng).
- Gói vé tháng (spec §e): 1 / 3 / 6 / 12 tháng, gói 12 tháng giảm 10% —
  app tính `price` lúc bán, DB chỉ lưu kết quả.
- Transaction check-out (1 better-sqlite3 transaction):
  `UPDATE sessions SET ... + UPDATE spots SET available + INSERT payments`.

---

## 9. `payments` — giao dịch thu phí (append-only)

```ts
export interface Payment {
  id: number;
  session_id: number | null;          // FK → parking_sessions.id
  monthly_pass_id: number | null;     // FK → monthly_passes.id
  amount: number;                     // VND thực thu
  payment_method: PaymentMethod;
  paid_at: string;
  received_by: number | null;         // FK → users.id
  note: string;
  tendered_amount: number | null;     // v014 BE-038 (P2.3): tiền khách đưa —
                                      // chỉ cash mới có số; hóa đơn cũ = NULL → in "—";
                                      // transfer/card/e_wallet luôn NULL
  change_amount: number | null;       // v014 BE-038: tiền thối (= đưa − tổng)
  created_at: string;
}
// Ràng buộc: session_id và monthly_pass_id ít nhất 1 cái NOT NULL.
```

- Ghi chú: **không UPDATE/DELETE** từ app (sửa sai = tạo payment điều chỉnh mới + note).
  Báo cáo doanh thu query theo `paid_at`.

---

## 10. Views (đọc trực tiếp qua better-sqlite3 như table)

```ts
export interface ZoneAvailability {
  zone_id: number;
  zone_code: string;
  zone_name: string;
  vehicle_type_allowed: ZoneVehicleAllowed;
  capacity: number;
  is_active: 0 | 1;
  free_spots: number;
  occupied_spots: number;
  maintenance_spots: number;
}
// SELECT * FROM v_zone_availability WHERE is_active = 1  → màn hình Khách + check-in

export interface RevenueDaily {
  day: string;                        // YYYY-MM-DD
  payment_method: PaymentMethod;
  tx_count: number;
  revenue: number;                    // VND
}
// SELECT * FROM v_revenue_daily WHERE day BETWEEN ? AND ? ORDER BY day

export interface SessionsDaily {
  day: string;                        // YYYY-MM-DD (theo check_in_at)
  zone_id: number;
  entries: number;                    // lượt vào
  exits: number;                      // lượt ra (đã check-out)
  still_parked: number;               // còn đang đỗ
}
// SELECT * FROM v_sessions_daily WHERE day BETWEEN ? AND ? ORDER BY day

export interface SpotMapCell {
  spot_id: number;
  zone_id: number;
  zone_code: string;
  spot_number: string;                // vd 'A-01'
  status: SpotStatus;
  occupying_plate: string | null;     // biển số xe đang đỗ (Guest view grid)
  // BE-029 RV04-13: caller guest ẨN DANH (chưa login) → backend trả null
  // (chỉ thấy trạng thái ô); staff/customer đã login giữ nguyên biển số.
}
}
// SELECT * FROM v_spot_map WHERE zone_id = ? ORDER BY spot_number
// → render grid 1 cell/row; poll 30s (spec parking-app.md §g)
```

---

## 11. Ma trận quyền (để @node-developer gắn IPC guard + @frontend-react ẩn/hiện menu)

| Chức năng | admin | staff | guest | customer |
|---|---|---|---|---|
| Cấu hình zones/giá/spots | ✅ | ❌ | ❌ | ❌ |
| Quản lý users | ✅ | ❌ | ❌ | ❌ |
| Check-in / check-out / thu phí | ✅ | ✅ | ❌ | ❌ |
| Bán vé tháng | ✅ | ✅ | ❌ | ❌ (chỉ xem vé của mình — mở rộng sau) |
| Chuyển chủ xe tại quầy (§6.1) | ✅ | ✅ (cần flag `pass_sale`) | ❌ | ❌ |
| Báo cáo doanh thu | ✅ | ❌ (chỉ xem ca mình*) | ❌ | ❌ |
| Xem chỗ trống | ✅ | ✅ | ✅ (read-only) | ✅ (read-only) |
| Tự đăng ký / đăng nhập bằng SĐT | — | — | — | ✅ (mới, §12) |
| Đặt chỗ trước (giữ chỗ trong ngày) | ✅ | ✅ (hủy/xác nhận) | ❌ | ✅ (chỉ chỗ của mình — §13) |

`*` quyết định mở rộng: nếu cần staff xem báo cáo ca mình thì filter `received_by = staff_id`.

**S4 flags per-user** (staff-area.md S4, `users.permissions` NULL = full cũ):
`checkin` ↔ Check-in/out dòng 3; `pass_sale` ↔ Bán vé tháng dòng 4;
`report_self` ↔ Báo cáo ca mình dòng 5 (`*`); `reservation` ↔ Đặt chỗ dòng 8;
`profile_self` ↔ tự sửa SĐT/địa chỉ (S1.4). Admin luôn full (bỏ qua cột).
Thiếu flag → `FORBIDDEN('NO_PERMISSION:<key>')`.
Migration: `./specs/migration-007-permissions.sql` (backup `.bak-007`).

---

## 12. Đăng ký khách hàng (mới từ migration-002, dành cho @node-developer)

```ts
export interface CustomerRegisterInput {
  phone: string;                // SĐT VN 10 số, bắt đầu bằng 0 — app validate, đồng thời làm username
  password: string;             // >= 6 ký tự — app bcrypt.hash(password, 10)
  full_name: string;            // họ tên, >= 1 ký tự
}

export interface CustomerRegisterOutput {
  success: boolean;
  data?: UserDTO;               // role_name = 'customer', phone = username = SĐT
  error?: string;               // 'PHONE_TAKEN' (409) | 'INVALID_PHONE' (400) | ...
}
```

- Luồng DB (1 better-sqlite3 transaction): resolve `role_id` bằng name → `INSERT INTO users
  (username, password_hash, full_name, phone, role_id) VALUES (phone, hash, full_name, phone, id)`.
- Lỗi trùng SĐT: `username` và `phone` đều UNIQUE → bắt `SQLITE_CONSTRAINT_UNIQUE`, trả 409.
- Guard login hiện tại chỉ chặn `guest` → customer đăng nhập bình thường, không sửa login.
- SĐT đụng tài khoản staff/admin (BE-029 RV04-09): lỗi riêng
  `'SĐT này đang gắn với tài khoản nhân viên — vui lòng ra quầy để được hỗ trợ'`
  (thay vì message trùng chung) — tránh vòng lặp đăng ký→login.

---

## 13. `reservations` — đặt chỗ trước (P4 `customer-area.md`, migration-004)

```ts
export interface Reservation {
  id: number;
  code: string;                   // UNIQUE, vd 'R-20261024-0001' (app sinh)
  user_id: number;                // FK → users.id (RESTRICT: giữ lịch sử đối soát)
  vehicle_id: number | null;      // FK → vehicles.id, NULLABLE — đặt trước khi có xe
  license_plate: string;          // biển số gõ tay (app UPPERCASE), đối soát khi chưa link xe
  customer_phone: string;         // snapshot SĐT lúc đặt (pattern monthly_passes)
  zone_id: number;                // FK → parking_zones.id
  spot_id: number | null;         // FK → parking_spots.id, ô auto-pick (NULL = chỉ giữ theo khu)
  date: string;                   // YYYY-MM-DD (= ngày bắt đầu, backend ép = today)
  start_time: string;             // HH:mm, mọi giờ 24/24 (không giới hạn khung)
  end_time: string;               // HH:mm, end <= start = qua đêm (hôm sau), duration 15p–4h
  status: ReservationStatus;      // pending ≡ spec 'held' (đang giữ)
  expires_at: string;             // ISO8601 = giờ kết thúc + 20p (datetime đầy đủ, sweep dùng)
  created_at: string;
  updated_at: string;
}

// IPC customer (mine-only: backend ép user_id = me.id, không nhận từ client)
export interface CustomerReserveInput {
  zone_id: number;
  date: string;                   // backend ép = today (bỏ qua client); end qua đêm tự tràn ngày
  time_from: string;              // HH:mm → start_time (mọi giờ 24/24)
  time_to: string;                // HH:mm → end_time (<= from = qua đêm)
}
export interface CustomerReserveOutput {
  success: boolean;
  data?: Reservation;             // kèm spot giữ + expires_at (= giờ kết thúc + 20p)
  error?: string;                 // 'ZONE_FULL' | 'QUOTA_EXCEEDED' (đã có 2 chỗ) |
                                  // 'INVALID_SLOT' (sai khung/ngoài giờ/quá khứ) | ...
}
// customer:reservations → {rows: Reservation[]} (chỉ của mình, ORDER BY date, start_time)
//   + sweep hết hạn chạy ĐẦU handler (BE-029 RV04-05) — không treo `pending` khi chỉ poll kênh này
// customer:reserve-cancel {code} → chỉ của mình + status 'pending' (spot về 'available')
// customer:ticket-qr {ticket_code?} hoặc {pass_code?} → {QrPayloadOutput} (BE-029 RV04-07 + BE-030:
//   mine-only — ticket: verify vehicles.owner_phone = me.phone; pass: vé mine-only còn hiệu lực →
//   QR của session đang parked dùng vé đó, chưa vào bãi thì báo rõ; ký y hệt staff;
//   FE render QR ở Lịch sử/Vé của tôi)
// Check-in bằng mã: CheckInInput + `reservation_code?` → consume pending → completed
// reservations:today — staff tra giữ chỗ hôm nay (RV-003 H4, BE-027)
export interface ReservationsTodayInput {
  search?: string;                    // match code / biển số / SĐT (LIKE, escape %/_)
  status?: ReservationStatus;         // undefined = tất cả
  limit?: number;                     // default 100, max 200
  offset?: number;                    // default 0
}
export interface ReservationTodayRow extends Reservation {
  zone_code: string | null;
  zone_name: string | null;
  spot_number: string | null;
}
export interface ReservationsTodayOutput {
  rows: ReservationTodayRow[];        // ORDER BY date, start_time
  total: number;
  date: string;                       // YYYY-MM-DD hôm nay (server ép)
}
// reservations:today {ReservationsTodayInput} → {ReservationsTodayOutput}
// (staff + flag `reservation`; sweep hết hạn chạy trước khi đọc; bao gồm mã
// qua đêm từ hôm qua còn hiệu lực hôm nay) — quầy đối soát khi khách quên mã.
// reservations:cancel {code} → {Reservation} (BE-028 NEW-QA1: staff + flag
// `reservation`; hủy BẤT KỲ mã nào, không mine-only; chỉ `pending` được hủy —
// `completed` (đã check-in) → từ chối "đã được sử dụng"; `expired`/`cancelled`
// → từ chối rõ lý do; spot giữ trả về `available`; sweep chạy trước khi hủy)
export interface ReservationsCancelInput {
  code: string;                     // mã R-… bất kỳ (không mine-only)
}
```

- Quan hệ: `reservations N—1 users`; `reservations N—1 vehicles` (nullable, `SET NULL`);
  `reservations N—1 parking_zones` (RESTRICT); `reservations N—1 parking_spots` (nullable, `SET NULL`).
- Luồng status (BE-029: thống nhất `pending → completed`; DB cũ migrate-012
  `specs/migration-012-reservation-active.sql` chuyển `active → completed`;
  CHECK giữ `active` để tương thích ngược): `pending` (giữ chỗ) ──check-in
  bằng mã──▶ `completed` (đã dùng); quá `expires_at` ──sweep──▶ `expired`
  (+ spot → `available`); khách/staff hủy ──▶ `cancelled`.
- Quota (backend, 1 transaction): `SELECT COUNT(*) FROM reservations
  WHERE user_id = ? AND status = 'pending' AND date = ?` ≥ 2 → từ chối
  `QUOTA_EXCEEDED` (dùng `idx_res_user_status_date`). SQLite cấm subquery trong CHECK
  nên không ép quota ở DB.
- Sweep tự hủy (backend — startup + đầu `customer:reservations` + check lúc check-in,
  poll 60s ở tab Đặt chỗ): `UPDATE reservations SET status = 'expired'
  WHERE status = 'pending' AND expires_at < <giờ tường local>` (+ trả spot giữ
  về `available`, dùng `idx_res_status_expires`).
- GIỜ TƯỜNG LOCAL (BE-029 CONTRACT CHUNG — RV04-04/08): mọi giờ đặt/giữ
  (`date`/`start_time`/`end_time`/`expires_at`) là wall-clock quầy, so chuỗi
  `YYYY-MM-DD HH:MM:SS` local ở validate `customer:reserve`, sweep,
  `scheduleReservationReminder`/`scanE2Due`. KHÔNG dùng UTC cho luồng này nữa
  (hàm giờ đã đổi: `customer:reserve`/`sessions:check-in`/`reservations:today`
  dùng `localNowStr()/localTodayStr()`; `sweepExpiredReservations(db, nowLocal?)`
  so param local; E2 giữ `localDateTime()`).
- Quota/sweep/capacity dùng 4 index v004 (`idx_res_user_status_date`,
  `idx_res_zone_date_status`, `idx_res_status_expires`, `idx_res_vehicle`).
  Migration: `./specs/migration-004-reservations.sql` (backup `.bak-004`) +
  `./specs/migration-008-reservations-24h.sql` (v008: 24/24 + qua đêm — bỏ khung
  06–22, `end != start`, duration qua đêm 15p–4h; backup `.bak-008`).

---

## 14. `shifts` + `attendance` — ca làm việc + chấm công/bàn giao (S3 `staff-area.md`, migration-006)

```ts
export interface Shift {
  id: number;
  code: ShiftCode;                  // UNIQUE: 'MORNING' | 'AFTERNOON' | 'NIGHT'
  name: string;                     // 'Ca sáng' | 'Ca chiều' | 'Ca đêm'
  start_time: string;               // 'HH:MM' — ca đêm end < start (= qua ngày)
  end_time: string;                 // 'HH:MM'
  is_active: 0 | 1;                 // tắt = không xếp ca mới, lịch sử giữ nguyên
  created_at: string;
  updated_at: string;
}
// Seed mặc định: MORNING 06:00–14:00 / AFTERNOON 14:00–22:00 / NIGHT 22:00–06:00(+1).
// App resolve shift_id bằng code, không hardcode id (pattern roles/customer §2).

export interface Attendance {
  id: number;
  user_id: number;                  // FK → users.id (RESTRICT: còn chấm công không xóa user)
  shift_id: number;                 // FK → shifts.id (RESTRICT: còn lượt trực không xóa ca)
  work_date: string;                // YYYY-MM-DD = NGÀY BẮT ĐẦU CA (xem quy ước ca đêm)
  check_in_at: string | null;       // ISO8601 thực tế bấm vào (NULL = chưa vào / missing)
  check_out_at: string | null;      // ISO8601 thực tế bấm ra (NULL = đang trực)
  opening_cash: number;             // VND đầu ca, default 0 (prefill từ closing ca trước)
  closing_cash: number | null;      // VND cuối ca (NULL = chưa chốt)
  handover_note: string | null;     // bàn giao, max 500 (app)
  variance_note: string | null;     // v014 BE-038 (P3.3): ghi chú giải trình lệch —
                                    // bắt buộc ≥10 ký tự khi chốt mà variance ≠ 0;
                                    // NULL khi khớp hoặc ca cũ đã chốt thiếu số
  status: AttendanceStatus;         // 'present' (đúng giờ) | 'late' (trễ) | 'missing' (vắng)
  created_at: string;
  updated_at: string;
}
// UNIQUE(user_id, shift_id, work_date): 1 NV 1 ca 1 ngày 1 row.
// Trùng → SQLITE_CONSTRAINT_UNIQUE → app map 'ALREADY_CHECKED_IN'.
// Migration v014: `./specs/migration-014-payment-shift.sql` (backup `.bak-014`)
//   — thêm `payments.tendered_amount/change_amount` + `attendance.variance_note`
//   (idempotent 3 lớp: detect thiếu cột → strip block đã có → catch duplicate
//   column; sau exec `foreign_key_check`).

// Quy ước CA ĐÊM QUA NGÀY (chốt 1 cách — backend + frontend cùng tuân thủ):
// work_date = ngày chứa giờ BẮT ĐẦU ca. VD trực NIGHT 22:00 24/10 → 06:00 25/10
// thì work_date = '2026-10-24'. check_out_at ĐƯỢC sang ngày sau (chỉ ép
// check_out_at > check_in_at). App xác định "ca hiện tại" theo giờ tường:
// 00:00–06:00 → NIGHT của work_date = hôm qua; 06:00–14:00 → MORNING today;
// 14:00–22:00 → AFTERNOON today; 22:00–24:00 → NIGHT today.
// Mọi báo cáo GROUP BY work_date (không GROUP BY date(check_in_at)).

// Đối soát v014 BE-038 (payment-upgrade.md §2 + P3 — backend chốt, FE chỉ render):
// variance = closing_cash − opening_cash − revenue_trong_ca
// (revenue = Σ payments.amount của mình trong kỳ THỰC TẾ [check_in_at, check_out(now)],
//  KHÔNG dùng khung giờ cấu hình ca — chốt bù tính thu đến lúc chốt).
// Khớp = 0 → chốt ngay. Lệch ≠ 0 → BẮT BUỘC variance_note ≥10 ký tự mới chốt.
// Chốt xong KHÓA ca: gọi lại → `ALREADY_CLOSED`; không có luồng mở lại cho staff
// (admin mở lại = P2, chưa làm V1). Ca cũ đã chốt thiếu số → "— (chưa đếm)".

// IPC staff (mine-only: backend ép user_id = me.id, không nhận từ client):
// shifts:list → {rows: Shift[]} (mọi staff xem giờ ca)
// shifts:update {id, name?, start_time?, end_time?, is_active?} — admin-only;
//   validate HH:MM, start ≠ end; end < start chỉ cho ca qua ngày (ghi chú rõ);
//   overlap Warning không chặn (S3.3)
// attendance:check-in {shift_id?, opening_cash?} → ép user_id = me,
//   work_date = ca hiện tại theo quy ước trên; trùng → 'ALREADY_CHECKED_IN';
//   status do backend quyết (present/late theo giờ vào vs start_time + grace app)
//   + bù "Vào ca" (BE-027 M5): admin gửi thêm {staff_id?, work_date quá khứ}
//   → check_in_at = giờ bắt đầu ca ngày bù, status luôn 'late' (ghi nhận trễ),
//   trùng ca/ngày → từ chối (không đè); staff gửi work_date → từ chối.
//   Vào ca cũng chạy sweep giữ chỗ hết hạn (H4: ca ít check-in xe không treo chỗ).
// attendance:check-out {closing_cash (!), handover_note?, variance_note?, staff_id?} → ép me,
//   yêu cầu đã check-in (chưa → 'Bạn chưa vào ca'; chốt 2 lần → 'ALREADY_CLOSED').
//   v014 BE-038 (P3.3/P3.4): closing_cash BẮT BUỘC (thiếu → lỗi field `closing_cash`);
//   lệch ≠ 0 thiếu variance_note ≥10 ký tự → lỗi field `variance_note` (không chốt);
//   UPDATE có điều kiện `check_out_at IS NULL` (double-submit chỉ 1 bên thắng).
//   → {attendance, revenue_in_shift, revenue_by_method {cash, transfer, card, e_wallet},
//      variance} + message chốt kèm breakdown (mặt · CK · thẻ/ví).
// attendance:shift-revenue {attendance_id?, staff_id?} → {attendance_id, cash, transfer,
//   card, e_wallet, total, from, to} — v014 BE-038 (BE-2): nguồn bảng đối soát P3.2 FE;
//   kỳ thực tế [check_in_at, check_out(now)] + ép me; admin xem hộ qua staff_id;
//   attendance_id vắng = ca đang mở gần nhất (rớt xuống ca gần nhất đã chốt).
// attendance:list {from, to, staff_id?} → staff ép me (pattern mine_only);
//   admin lọc staff_id; ORDER BY work_date (dùng idx_att_user_date / idx_att_date)
// attendance:today → row ca hiện tại của me (render nút Vào/Ra + banner "chốt bù"
//   khi work_date hôm qua còn check_out_at IS NULL)
// Chốt bù: cho check_out_at muộn + note, UI gắn badge "Chốt bù" (S3.5).
```

- Quan hệ: `shifts 1—N attendance`; `users 1—N attendance` (RESTRICT cả hai —
  xóa định nghĩa ca/user còn lịch sử bị chặn; tắt ca dùng `is_active = 0`).
- Index v006: `idx_att_user_date(user_id, work_date)` ("Ca của tôi" + today),
  `idx_att_date(work_date)` (báo cáo ngày + banner quên chốt),
  `idx_att_shift_date(shift_id, work_date)` (đối soát theo ca).
  UNIQUE đã có autoindex (chặn trùng + lookup 3 cột).
  Migration: `./specs/migration-006-shifts.sql` (backup `.bak-006`).

---

## 15. Khu vực Quản lý M1–M3 (BE-015, `management-area.md` — admin-only, 0 bảng/cột DB mới)

```ts
// M1 — chi tiết giao dịch (read-only; aggregate dùng lại views §10)
export type TxKind = 'casual' | 'monthly' | 'adjust';
export interface TxListInput {
  from: string; to: string;             // YYYY-MM-DD theo payments.paid_at
  zone_ids?: number[];                  // undefined/rỗng = tất cả
  kind?: TxKind;                        // adjust = note LIKE 'điều chỉnh%'
  payment_method?: PaymentMethod;
  search?: string;                      // ticket/pass code / biển số (LIKE)
  granularity?: 'day' | 'week' | 'month' | 'year'; // accepted; detail luôn trả chi tiết
  limit?: number;                       // default 50, max 200
  offset?: number;
}
export interface TxRow {
  paid_at: string; payment_id: number; kind: TxKind;
  ticket_code: string | null; license_plate: string | null;
  zone_code: string | null; zone_name: string | null;
  received_by_name: string | null; received_by_username: string | null;
  payment_method: PaymentMethod | null; amount: number; note: string | null;
}
export interface TxListOutput {
  rows: TxRow[]; total: number;
  summary: { revenue: number; tx_count: number; avg: number };
}
// reports:transactions {TxListInput} → {rows (paid_at DESC), total, summary}
// Lỗi: 'Ngày bắt đầu phải ≤ ngày kết thúc' | whitelist kind/method/granularity.
// TxRow v009 BE-025: them `discount_reason: string | null` (ly do giam cua
// session, NULL = khong giam) de doi soat ca — KHONG ghi vao payments.note
// (tranh cham kind `adjust` = note LIKE 'dieu chinh%').
// BE-026 L2: search LIKE escape `%`/`_`/`\` + ESCAPE '\\' — tim `%` chi ra
// row chua `%`, khong tra ve toan bo bang.

// M2 — cấu hình (file userData/app-config.json, KHÔNG bảng DB)
export interface ParkingSettings {
  lot_name: string;                     // required 1–100
  address: string | null;               // max 255
  phone: string | null;                 // /^0\d{9}$/
  logo_data_url: string | null;         // PNG/JPG dataURL ≤ 512KB
  fee_grace_minutes: number;            // default 30, int 0–120
  fee_day_threshold_hours: number;      // default 12, int 1–24
  // v014 BE-038 (payment-upgrade.md §1): config VietQR — quầy hiện QR chuyển khoản
  bank_name: string | null;             // tên NH 2–50 ký tự (VD 'Vietcombank')
  bank_bin: string | null;              // mã BIN đúng 6 số (VD VCB '970436')
  bank_account: string | null;          // số TK 6–19 số (strip space/dấu '-')
  bank_owner: string | null;            // chủ TK 2–100 ký tự (uppercase auto)
  vietqr_enabled: boolean;              // default false — true chỉ khi đủ 3 field
                                        // trên, thiếu → chặn `VIETQR_INCOMPLETE`
                                        // ('Nhập đủ mã BIN, số TK, chủ TK trước khi bật VietQR.')
  last_backup_at: string | null;        // BE-026 H6: ISO lan sao luu cuoi
                                        // (tay + auto 03:00, main tu ghi);
                                        // null = chua sao luu lan nao.
                                        // Renderer doc qua app-config:get.
  updated_at: string;
}
// app-config:get void → {ParkingSettings} (lần đầu → defaults)
// app-config:set {patch: Partial<…>} → validate + cross-rule
//   (threshold×60 > grace) + persist → {ParkingSettings}
// Lỗi mang mã: 'INVALID_PHONE' | 'LOGO_TOO_LARGE' | 'INVALID_FEE_RULE'
//   | 'VIETQR_INCOMPLETE' (trong message + errors field-level). Fee preview/check-out đọc hằng số
//   này thay vì hardcode 30p/12h (refactor nội bộ, không đổi IPC cũ).

// M3 — sao lưu / khôi phục file .db (KHÔNG bảng audit_log ở V1)
export interface BackupNowInput { dest_path?: string }  // undefined → save-dialog ở main
export interface BackupNowOutput { path: string; size_bytes: number; backed_up_at: string }
// backup:now → checkpoint WAL (retry DB_BUSY 2s × 3) + copy → {path,…}
//   + ghi last_backup_at (ISO) vao app-config.json (BE-026 H6).
// Auto-job main-process 03:00 hằng ngày, giữ 7 bản parking-YYYYMMDD-HHmm.db
//   + cung ghi last_backup_at (renderer doc qua app-config:get).
export interface RestoreFromFileInput { source_path?: string }  // BE-026 H4 CONTRACT:
  // co path hop le -> main dung thang, KHONG mo dialog; vang path -> open-dialog o main
export interface RestoreFromFileOutput { backup_path: string; restored_at: string; needRestart: true }
// restore:from-file → validate header SQLite + integrity_check + foreign_key_check
//   + bảng bắt buộc + user_version; chặn khi còn xe đỗ (HAS_PARKED_VEHICLES);
//   auto-backup pre-restore-TIMESTAMP.db → chép đè → needRestart (mọi IPC sau
//   đó trả 'khởi động lại app' cho đến khi restart).
// Lỗi: 'NOT_SQLITE' | 'INTEGRITY_FAIL' | 'SCHEMA_MISMATCH' | 'HAS_PARKED_VEHICLES'.
```

---

## 16. PocketBase online — auth trước (BE-016, data sync để P2)

```ts
// URL máy chủ online nằm trong ParkingSettings (§15 M2):
// pb_url: string | null — null = local-only (bỏ qua mọi thử online).
// File cũ thiếu key → default 'https://mqaue7.bot-keep.xyz'.
// app-config:set { patch: { pb_url } } — admin-only, validate http(s) URL.

export type PbMode = 'local-first' | 'online'; // V1 luôn 'local-first'
export interface PbStatus {
  online: boolean;      // ping GET {pb_url}/api/health OK trong 6s
  mode: PbMode;
  pb_url: string;       // '' khi local-only
  latency_ms: number | null;
}
export interface PbTestInput { url?: string }  // override tạm để test, không lưu
export interface PbTestResult { reachable: boolean; pb_url: string; latency_ms: number | null }
// pb:test {PbTestInput} → {PbTestResult} (admin; message Việt đạt/không đạt)
// pb:status void → {PbStatus} (mọi role — render badge offline)
```

- `auth:login` (giữ nguyên signature): **thử PB trước** (username/password →
  PB `users`, login bằng username) → map `role`/`permissions` về `UserDTO` +
  mirror local (offline sau đó login được); rớt mạng/timeout/sai-pass-PB/
  chưa-import/5xx → **fallback SQLite local**; tài khoản bị khóa/sai role trên
  server → lỗi Việt, không fallback. Sai pass cả 2 nơi → `'Sai tài khoản
  hoặc mật khẩu'` (không lộ raw).
- `auth:register` (giữ nguyên signature + thêm message): local trước
  (validate/trùng như §12), rồi best-effort tạo user PB (role `'customer'`
  cố định); PB fail → vẫn thành công local + message "chưa đồng bộ online".
- `ParkingSettings` thêm `pb_url` (xem §15 M2 — cùng validate/set flow).

---

## 17. Vé QR ký HMAC (spec `./specs/qr-anpr.md` §1.2–§1.3, BE-018 V1a — desktop ký/verify, mobile quét)

```ts
// Format QR text: P1.<ticket_code>.<PLATE_NORM>.<IN_TS>.<SIG>
// P1 = version; PLATE_NORM = UPPERCASE bỏ ngoài [A-Z0-9]; IN_TS = epoch phút;
// SIG = base64url(HMAC-SHA256(key, "P1.<ticket>.<plate>.<ts>")) (43 ký tự).
// Key 256-bit sinh 1 lần, lưu app-config.json `qr_hmac_key_b64` (KHÔNG hardcode/log).

// Device lấy key 1 lần sau login (staff) → secure storage, verify offline được.
// Chống dùng lại bằng DB status (completed → ALREADY_USED), không bằng QR.
export interface QrKeyOutput {
  key_b64: string; // base64 key 256-bit
  key_id: number; // V1 luôn 1
}
export interface QrPayloadOutput {
  qr_text: string; // render bằng qr_flutter (ECC M, nền trắng, ≥160dp)
  ticket_code: string;
  license_plate: string; // đã chuẩn hóa trong QR
  check_in_at: string;
}
export type QrVerifyReason =
  | 'INVALID_FORMAT' | 'UNSUPPORTED_VERSION' | 'INVALID_SIGNATURE'
  | 'NOT_FOUND' | 'PLATE_MISMATCH' | 'ALREADY_USED' | 'NO_KEY';
export interface QrVerifyOutput {
  valid: boolean;
  reason?: QrVerifyReason;
  message?: string; // tiếng Việt render trực tiếp (inline banner)
  session?: ParkingSession;
  fee_preview?: FeePreview | null; // valid + parked → kèm preview phí
}
// auth:qr-key void → {QrKeyOutput} (staff — đã login mới gọi được)
// tickets:qr-payload {ticket_code} → {QrPayloadOutput} (staff+checkin — backend ký)
// customer:ticket-qr {ticket_code?} hoặc {pass_code?} → {QrPayloadOutput} (BE-029 RV04-07 + BE-030 —
//   customer mine-only qua owner_phone, ký y hệt staff; FE render QR ở Lịch sử/Vé của tôi)
// tickets:verify-qr {qr_text} → {QrVerifyOutput} (staff+checkin — SIG + status + preview)
// sessions:check-out CheckInInput thêm `qr_payload?` optional (verify → resolve
// ticket_code → chạy transaction cũ; lệch với ticket_code tay → lỗi)
```

---

## 18. Thông báo desktop V1 (spec `./specs/notifications.md`, BE-021 — Electron main, KHÔNG FCM)

```ts
// Local scheduler trong main (rebuild timer từ SQLite mỗi launch, không lưu lịch vào DB).
// Toast click → focus window + gửi event `notify:deep-link` (preload KHÔNG đụng —
// frontend tự `ipcRenderer.on('notify:deep-link', (_, link: NotifyDeepLink) => ...)`).
export type NotifyEvent = 'E1' | 'E2' | 'E3' | 'E4';
export type NotifyTab = 'passes' | 'reservations' | 'map' | 'attendance';
export interface NotifyDeepLink {
  event: NotifyEvent;
  tab: NotifyTab;
  pass_code?: string; // E1: highlight row vé (tab Vé tháng)
  code?: string; // E2: focus card mã R-… (tab Đặt chỗ)
  zone_code?: string; // E3: preselect zone còn chỗ (Sơ đồ)
  attendance_id?: number; // E4: focus card ca + badge "Chốt bù" (Chấm công)
}
export const NOTIFY_DEEP_LINK_CHANNEL = 'notify:deep-link';
export type NotifyFireMode = 'toast' | 'silent' | 'deferred' | 'skipped-quiet';
export interface NotifyFireItem { event: NotifyEvent; title: string; entity: string; mode: NotifyFireMode }
export interface NotifyTestInput { sample?: NotifyEvent } // bắn Toast mẫu để QA click thử
export interface NotifyTestOutput { quiet: boolean; fired: NotifyFireItem[]; deferred: NotifyFireItem[] }
// notify:test {sample?} → {NotifyTestOutput} (guard none + yêu cầu login)
```

| Sự kiện | Điều kiện | Copy VN | Deep-link | Chống spam |
|---|---|---|---|---|
| E1 vé sắp hết | `active`, `days_left == 3` (mọi giờ) / `== 0` (từ 07:00), đúng vé của customer đang login | D-3 Warning / D-0 Danger (§1.2, giá = `pass.price` vi-VN ₫) | tab Vé tháng + `pass_code` (≥2 vé → 1 summary) | tối đa 2/vé (state `notify-state.json` cạnh DB); gia hạn → `suppressPassReminders` hủy mã cũ |
| E2 giữ chỗ | `pending`, `start − 20p` (đặt muộn → 30s sau giữ); verify chính chủ lúc bắn | `Sắp tới giờ giữ chỗ` + 2 mốc giờ (§2.2) | tab Đặt chỗ + `code` | 1/reservation; quá hạn không push thêm; quiet → **silent bypass** |
| E3 bãi đầy | `v_zone_availability.free_spots == 0` (poll 60s, toast quầy staff) | `Khu {code} vừa đầy — chuyển sang khu {gợi ý}` | Sơ đồ + `zone_code` gợi ý | cooldown 15p/zone; hồi chỗ → tự gỡ (không push "đã có chỗ") |
| E4 ca chưa chốt | `check_out_at IS NULL`, `now ≥ end + 30p` (ca đêm end 06:00 → 06:30 bình thường) | `Bạn chưa chốt ca {sáng/chiều/đêm}` (§4.2) | Chấm công + `attendance_id` | 1/ca; kéo qua 22:00 → hoãn 06:05 |

- Quiet-hours 22:00–06:00: E1 hoãn 06:05, E2 silent bypass, E3 n/a (in-app), E4 ca đêm cho phép.
- Check bù lúc mở app: rebuild timer E2/E4 từ SQLite + bắn bù 1 lần (E2 quá fire-time nhưng còn hạn → bắn ngay).
- Renderer TODO: đăng ký `notify:deep-link`, mở đúng tab + highlight row; banner fallback khi user tắt thông báo OS (§5.2); xin quyền theo rationale §5.1 (desktop: `Settings → System → Notifications`).
- IPC cũ KHÔNG đổi: hooks schedule/cancel nằm trong `customer:reserve(-cancel)`, `sessions:check-in` (consume mã), `attendance:check-in/out`, `passes:renew` — mọi lỗi scheduler đều try/catch, không phá kết quả nghiệp vụ.

---

## 19. Cầu vé mobile 1 chiều (BE-040 demo + BE-047 REAL-CONTRACT v2, nối RV04/MO-031)

Khách đăng ký vé trên mobile (DB local trên điện thoại) → quầy desktop không
thấy vì khác DB. Server PocketBase ĐÃ có collection `monthly_passes` — **LIST
thật 2026-12-05 xác nhận `status` CÓ `pending`** (xem `pb-sync-plan.md` §1 #6).
Cầu: mobile POST vé pending lên server, desktop đọc + nhập 1 vé về local rồi
duyệt theo luồng cũ. KHÔNG sync 2 chiều full (để P2).

### 19.1. Trạng thái chờ duyệt (REAL-CONTRACT v2)

Enum server thật (`specs/pb-server-map.json` + LIST live):

```text
status: active / expired / suspended / cancelled / pending   ← CÓ 'pending'
```

Quy ước hàng chờ (BE-047):

```text
MỚI: status = "pending" (+ parking_lot) — customer/vehicle là id thật,
     desktop expand `customer,vehicle` lấy full_name/phone + plate.
CŨ (fallback legacy BE-040): status = "suspended" + payment_status = "unpaid"
     + note mở đầu '[PENDING_REVIEW] ...' — parse tên/SĐT từ note như trước.
```

Desktop lọc cả 2 nhánh (OR) + `parking_lot` khi đã cấu hình bãi:

```text
(status = "pending" || (status = "suspended" && payment_status = "unpaid"
  && note ~ "[PENDING_REVIEW]")) && parking_lot = "<id>"
```

Vé `active`/`paid` ngoài luồng (VD duyệt tay trên server) KHÔNG hiện ở hàng chờ.

### 19.2. IPC desktop mới (guard staff + `pass_sale`, như `passes:list/confirm`)

```ts
// Đọc hàng chờ từ server (map MonthlyPass-like, field thiếu → null).
'passes:pending-remote': {
  input: { limit?: number }; // default 50, max 100
  output: IpcResult<{
    rows: RemotePendingPass[]; // sort server created desc
    lot_filter_applied: boolean; // false = chưa cấu hình bãi → hiện mọi bãi (demo)
  }>;
}
// Nhập 1 vé server về local thành `pending` → duyệt/hoàn tiền bằng
// passes:confirm / passes:cancel như vé khách đăng ký trên desktop.
'passes:import-remote': {
  input: { server_id: string }; // id record PocketBase
  output: IpcResult<MonthlyPass>; // status 'pending', zone NULL (= mọi khu)
}
```

`RemotePendingPass` (đủ để quầy đối soát trước khi nhập; `null` = server thiếu field):

```ts
export interface RemotePendingPass {
  server_id: string;
  server_customer_id: string | null; // BE-047: id relation customer* (đối soát; null = legacy)
  server_vehicle_id: string | null;  // BE-047: id relation vehicle* (đối soát; null = legacy)
  license_plate: string | null;      // UPPERCASE, strip space
  vehicle_type_raw: string | null;   // enum server gốc (top-level hoặc vehicle expand)
  vehicle_type: VehicleType | null;  // null = desktop chưa hỗ trợ (chỉ car/motorbike)
  customer_name: string | null;      // BE-047: expand customer.full_name (fallback parse note legacy)
  customer_phone: string | null;     // BE-047: expand customer.phone (fallback parse note legacy)
  mobile_code: string | null;        // code= trong note (mã mobile-local, chỉ hiển thị)
  package_months: 1 | 3 | 6 | 12 | null; // months= trong note (fallback pass_type)
  zone_id: null;                     // server passes KHÔNG có field zone → luôn null
  start_date: string | null; end_date: string | null; // YYYY-MM-DD
  price: number | null;              // VND — giữ nguyên khi import (không tính lại)
  payment_method_raw: string | null;
  payment_method: PaymentMethod | null; // cash→cash, bank_transfer/vietqr→transfer,
                                       // momo→e_wallet (null → default 'cash')
  pass_type: string | null;          // monthly/quarterly/yearly (tham khảo)
  note: string | null; server_created: string | null;
  importable: boolean;               // false = hiện nhưng chặn import
  import_block_reason: string | null;// lý do chặn (tiếng Việt, hiện trực tiếp)
  already_imported: boolean;         // true = đã nhập về local trước đó
}
```

Luật `import-remote` (trong transaction + `runWithCodeRetry` như H5):

1. `server_id` rỗng → từ chối. Đã nhập cùng phiên app (registry memory) → trả
   vé local cũ + message, không đẻ vé thứ hai.
2. Fetch `getOne(server_id, {expand: 'customer,vehicle'})` (timeout 8s): 401 → "Phiên online hết hạn — đăng
   nhập lại"; 403 → nhờ system_admin mở rule list; 404 → bảng chưa có; rớt
   mạng/timeout → message mạng. Vé không còn ở trạng thái chờ duyệt (pending
   mới / legacy suspended+unpaid+marker) → từ chối ("không ở trạng thái chờ duyệt").
3. Desktop đã cấu hình `parking_lot` mà `record.parking_lot` khác → chặn
   (tránh nhập nhầm bãi). Chưa cấu hình → bỏ qua (demo).
4. Trùng local: biển số + kỳ hạn giao nhau với vé `pending`/`active` → chặn
   (cùng luật chống chồng H6) — quầy duyệt vé local có sẵn.
5. `vehicle_type` ngoài car/motorbike (VD bicycle/e_bike/truck) → chặn (local
   `vehicles` CHECK chỉ nhận 2 loại). Ngày/giá server sai → chặn.
6. Upsert vehicle tối thiểu + đối soát chủ (BE-047): tên/SĐT từ expand (field
   thật, parse note chỉ còn fallback legacy). Xe local đã có → GIỮ (không đè);
   SĐT quầy khác SĐT mobile → message gợi ý đối soát giấy tờ + dùng
   `vehicles:transfer-owner` (BE-041) khi xác minh đúng chủ mới (vé vẫn nhập
   để duyệt). Xe mới → tạo `owner_name/phone` từ mobile (rỗng → "Khách mobile"/"").
   INSERT vé `pending`, `zone_id = NULL`, `price` = giá mobile, `created_by` =
   staff nhập. Link serverId↔localId giữ **memory** (KHÔNG cột DB mới —
   restart mất nhưng luật trùng plate ở bước 4 vẫn chặn nhập trùng lần 2).

### 19.3. CONTRACT cho mobile (flutter làm sau — tên field ĐÚNG schema server)

Mobile khi khách đăng ký pending PHẢI POST lên `monthly_passes` đủ field sau
(`*` = server bắt buộc; sai tên field → server 400, desktop không bao giờ thấy):

| Field server | Giá trị mobile gửi | Ghi chú |
|---|---|---|
| `parking_lot*` | id bãi do system_admin cấp | desktop lọc theo đúng id này (+ expand khi đọc) |
| `customer*` | id customer đã login online | BẮT BUỘC (REAL-CONTRACT v2); profile có `user` link + `phone=auth.phone` |
| `vehicle*` | id vehicle đã tạo trước | BẮT BUỘC (REAL-CONTRACT v2) — tạo `vehicles` trước: `license_plate*` + `parking_lot*` + `vehicle_type*` rồi gắn id |
| `license_plate*` | biển số UPPERCASE, strip space | desktop `normalizePlate` lại |
| `vehicle_type*` | `motorbike` hoặc `car` | KHÔNG gửi bicycle/e_bike/truck (desktop chặn import — local CHECK chỉ 2 loại) |
| `price*` | VND integer ≥ 0 (công thức như quầy) | desktop giữ nguyên, không tính lại |
| `start_date*` / `end_date*` | `YYYY-MM-DD`, `end > start` | nên cùng quy tắc desktop: `[today, today+60]` |
| `status` | **`'pending'`** | REAL-CONTRACT v2 (server đã có pending — LIST live 2026-12-05) |
| `payment_status` | **`'unpaid'`** | cặp với pending = "chờ duyệt" |
| `payment_method` | `cash` / `vietqr` / `bank_transfer` / `momo` | ý định thanh toán (tham khảo) |
| `pass_type` | `monthly` / `quarterly` / `yearly` | tương ứng gói 1/3/12 tháng |
| `note` | **`'[PENDING_REVIEW] code=<mã mobile>; <tự do>'`** (+ giữ `months=` khi có) | Giữ prefix để tương thích desktop cũ + đối chiếu mã mobile; tên/SĐT LẤY TỪ customer expand (không còn parse note) |
| `created_by` | không gửi (server tự gán theo auth) | — |

Giới hạn demo (đã chốt, cập nhật BE-047):

- Xe chưa có trên server: mobile tạo `vehicles` trước rồi gắn `vehicle*`
  (quy ước BE-040 "bỏ qua" đã lỗi thời — server bắt buộc).
- Vé giới hạn khu trên mobile: server passes KHÔNG có field zone → nhập về
  luôn thành `zone NULL` (= mọi khu); quầy đối soát phạm vi bằng miệng.
- Tên/SĐT/pass_code mobile: sống trong `customers` + expand (field thật);
  `note` chỉ còn mã mobile + tự do (parse best-effort giữ cho legacy).
- 1 chiều: duyệt/từ chối chỉ đổi DB local quầy, KHÔNG viết ngược lên server
  (P2 mới sync trạng thái + thanh toán online).
- Đọc desktop yêu cầu auth staff có lot (listRule staff ✓).

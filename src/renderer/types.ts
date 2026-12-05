// Shared domain types — copied verbatim from ./api-contract.md §1–10.
// Frontend MUST NOT invent new field names; backend owns the schema.

export type RoleName = 'admin' | 'staff' | 'guest' | 'customer';
export type VehicleType = 'car' | 'motorbike';
export type ZoneVehicleAllowed = 'car' | 'motorbike' | 'both';
export type SpotStatus = 'available' | 'occupied' | 'reserved' | 'maintenance';
export type SessionStatus = 'parked' | 'completed' | 'cancelled';
export type PassStatus = 'pending' | 'active' | 'expired' | 'cancelled' | 'suspended';
export type ReservationStatus = 'pending' | 'active' | 'completed' | 'cancelled' | 'expired';
export type PaymentMethod = 'cash' | 'transfer' | 'card' | 'e_wallet';

export interface Role {
  id: number;
  name: RoleName;
  description: string;
  created_at: string;
}

export interface UserDTO {
  id: number;
  username: string;
  full_name: string;
  phone: string | null; // v002: customer bắt buộc (= username = SĐT); staff/admin cũ NULL được
  address: string | null; // v005 S1: địa chỉ, optional, max 255
  start_date: string | null; // v005 S1: ngày vào làm 'YYYY-MM-DD', optional, <= today
  notes?: string | null; // v005 S1: ghi chú nội bộ, optional, max 500 — ADMIN-ONLY
  permissions: string | null; // v007 S4: raw JSON 5 flags, NULL = full staff cũ (DB truth)
  perms: StaffPermissions; // v007 S4: resolved map (admin → full; NULL/lỗi → defaults)
  // Frontend ẩn menu/hành động theo `perms`, KHÔNG parse `permissions` lại.
  role_id: number;
  is_active: 0 | 1;
  created_at: string;
  updated_at: string;
  role_name: RoleName;
}

// ---- Staff area S4 phân quyền (spec staff-area.md S4.1, migration-007) ----
// Canonical 5 keys, giá trị 0|1. Partial JSON thiếu key = default 1;
// key lạ → bỏ qua; admin → luôn full (bỏ qua cột).

export type StaffPermissionKey = 'checkin' | 'pass_sale' | 'report_self' | 'profile_self' | 'reservation';

export interface StaffPermissions {
  checkin: 0 | 1; // check-in/out + thu phí (mặc định 1)
  pass_sale: 0 | 1; // bán/gia hạn vé tháng (mặc định 1)
  report_self: 0 | 1; // báo cáo + hiệu suất ca mình (mặc định 1)
  profile_self: 0 | 1; // tự sửa SĐT/địa chỉ của mình (mặc định 1)
  reservation: 0 | 1; // xác nhận/hủy đặt chỗ (mặc định 1)
}

export const STAFF_DEFAULTS: StaffPermissions = {
  checkin: 1,
  pass_sale: 1,
  report_self: 1,
  profile_self: 1,
  reservation: 1,
};

// Input gán quyền (users:update, admin-only): từng key nhận 0|1|boolean;
// string JSON cũng được (backend parse + whitelist như object).
export type StaffPermissionsInput = Partial<Record<StaffPermissionKey, 0 | 1 | boolean>>;

// Hồ sơ staff tự xem (users:profile GET — KHÔNG có notes, staff-area.md S1.3/S1.4).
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

// users:profile:update — staff chỉ được tự sửa { phone?, address? } (S1.4).
export interface StaffProfileUpdateInput {
  phone?: string | null;
  address?: string | null;
}

export interface ParkingZone {
  id: number;
  code: string;
  name: string;
  vehicle_type_allowed: ZoneVehicleAllowed;
  capacity: number;
  price_per_hour: number;
  price_per_day: number;
  is_active: 0 | 1;
  created_at: string;
  updated_at: string;
}

export interface ParkingSpot {
  id: number;
  zone_id: number;
  spot_number: string;
  status: SpotStatus;
  created_at: string;
  updated_at: string;
}

export interface Vehicle {
  id: number;
  license_plate: string;
  vehicle_type: VehicleType;
  owner_name: string;
  owner_phone: string;
  created_at: string;
  updated_at: string;
}

export interface MonthlyPass {
  id: number;
  pass_code: string;
  vehicle_id: number;
  zone_id: number | null;
  customer_name: string;
  customer_phone: string;
  start_date: string;
  end_date: string;
  price: number;
  status: PassStatus;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  // FE-034 M4: lý do hủy/từ chối (BE-027 persist `cancel_reason`; backend cũ
  // thiếu field → undefined → UI ẩn dòng lý do, không crash).
  cancel_reason?: string | null;
}

export interface ParkingSession {
  id: number;
  ticket_code: string;
  vehicle_id: number;
  spot_id: number | null;
  zone_id: number;
  monthly_pass_id: number | null;
  check_in_at: string;
  check_out_at: string | null;
  status: SessionStatus;
  hourly_rate_applied: number;
  daily_rate_applied: number;
  total_fee: number | null;
  discount_amount: number;
  // v009 BE-025 (nối FE-030 C4): lý do giảm giá, NULL = không giảm (mirror src/shared/types.ts).
  discount_reason?: string | null;
  created_by: number | null;
  closed_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface CheckInInput {
  license_plate: string;
  vehicle_type: VehicleType;
  zone_id: number;
  spot_id?: number;
  owner_name?: string;
  owner_phone?: string;
  reservation_code?: string; // P4 (BE-011): mã giữ chỗ R-… — consume pending → completed
}

export interface CheckOutInput {
  ticket_code: string;
  discount_amount?: number;
  // v009 BE-025 (nối FE-030 C4): giảm >0 bắt buộc non-empty ≤200 (validate ở app).
  discount_reason?: string;
  payment_method: PaymentMethod;
  // BE-038 (P2.3): tiền khách đưa (VND, cash only, optional — rỗng = đúng số
  // tiền). Non-cash gửi kèm cũng bị bỏ qua. Thiếu so với tổng → lỗi.
  amount_given?: number | null;
}

export interface Payment {
  id: number;
  session_id: number | null;
  monthly_pass_id: number | null;
  amount: number;
  payment_method: PaymentMethod;
  paid_at: string;
  received_by: number | null;
  note: string;
  // BE-038 (P2.3): tiền khách đưa / tiền thối — chỉ cash mới có số (nullable,
  // hóa đơn cũ = null → in "—"); transfer/card/e_wallet luôn null.
  tendered_amount: number | null;
  change_amount: number | null;
  created_at: string;
}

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

export interface RevenueDaily {
  day: string;
  payment_method: PaymentMethod;
  tx_count: number;
  revenue: number;
}

export interface SessionsDaily {
  day: string;
  zone_id: number;
  entries: number;
  exits: number;
  still_parked: number;
}

export interface SpotMapCell {
  spot_id: number;
  zone_id: number;
  zone_code: string;
  spot_number: string;
  status: SpotStatus;
  occupying_plate: string | null;
}

// Server fee receipt (sessions:preview-fee) — source of truth at checkout.
// Renderer lib/fee.ts stays as instant fallback while this loads.
export interface FeePreview {
  ticket_code: string;
  check_in_at: string;
  check_out_at: string;
  minutes: number;
  billed_hours: number;
  applied_daily_rate: boolean;
  day_count: number;
  hourly_rate: number;
  daily_rate: number;
  gross_fee: number;
  discount_amount: number;
  total_fee: number;
  uses_monthly_pass: boolean;
  pass_code: string | null;
  // BE-038 (P1/P2, option B — BE build): payload EMVCo VietQR build sẵn từ
  // config server (bank_bin/bank_account + total_fee + ticket_code). null khi:
  // vietqr tắt/chưa đủ config, amount = 0 (miễn phí), hoặc build lỗi.
  // FE chỉ render QR, KHÔNG nhúng logic EMVCo.
  qr_payload: string | null;
}

// Staff-safe dashboard bundle (reports:dashboard) — no admin guard.
export interface DashboardSummary {
  availability: ZoneAvailability[];
  active_sessions: number;
  revenue_today: number;
  passes_expiring_soon: MonthlyPass[];
}

// UI-joined view models (derived only — never sent to IPC)
export interface SessionRow extends ParkingSession {
  license_plate: string;
  zone_code: string;
  zone_name: string;
}

export interface PassRow extends MonthlyPass {
  license_plate: string;
  zone_code: string | null;
}

// Activity log (màn "Nhật ký") — mirrors src/shared/types.ts (single source
// of truth). Frontend MUST NOT invent new field names; backend owns the schema.
export type ActivityAction = 'check_in' | 'check_out' | 'pass_sale';

export interface ActivityListInput {
  staff_id?: number;
  from?: string;
  to?: string;
  action?: ActivityAction;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface ActivityRow {
  at: string;
  user_id: number | null;
  username: string | null;
  full_name: string | null;
  action: ActivityAction;
  ticket_code: string | null;
  license_plate: string | null;
  zone_code: string | null;
  zone_name: string | null;
  amount: number | null;
  is_monthly_session?: 0 | 1;
  payment_method?: PaymentMethod | null;
  note?: string | null;
}

export interface ActivityListOutput {
  rows: ActivityRow[];
  total: number;
}

// Customer area P2 (spec ./specs/customer-area.md §P2.2) — mirrors
// src/shared/types.ts (single source of truth). Frontend MUST NOT invent
// new field names; backend owns the schema.
export interface CustomerVehicle extends Vehicle {
  session_count: number; // tổng lượt gửi (parked + completed)
  total_spent: number; // SUM(total_fee) các session completed (VND)
  is_parked: 0 | 1; // 1 = đang có session 'parked'
}

export interface CustomerVehiclesOutput {
  vehicles: CustomerVehicle[];
  total_spent: number; // tổng VND mọi xe của mình (cho chip tổng tiền)
}

export interface CustomerSessionsInput {
  from?: string; // YYYY-MM-DD (inclusive, theo check_in_at)
  to?: string; // YYYY-MM-DD (inclusive)
  search?: string; // match ticket_code / license_plate (LIKE, uppercase)
  limit?: number; // default 20, max 100
  offset?: number; // default 0
}

export interface CustomerSessionRow {
  ticket_code: string;
  license_plate: string;
  zone_code: string | null;
  zone_name: string | null;
  check_in_at: string;
  check_out_at: string | null;
  total_fee: number | null;
  monthly_pass_id: number | null;
  is_monthly: 0 | 1; // có vé tháng lúc check-in → UI render "Vé tháng (0₫)"
  payment_method: PaymentMethod | null; // payment mới nhất của session (tooltip)
}

export interface CustomerSessionsOutput {
  rows: CustomerSessionRow[];
  total: number; // COUNT cùng filter (cho pagination)
  total_spent: number; // SUM(total_fee completed) cùng filter (footer "Tổng cộng")
}

// Customer area P3 (spec ./specs/customer-area.md §P3.2, nối BE-009) — mirrors
// src/shared/types.ts. Đăng ký trước — trả tiền tại quầy. Vé mới luôn 'pending'.
export interface CustomerPassRequestInput {
  vehicle_id: number; // xe của chính mình (backend verify owner_phone = me.phone)
  zone_id?: number | null; // null/undefined = mọi zone
  package_months: 1 | 3 | 6 | 12; // gói 1/3/6/12 tháng (giá = công thức staff, 12T −10%)
  start_date?: string; // YYYY-MM-DD, default hôm nay
}

export interface PassConfirmInput {
  pass_code: string;
  action: 'approve' | 'reject'; // approve: pending → active + thu tiền; reject: pending → cancelled
  payment_method?: PaymentMethod; // approve: default 'cash'
  reason?: string; // reject: echo vào message, KHÔNG persist (quy ước passes:cancel)
}

export interface PassConfirmOutput {
  pass: MonthlyPass;
  payment: Payment | null; // approve → payment thu tại quầy; reject → null
}

// ---- Cầu vé mobile 1 chiều (BE-040, FE-046) — mirrors src/shared/types.ts.
// Server PocketBase passes KHÔNG có status 'pending' (enum active/expired/
// suspended/cancelled) và thiếu pass_code/customer_name/customer_phone/zone —
// mobile POST suspended+unpaid+note marker, desktop map về shape dưới
// (field server thiếu → null). Import về local thành `pending` rồi duyệt theo
// luồng cũ (`passes:confirm`).
export interface RemotePendingPass {
  server_id: string; // id record PocketBase (dùng cho import-remote)
  license_plate: string | null; // UPPERCASE, strip space (null = thiếu)
  vehicle_type_raw: string | null; // enum server gốc
  vehicle_type: VehicleType | null; // map local (null = desktop chưa hỗ trợ)
  customer_name: string | null; // parse từ note (server không có cột)
  customer_phone: string | null; // parse từ note (server không có cột)
  mobile_code: string | null; // code= trong note (mã mobile-local, chỉ hiển thị)
  package_months: 1 | 3 | 6 | 12 | null; // months= trong note (fallback pass_type)
  zone_id: null; // server passes không có field zone → luôn null (= mọi khu)
  start_date: string | null; // YYYY-MM-DD
  end_date: string | null; // YYYY-MM-DD
  price: number | null; // VND (giữ nguyên giá mobile khi import)
  payment_method_raw: string | null; // enum server gốc
  payment_method: PaymentMethod | null; // map local (null → default 'cash')
  pass_type: string | null; // monthly/quarterly/yearly (tham khảo)
  note: string | null; // note gốc server
  server_created: string | null;
  importable: boolean; // false = hiện cho quầy thấy nhưng chặn import
  import_block_reason: string | null; // lý do chặn (tiếng Việt)
  already_imported: boolean; // true = vé này đã nhập về local trước đó
}

export interface PassesPendingRemoteOutput {
  rows: RemotePendingPass[]; // sort server created desc
  lot_filter_applied: boolean; // false = desktop chưa cấu hình bãi → hiện mọi bãi (demo)
}

export interface PassesImportRemoteInput {
  server_id: string; // id record PocketBase từ pending-remote
}

// Staff area S3 (spec ./specs/staff-area.md §S3, nối BE-013) — mirrors
// src/shared/types.ts. Ca + chấm công/bàn giao. Quy ước ca đêm:
// work_date = NGÀY BẮT ĐẦU CA; đối soát lệch chỉ Warning, không chặn.
export type ShiftCode = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export type AttendanceStatus = 'present' | 'late' | 'missing';

export interface Shift {
  id: number;
  code: ShiftCode;
  name: string; // 'Ca sáng' | 'Ca chiều' | 'Ca đêm'
  start_time: string; // 'HH:MM' — ca đêm end < start (= qua ngày)
  end_time: string; // 'HH:MM'
  is_active: 0 | 1; // tắt = không xếp ca mới, lịch sử giữ nguyên
  created_at: string;
  updated_at: string;
}

export interface Attendance {
  id: number;
  user_id: number;
  shift_id: number;
  work_date: string; // YYYY-MM-DD = NGÀY BẮT ĐẦU CA
  check_in_at: string | null;
  check_out_at: string | null; // NULL = đang trực
  opening_cash: number; // VND đầu ca
  closing_cash: number | null; // NULL = chưa chốt
  handover_note: string | null;
  // BE-038 (P3.3): ghi chú giải trình chênh lệch — bắt buộc (≥10 ký tự) khi
  // chốt mà variance ≠ 0; NULL khi khớp hoặc ca cũ đã chốt thiếu số.
  variance_note: string | null;
  status: AttendanceStatus;
  created_at: string;
  updated_at: string;
}

// Row chấm công kèm thông tin ca + NV (table "Ca của tôi" / admin filter).
export interface AttendanceRow extends Attendance {
  shift_code: ShiftCode;
  shift_name: string;
  shift_start: string;
  shift_end: string;
  username: string | null;
  full_name: string | null;
}

// attendance:check-in — staff ép user_id = me (KHÔNG gửi staff_id từ UI;
// chỉ admin chấm hộ mới gửi, backend verify — UI này không có luồng chấm hộ).
export interface AttendanceCheckInInput {
  shift_code?: ShiftCode;
  shift_id?: number;
  opening_cash?: number; // VND >= 0, default 0 (= két rỗng)
  staff_id?: number; // admin-only — renderer KHÔNG gửi
  // FE-034 M5: ngày bù ca (admin-only, BE-027 `attendance:check-in` nhận
  // `work_date` — backend cũ bỏ qua field lạ, không crash).
  work_date?: string; // YYYY-MM-DD, admin bù ca quên hôm trước
}

// attendance:check-out — chốt ca đang mở gần nhất (kể cả "chốt bù" ca hôm
// qua còn treo). BE-038 (P3.3): closing_cash BẮT BUỘC (thiếu → lỗi);
// lệch ≠ 0 bắt buộc variance_note ≥10 ký tự. Chốt xong KHÓA ca (ALREADY_CLOSED).
export interface AttendanceCheckOutInput {
  closing_cash?: number | null;
  handover_note?: string | null; // max 500, trim, rỗng → NULL
  // BE-038 (P3.3): bắt buộc ≥10 ký tự khi lệch ≠ 0.
  variance_note?: string | null;
  staff_id?: number; // admin-only — renderer KHÔNG gửi
}

export interface AttendanceListInput {
  from?: string; // YYYY-MM-DD (inclusive, theo work_date)
  to?: string; // YYYY-MM-DD (inclusive)
  staff_id?: number; // admin lọc 1 NV; staff gọi: backend force = me.id
  limit?: number; // default 50, max 200
  offset?: number; // default 0
}

export interface AttendanceListOutput {
  rows: AttendanceRow[];
  total: number;
}

export interface AttendanceCheckOutOutput {
  attendance: Attendance;
  revenue_in_shift: number;
  // BE-038 (P3.2): breakdown theo phương thức — nguồn bảng đối soát FE.
  revenue_by_method: { cash: number; transfer: number; card: number; e_wallet: number };
  variance: number | null; // closing - opening - revenue; NULL khi chưa nhập closing
}

// BE-038 (P3.2, BE-2): đối soát thu trong ca — nguồn bảng P3.2 FE.
// Kỳ tính: paid_at BETWEEN check_in_at AND check_out (hoặc now khi đang trực)
// + received_by = me (chỉ thu của NV chốt, không gom cả quầy).
export interface ShiftRevenueInput {
  attendance_id?: number; // undefined = ca đang mở gần nhất của mình
  staff_id?: number; // admin-only — renderer KHÔNG gửi
}

export interface ShiftRevenueOutput {
  attendance_id: number;
  cash: number; // Σ cash
  transfer: number; // Σ transfer (đã gồm VietQR — VietQR chỉ là cách hiện QR của transfer)
  card: number; // Σ card
  e_wallet: number; // Σ e_wallet
  total: number; // Σ tất cả
  from: string; // check_in_at (kỳ bắt đầu)
  to: string; // check_out_at hoặc now (kỳ kết thúc)
}

export interface AttendanceTodayOutput {
  shift: Shift; // ca hiện tại theo giờ tường
  work_date: string; // work_date của ca hiện tại (quy ước ca đêm)
  attendance: Attendance | null; // row ca hiện tại của mình (NULL = chưa vào ca)
  pending_close: Attendance | null; // row treo cũ nhất (banner "chốt bù")
}

// shifts:update — admin-only config giờ ca. overlap Warning không chặn (S3.3).
export interface ShiftUpdateInput {
  id: number;
  name?: string;
  start_time?: string; // 'HH:mm'
  end_time?: string; // 'HH:mm' (end < start = ca qua ngày)
  is_active?: 0 | 1;
}
// Customer area P4 (spec ./specs/customer-area.md §P4, nối BE-011/BE-019) — mirrors
// src/shared/types.ts. Đặt 24/24, end <= start = qua đêm (sang hôm sau).
// pending (≡ spec 'held') ──check-in bằng mã──▶ completed (≡ used);
// quá expires_at ──sweep──▶ expired; khách hủy ──▶ cancelled.
export interface Reservation {
  id: number;
  code: string; // UNIQUE, vd 'R-20261024-0001'
  user_id: number;
  vehicle_id: number | null;
  license_plate: string;
  customer_phone: string;
  zone_id: number;
  spot_id: number | null;
  date: string; // YYYY-MM-DD (= today ở V1 = ngày bắt đầu)
  start_time: string; // HH:mm, mọi giờ 24/24
  end_time: string; // HH:mm, end <= start = qua đêm; duration 15p–4h
  status: ReservationStatus; // pending ≡ đang giữ
  expires_at: string; // ISO8601 = giờ kết thúc + 20p (tràn ngày khi qua đêm)
  created_at: string;
  updated_at: string;
}

export interface CustomerReserveInput {
  zone_id: number;
  license_plate: string;
  vehicle_type?: VehicleType;
  date?: string;
  start_time?: string; // HH:mm (alias time_from)
  end_time?: string; // HH:mm (alias time_to)
  time_from?: string;
  time_to?: string;
}

export interface CustomerReservationsInput {
  status?: ReservationStatus;
  limit?: number;
  offset?: number;
}

export interface CustomerReservationRow extends Reservation {
  zone_code: string | null;
  zone_name: string | null;
  spot_number: string | null;
}

export interface CustomerReservationsOutput {
  rows: CustomerReservationRow[];
  total: number;
}

// ---- Management area M1 (spec ./specs/management-area.md §M1.2, nối BE-015) ----
// Read-only detail of every payment transaction (tab "Chi tiết" + Excel export).
// Aggregate tab reuses v_revenue_daily / v_sessions_daily (2 calls per period).
export type TxKind = 'casual' | 'monthly' | 'adjust';

export interface TxListInput {
  from: string; // YYYY-MM-DD (inclusive, theo payments.paid_at)
  to: string; // YYYY-MM-DD (inclusive)
  zone_ids?: number[]; // multi-select mới (undefined/rỗng = tất cả)
  kind?: TxKind; // vé lượt / vé tháng / điều chỉnh (note LIKE 'điều chỉnh%')
  payment_method?: PaymentMethod;
  search?: string; // match ticket_code / pass_code / license_plate (LIKE, uppercase)
  granularity?: 'day' | 'week' | 'month' | 'year'; // accepted + validated; IPC luôn trả chi tiết
  limit?: number; // default 50, max 200
  offset?: number; // default 0
}

export interface TxRow {
  paid_at: string; // ISO8601 UTC (payments.paid_at)
  payment_id: number; // payments.id (hiển thị GD-XXXXXX)
  kind: TxKind; // suy từ session_id/monthly_pass_id + note
  ticket_code: string | null; // sessions.ticket_code | passes.pass_code
  license_plate: string | null;
  zone_code: string | null;
  zone_name: string | null;
  received_by_name: string | null; // JOIN users (xóa → NULL + UI fallback "(đã xóa)")
  received_by_username: string | null;
  payment_method: PaymentMethod | null;
  amount: number; // VND thực thu (payments.amount)
  note: string | null;
  // v009 BE-025: lý do giảm giá của session (đối soát ca, mirror src/shared/types.ts).
  discount_reason?: string | null;
}

export interface TxListOutput {
  rows: TxRow[]; // ORDER BY paid_at DESC, payment_id DESC
  total: number; // COUNT cùng filter (cho pagination)
  summary: { revenue: number; tx_count: number; avg: number }; // SUM/COUNT cùng filter (không LIMIT)
}

// ---- Management area M2 (spec ./specs/management-area.md §M2.2, nối BE-015) ----
// Parking settings persisted as JSON beside the DB file (userData/app-config.json),
// NOT a DB table (P2 mới có bảng app_settings khi sync nhiều máy).
// Frontend caches under localStorage key 'parking.settings.v1' (offline fallback).
export interface ParkingSettings {
  lot_name: string; // required, 1–100 ký tự
  address: string | null; // optional, max 255
  phone: string | null; // optional, SĐT VN 10 số bắt đầu bằng 0
  logo_data_url: string | null; // PNG/JPG dataURL ≤ 512KB
  fee_grace_minutes: number; // default 30, int 0–120
  fee_day_threshold_hours: number; // default 12, int 1–24
  // BE-038 (payment-upgrade.md §1): config VietQR — nằm cùng file JSON cạnh DB
  // (M2 card "Thông tin bãi", KHÔNG bảng DB mới); FE cache localStorage
  // 'parking.settings.v1' để quầy mất mạng vẫn hiện QR.
  bank_name: string | null; // tên ngân hàng (VD 'Vietcombank'), 2–50 ký tự
  bank_bin: string | null; // mã BIN 6 số (VD VCB '970436')
  bank_account: string | null; // số TK nhận 6–19 số (đã strip space/dấu '-')
  bank_owner: string | null; // chủ TK (uppercase, 2–100 ký tự)
  vietqr_enabled: boolean; // bật VietQR ở quầy — true chỉ lưu được khi 3 field trên valid (VIETQR_INCOMPLETE)
  pb_url: string | null; // BE-016: URL máy chủ PocketBase; null = local-only
  // (không thử online). File cũ thiếu → mặc định DEFAULT_PB_URL (lib/management).
  pb_parking_lot: string | null; // BE-017: id bãi server (parking_lots) — null
  // = chưa cấu hình = local-only (không thử online). Xin id từ system_admin.
  updated_at: string; // ISO8601 (IPC set)
}

export interface AppConfigSetInput {
  patch: Partial<
    Pick<
      ParkingSettings,
      'lot_name' | 'address' | 'phone' | 'logo_data_url' | 'fee_grace_minutes' | 'fee_day_threshold_hours' | 'pb_url' | 'pb_parking_lot' | 'bank_name' | 'bank_bin' | 'bank_account' | 'bank_owner' | 'vietqr_enabled'
    >
  >;
}

// ---- PocketBase online (nối BE-016 auth + BE-017 schema thật, mirrors
// src/shared/types.ts). V1 local-first: `online` chỉ phản ánh ping gần nhất.
export type PbMode = 'local-first' | 'online';

export interface PbStatus {
  online: boolean; // ping /api/health OK trong timeout
  mode: PbMode; // V1 luôn 'local-first'
  pb_url: string; // '' khi chưa cấu hình (local-only)
  latency_ms: number | null;
  parking_lot: string | null; // BE-017: id bãi server đang dùng; null = chưa cấu hình
}

export interface PbTestInput {
  url?: string; // override tạm để test (không lưu); undefined → dùng URL đã cấu hình
}

export interface PbTestResult {
  reachable: boolean;
  pb_url: string;
  latency_ms: number | null;
}

// ---- Management area M3 (spec ./specs/management-area.md §M3.2, nối BE-015) ----
// File-level backup/restore of the SQLite DB. No audit_log table in V1 (P2).
export interface BackupNowInput {
  dest_path?: string; // undefined → mở save-dialog ở main, default parking-YYYYMMDD-HHmm.db
}

export interface BackupNowOutput {
  path: string;
  size_bytes: number;
  backed_up_at: string; // sqlite datetime('now')
}

export interface RestoreFromFileInput {
  source_path?: string; // undefined → mở open-dialog ở main (filter .db)
}

export interface RestoreFromFileOutput {
  backup_path: string; // auto-backup DB hiện tại (pre-restore-TIMESTAMP.db)
  restored_at: string; // sqlite datetime('now') lúc validate xong
  needRestart: true; // app PHẢI restart để mở lại DB mới
}

export interface CustomerReserveCancelInput {
  code: string; // mã R-… của chính mình, chỉ khi 'pending'
};

// FE-048 (nối BE-041 `vehicles:transfer-owner`, guard staff): sang tên chủ xe
// tại quầy. `plate` là biển số nhập tay (UPPERCASE, strip space); backend
// lookup vehicle + đổi owner. Shared ApiMap do BE-041 sở hữu (song song) nên
// FE gọi qua bridge mở rộng, không đụng `src/shared/types.ts`.
export interface TransferVehicleOwnerInput {
  plate: string;
  new_phone: string; // SĐT VN 10 số bắt đầu bằng 0
  new_name?: string; // tên chủ mới (optional, trim, rỗng = giữ tên cũ)
  reason: string; // lý do bắt buộc ≥5 ký tự (đối soát ca sau)
}

// ---- Thông báo desktop V1 (spec ./specs/notifications.md, nối BE-021) ----
// Mirrors src/shared/types.ts. Desktop Electron: local scheduler trong main,
// Toast click → event `notify:deep-link` → renderer mở đúng tab + highlight.
// V1 KHÔNG FCM desktop. Banner fallback trong app khi toast bị chặn/tắt.
export type NotifyEvent = 'E1' | 'E2' | 'E3' | 'E4';

export type NotifyTab = 'passes' | 'reservations' | 'map' | 'attendance';

export interface NotifyDeepLink {
  event: NotifyEvent;
  tab: NotifyTab;
  pass_code?: string; // E1: highlight row vé
  code?: string; // E2: focus card mã R-…
  zone_code?: string; // E3: preselect zone còn chỗ
  attendance_id?: number; // E4: focus card ca + badge "Chốt bù"
}

export type NotifyFireMode = 'toast' | 'silent' | 'deferred' | 'skipped-quiet';

export interface NotifyFireItem {
  event: NotifyEvent;
  title: string;
  entity: string; // pass_code / R-code / zone_code / attendance id
  mode: NotifyFireMode;
}

export interface NotifyTestInput {
  sample?: NotifyEvent; // bắn 1 Toast mẫu để QA click thử deep-link; không gửi = dry-run
}

export interface NotifyTestOutput {
  quiet: boolean; // đang trong quiet-hours lúc test?
  fired: NotifyFireItem[]; // Toast đã bắn (hoặc sẽ bắn ngay khi dry-run ngoài giờ im lặng)
  deferred: NotifyFireItem[]; // bị hoãn tới 06:05 (E1/E4 trong quiet-hours)
}

// ---- Sync nền 2 chiều (nối BE-043/BE-045/BE-046, mirrors src/shared/types.ts) ----
// FE-049: renderer đọc `sync:status.payment_blocked` → banner đỏ ở màn tiền.
// `sync:status` guard none (badge offline); `sync:now` staff (chạy 1 vòng tay).
export interface SyncStatusOutput {
  online: boolean; // ping /api/health gần nhất
  parking_lot: string | null; // null = chưa cấu hình = local-only
  device_id: string; // định danh máy quầy (UUID, 1 lần/máy)
  last_pull: Record<string, string | null>; // entity → updated server lớn nhất đã pull
  pending: number; // số row outbox chưa đẩy (synced_at IS NULL)
  last_run_at: string | null; // ISO lần worker/sync:now chạy gần nhất
  last_error: string | null; // lỗi Việt gọn lần chạy gần nhất (không payload)
  // BE-045 (D3): safety gate tiền — true = tạm dừng đẩy nhóm payments trong phiên.
  payment_blocked: boolean;
  payment_block_reason: string | null;
}

export interface SyncNowOutput {
  ran: boolean; // false = bỏ qua (offline/chưa cấu hình lot)
  reason: 'ok' | 'offline' | 'no-lot' | 'pull-error';
  message?: string; // câu tiếng Việt render trực tiếp
  pulled?: { zones: number; spots: number; reservations: number };
  pushed?: {
    zones: number;
    spots: number;
    vehicles: number;
    passes: number;
    sessions: number;
    payments: number;
    reservations: number;
    refunds: number;
    total: number;
  };
  pending?: number; // outbox còn lại sau vòng này
}

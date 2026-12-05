// BE-040 cầu vé mobile 1 chiều (demo, nối RV04).
// BE-047 REAL-CONTRACT v2 (nối BE-040 + MO-031, LIVE verify 2026-12-05):
// server `monthly_passes.status` CÓ `pending`; `customer*` + `vehicle*` BẮT
// BUỘC (relation id thật); `license_plate*/vehicle_type*/price*/start*/end*`
// bắt buộc. Mobile POST `status='pending'` + customer/vehicle id thật, giữ
// prefix `[PENDING_REVIEW]` trong note (compat) + profile `user` link.
// Desktop pull `status='pending'` + lot (+ expand `customer,vehicle` lấy
// full_name/phone + plate) → map field THẬT, không parse note nữa.
// Parse note GIỮ làm fallback cho row legacy demo (suspended+unpaid+marker).
// File này KHÔNG đụng DB/PB thật (fetch ở ipc-handlers) — chỉ map + parse +
// registry memory để unit-test không cần mạng. KHÔNG migration (dùng cột local có sẵn).
import type { PaymentMethod, VehicleType } from '../shared/types';

/** Marker bắt buộc ở đầu `note` server — desktop chỉ nhận vé vé legacy có marker này. */
export const REMOTE_PENDING_NOTE_PREFIX = '[PENDING_REVIEW]';

/** Expand PB cho hàng chờ thật (customer full_name/phone + vehicle plate). */
export const REMOTE_PENDING_EXPAND = 'customer,vehicle';

export const REMOTE_FETCH_TIMEOUT_MS = 8000;

/** Structural tối thiểu để fetch — khớp PocketBase SDK mà không import SDK. */
export interface PbPassCollection {
  getList(
    page: number,
    perPage: number,
    opts?: { filter?: string; sort?: string; expand?: string; signal?: AbortSignal },
  ): Promise<{ items: unknown[] }>;
  getOne(id: string, opts?: { expand?: string; signal?: AbortSignal }): Promise<unknown>;
}
export interface PbPassClient {
  collection(name: string): PbPassCollection;
}

/** Vé chờ duyệt từ server, map về shape MonthlyPass-like (field server thiếu → null). */
export interface RemotePendingPass {
  server_id: string;
  server_customer_id: string | null; // id relation customer* server (đối soát; null = legacy/khuyết)
  server_vehicle_id: string | null; // id relation vehicle* server (đối soát; null = legacy/khuyết)
  license_plate: string | null;
  vehicle_type_raw: string | null; // enum server gốc (top-level hoặc vehicle expand)
  vehicle_type: VehicleType | null; // map local (null = desktop chưa hỗ trợ)
  customer_name: string | null; // expand customer.full_name (fallback parse note legacy)
  customer_phone: string | null; // expand customer.phone (fallback parse note legacy)
  mobile_code: string | null; // code= trong note (mã mobile-local, chỉ hiển thị)
  package_months: 1 | 3 | 6 | 12 | null; // months= trong note, fallback pass_type
  zone_id: null; // server passes không có field zone → luôn null (= mọi khu)
  start_date: string | null;
  end_date: string | null;
  price: number | null;
  payment_method_raw: string | null; // enum server gốc
  payment_method: PaymentMethod | null; // map local (null → default 'cash' lúc import)
  pass_type: string | null;
  note: string | null;
  server_created: string | null;
  importable: boolean; // false = hiện cho quầy thấy nhưng chặn import
  import_block_reason: string | null; // lý do chặn (tiếng Việt, hiện trực tiếp)
  already_imported: boolean; // desktop gắn lúc list (memory + clash local)
}

/** Escape cho filter SDK (`"`, `\`) — cùng pattern pbLotFilter (pb-client). */
export function escapePbFilter(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Filter SDK cho hàng chờ (REAL-CONTRACT v2 + fallback legacy BE-040).
 * Mới: `status = "pending"` (customer/vehicle id thật, expand ở caller).
 * Cũ: `suspended + unpaid + note ~ marker` (row demo trước MO-031).
 * Lot = relation id — so sánh trực tiếp.
 * lot null (desktop chưa cấu hình bãi) → KHÔNG lọc lot (caller báo cờ).
 */
export function buildPendingRemoteFilter(lot: string | null): string {
  const legacy = `(status = "suspended" && payment_status = "unpaid" && note ~ "${REMOTE_PENDING_NOTE_PREFIX}")`;
  const base = `(status = "pending" || ${legacy})`;
  if (!lot) return base;
  return `${base} && parking_lot = "${escapePbFilter(lot)}"`;
}

/** Chạy promise PB với timeout — hết giờ abort signal (caller map AbortError). */
export async function withPbTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms = REMOTE_FETCH_TIMEOUT_MS): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

/** Message Việt user-safe từ lỗi đọc PB (KHÔNG lộ raw SDK). */
export function pbReadErrorMessage(e: unknown): string {
  if (e !== null && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError') {
    return 'Máy chủ online phản hồi chậm (quá 8 giây) — thử lại';
  }
  const st = (e as { status?: unknown } | null)?.status;
  if (st === 401) return 'Phiên online hết hạn — đăng nhập lại để thấy vé mobile';
  if (st === 403) return 'Tài khoản online không có quyền đọc vé tháng — nhờ system_admin mở rule list';
  if (st === 404) return 'Máy chủ chưa có bảng vé tháng (monthly_passes) — kiểm tra lại server';
  if (typeof st === 'number') return `Máy chủ online lỗi (${st}) — thử lại sau`;
  return 'Không đọc được vé online — kiểm tra mạng/địa chỉ máy chủ';
}

/** Đọc field string an toàn từ record server lạ (thiếu/sai kiểu → null, không throw). */
function strOf(rec: Record<string, unknown>, key: string): string | null {
  const v = rec[key];
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t : null;
}

/** Đọc relation id (string hoặc {id}) — server có thể trả expand object. */
function relIdOf(rec: Record<string, unknown>, key: string): string | null {
  const v = rec[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (v !== null && typeof v === 'object') {
    const id = (v as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return null;
}

function numOf(rec: Record<string, unknown>, key: string): number | null {
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse `note` quy ước mobile:
 * `[PENDING_REVIEW] code=MT-9xx; name=Nguyen Van A; phone=090...; months=3; <tự do>`.
 * Best-effort từng key — thiếu/sai key nào trả null key đó, không throw.
 */
export function parsePendingNote(note: string | null): {
  code: string | null;
  name: string | null;
  phone: string | null;
  months: 1 | 3 | 6 | 12 | null;
} {
  const out = { code: null as string | null, name: null as string | null, phone: null as string | null, months: null as 1 | 3 | 6 | 12 | null };
  if (!note || !note.startsWith(REMOTE_PENDING_NOTE_PREFIX)) return out;
  const body = note.slice(REMOTE_PENDING_NOTE_PREFIX.length);
  const pick = (key: string): string | null => {
    const m = new RegExp(`${key}\\s*=\\s*([^;]+)`, 'i').exec(body);
    if (!m) return null;
    const t = m[1].trim();
    return t ? t.slice(0, 100) : null;
  };
  const code = pick('code');
  if (code) out.code = code.slice(0, 30);
  const name = pick('name');
  if (name) out.name = name;
  const phone = pick('phone');
  if (phone) {
    const digits = phone.replace(/[^\d+]/g, '').slice(0, 15);
    out.phone = digits || null;
  }
  const months = pick('months');
  if (months === '1' || months === '3' || months === '6' || months === '12') {
    out.months = Number(months) as 1 | 3 | 6 | 12;
  }
  return out;
}

/** vehicle_type server → local (local CHECK chỉ nhận car/motorbike). */
export function mapRemoteVehicleType(raw: string | null): VehicleType | null {
  if (raw === 'car' || raw === 'motorbike') return raw;
  return null;
}

/** payment_method server → local (vietqr/bank_transfer gộp vào transfer — cùng pattern localPaymentMethodToPb). */
export function mapRemotePaymentMethod(raw: string | null): PaymentMethod | null {
  switch ((raw ?? '').trim()) {
    case 'cash':
      return 'cash';
    case 'bank_transfer':
    case 'vietqr':
      return 'transfer';
    case 'momo':
      return 'e_wallet';
    default:
      return null;
  }
}

function monthsFromPassType(passType: string | null): 1 | 3 | 6 | 12 | null {
  switch ((passType ?? '').trim().toLowerCase()) {
    case 'monthly':
      return 1;
    case 'quarterly':
      return 3;
    case 'yearly':
      return 12;
    default:
      return null;
  }
}

/**
 * Đọc object expand PB: SDK trả `expand: {customer: {...}, vehicle: {...}}`,
 * nhưng record cũ/demo có thể nhúng trực tiếp `customer: {...}`.
 * Trả null khi thiếu/không phải object (không throw).
 */
function expandOf(rec: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const direct = rec[key];
  if (direct !== null && typeof direct === 'object' && !Array.isArray(direct)) {
    const d = direct as Record<string, unknown>;
    // Relation dạng object nhúng (có field tên/phone/plate) → dùng luôn.
    if (typeof d.full_name === 'string' || typeof d.name === 'string' || typeof d.phone === 'string' || typeof d.license_plate === 'string' || typeof d.vehicle_type === 'string') {
      return d;
    }
  }
  const exp = rec.expand;
  if (exp !== null && typeof exp === 'object' && !Array.isArray(exp)) {
    const inner = (exp as Record<string, unknown>)[key];
    if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      return inner as Record<string, unknown>;
    }
  }
  return null;
}

/** Tên khách từ expand customer (`full_name` ưu tiên, fallback `name`). */
function customerNameOf(obj: Record<string, unknown> | null): string | null {
  if (!obj) return null;
  const full = obj.full_name;
  if (typeof full === 'string' && full.trim()) return full.trim().slice(0, 100);
  const name = obj.name;
  if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 100);
  return null;
}

/** SĐT khách từ expand customer (`phone`). */
function customerPhoneOf(obj: Record<string, unknown> | null): string | null {
  if (!obj) return null;
  const phone = obj.phone;
  if (typeof phone === 'string' && phone.trim()) {
    const digits = phone.replace(/[^\d+]/g, '').slice(0, 15);
    return digits || null;
  }
  return null;
}

/**
 * Map 1 record server → RemotePendingPass. KHÔNG throw với record thiếu field
 * (null-safe) — thiếu gì ghi `import_block_reason`, quầy vẫn thấy dòng.
 * Trả null chỉ khi input không phải object (skip dòng rác, không crash list).
 *
 * REAL-CONTRACT v2 (BE-047): `status='pending'` + relation id thật + expand
 * `customer,vehicle` → field thật (tên/SĐT/biển từ expand, ưu tiên hơn note).
 * Fallback legacy BE-040: `suspended + unpaid + marker` → parse note như cũ.
 */
export function mapRemotePass(input: unknown, serverIdFallback = ''): RemotePendingPass | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const rec = input as Record<string, unknown>;
  const idRaw = strOf(rec, 'id');
  const server_id = idRaw ?? serverIdFallback;
  const note = strOf(rec, 'note');
  const parsed = parsePendingNote(note);
  const status = strOf(rec, 'status');
  const paymentStatus = strOf(rec, 'payment_status');
  const isNewPending = status === 'pending';
  const isLegacyPending =
    !!note &&
    note.startsWith(REMOTE_PENDING_NOTE_PREFIX) &&
    status === 'suspended' &&
    paymentStatus === 'unpaid';

  // Relation id thật (string hoặc {id}); legacy row có thể thiếu → null.
  const server_customer_id = relIdOf(rec, 'customer');
  const server_vehicle_id = relIdOf(rec, 'vehicle');

  // Expand (SDK `expand.customer/vehicle` hoặc object nhúng trực tiếp).
  const customerObj = expandOf(rec, 'customer');
  const vehicleObj = expandOf(rec, 'vehicle');

  // Biển số: top-level trước (server bắt buộc), fallback vehicle expand.
  const plateTop = strOf(rec, 'license_plate');
  const plateExp = customerObj === vehicleObj ? null : strOf(vehicleObj ?? {}, 'license_plate');
  const plateRaw = plateTop ?? plateExp;
  const license_plate = plateRaw ? plateRaw.toUpperCase().replace(/\s+/g, '') : null;

  // Loại xe: top-level trước, fallback vehicle expand.
  const typeTop = strOf(rec, 'vehicle_type');
  const typeExp = strOf(vehicleObj ?? {}, 'vehicle_type');
  const vehicle_type_raw = typeTop ?? typeExp;
  const vehicle_type = mapRemoteVehicleType(vehicle_type_raw);

  // Tên/SĐT: expand trước (field thật), fallback parse note legacy.
  const customer_name = customerNameOf(customerObj) ?? parsed.name;
  const customer_phone = customerPhoneOf(customerObj) ?? parsed.phone;

  const start_date = strOf(rec, 'start_date');
  const end_date = strOf(rec, 'end_date');
  const priceRaw = numOf(rec, 'price');
  const price = priceRaw !== null && Number.isInteger(priceRaw) && priceRaw >= 0 ? priceRaw : null;
  const payment_method_raw = strOf(rec, 'payment_method');
  const pass_type = strOf(rec, 'pass_type');

  // Lý do chặn đầu tiên (tiếng Việt) — import handler dùng lại để từ chối.
  let block: string | null = null;
  if (!isNewPending && !isLegacyPending) {
    block = 'Vé này không ở trạng thái chờ duyệt (chỉ nhập vé pending)';
  } else if (!license_plate || license_plate.length < 2) {
    block = 'Thiếu biển số trên máy chủ — không nhập được';
  } else if (!vehicle_type) {
    block = `Loại xe "${vehicle_type_raw ?? 'trống'}" quầy desktop chưa hỗ trợ (chỉ ô-tô/xe máy)`;
  } else if (!start_date || !DATE_RE.test(start_date) || !end_date || !DATE_RE.test(end_date) || end_date <= start_date) {
    block = 'Ngày hiệu lực trên máy chủ không hợp lệ';
  } else if (price === null) {
    block = 'Giá vé trên máy chủ không hợp lệ';
  }

  return {
    server_id,
    server_customer_id,
    server_vehicle_id,
    license_plate,
    vehicle_type_raw,
    vehicle_type,
    customer_name,
    customer_phone,
    mobile_code: parsed.code,
    package_months: parsed.months ?? monthsFromPassType(pass_type),
    zone_id: null,
    start_date: start_date && DATE_RE.test(start_date) ? start_date : null,
    end_date: end_date && DATE_RE.test(end_date) ? end_date : null,
    price,
    payment_method_raw,
    payment_method: mapRemotePaymentMethod(payment_method_raw),
    pass_type,
    note,
    server_created: strOf(rec, 'created'),
    importable: block === null,
    import_block_reason: block,
    already_imported: false, // ipc-handlers gắn lúc list
  };
}

// ---- registry memory serverId → localId (KHÔNG cột DB mới — demo 1 chiều) ----
// Mất khi restart app — nhưng vé đã nhập chuyển local sang pending/active nên
// check clash trùng plate local vẫn chặn nhập trùng lần 2 (xem passes:import-remote).
const importedByServerId = new Map<string, number>();

export function markRemoteImported(serverId: string, localId: number): void {
  if (serverId) importedByServerId.set(serverId, localId);
}

export function getRemoteImportedLocalId(serverId: string): number | null {
  return importedByServerId.get(serverId) ?? null;
}

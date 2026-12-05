/// MO-031 — identity server thật (REAL-CONTRACT v2, verify LIVE
/// 2026-12-06 trên https://mqaue7.bot-keep.xyz).
///
/// File PURE (không chạm PocketBase/sqflite) để unit-test không cần mạng.
///
/// - `customers`: {parking_lot*, full_name*, phone, user (relation→users)} —
///   customer chỉ tạo được profile của chính mình (phone = auth.phone).
///   List/view theo link cũ (auth.customer) nên app PHẢI cache server-id từ
///   response create qua `sync_idmap` (entity `customers`), không list lại.
/// - `vehicles`: {parking_lot*, license_plate*, vehicle_type*, customer?}.
/// - `monthly_passes`: BẮT BUỘC 9 field {parking_lot*, customer* (id
///   customers), vehicle* (id vehicles), license_plate*, vehicle_type*,
///   price*, start_date*, end_date*, status*}; status CÓ `pending`; customer
///   chỉ được create `status='pending'` (active bị chặn — test đã chứng minh).
/// - Đọc: list passes của mình qua link `customer.user = auth.id`
///   (server đã mở) — KHÔNG cần `users.customer` (server không cho tự link).
library;

/// Body POST `customers` — profile của chính mình.
/// `user` = id auth record (users), `phone` = SĐT auth (phone = auth.phone).
Map<String, Object?> buildCustomerBody({
  required String parkingLotId,
  required String fullName,
  required String phone,
  required String userId,
}) {
  return {
    'parking_lot': parkingLotId,
    'full_name': fullName.trim(),
    'phone': phone.trim(),
    'user': userId,
  };
}

/// Filter tìm profile của chính mình (`customers.user = auth.id`).
/// PB chặn list chéo — chỉ trả về row của mình (best-effort, có thể rỗng
/// khi server chưa mở list → caller fallback create + cache idmap).
String customersMineFilter(String authUserId) =>
    'user = "${escapeServerFilterValue(authUserId)}"';

/// Filter xe của mình qua link mới (`vehicles.customer` → customers →
/// `customers.user` = auth.id). Kèm lot để đúng bãi đang cấu hình.
String vehiclesMineFilter({
  required String parkingLotId,
  required String authUserId,
}) =>
    'parking_lot = "${escapeServerFilterValue(parkingLotId)}"'
    ' && customer.user = "${escapeServerFilterValue(authUserId)}"';

/// Filter vé của mình qua link mới (`monthly_passes.customer` → customers
/// → `customers.user` = auth.id). Kèm lot để đúng bãi đang cấu hình.
String passesMineFilter({
  required String parkingLotId,
  required String authUserId,
}) =>
    'parking_lot = "${escapeServerFilterValue(parkingLotId)}"'
    ' && customer.user = "${escapeServerFilterValue(authUserId)}"';

/// Escape giá trị cho filter PocketBase (`"` + `\`).
String escapeServerFilterValue(String s) =>
    s.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

/// Trạng thái vé mobile luôn tạo (REAL-CONTRACT v2): customer chỉ được
/// create `status='pending'` (active bị chặn — test LIVE đã chứng minh).
/// Desktop BE-047 đọc cả `status` + prefix `[PENDING_REVIEW]` trong note.
const String serverPassPendingStatus = 'pending';

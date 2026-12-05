/// MO-023 — Cầu vé mobile → server 1 chiều (nối BE-040).
///
/// Contract CHÍNH XÁC theo `api-contract.md` §19.3 (tên field ĐÚNG schema
/// server `specs/pb-server-map.json`, collection `monthly_passes`):
/// `status='suspended'` + `payment_status='unpaid'` + `note` mở đầu bằng
/// `[PENDING_REVIEW] code=…; name=…; phone=…; months=…` (BẮT BUỘC prefix —
/// server KHÔNG có cột pass_code/tên/SĐT/zone nên desktop parse từ note).
///
/// File này PURE (không chạm PocketBase/sqflite) để unit-test không cần
/// mạng. Tác vụ mạng thật nằm ở `repos/pass_push_repo.dart` (best-effort,
/// KHÔNG bao giờ throw ra UI — thiếu mạng chỉ thử lại lần mở app sau).
library;

/// Marker bắt buộc ở đầu `note` — desktop chỉ nhận vé có marker này
/// (mirror `REMOTE_PENDING_NOTE_PREFIX` trong `src/main/remote-passes.ts`).
const String remotePendingNotePrefix = '[PENDING_REVIEW]';

/// Loại xe cầu demo chấp nhận: local `vehicles` CHECK + desktop import đều
/// chỉ nhận 2 loại này. bicycle/e_bike/truck → desktop chặn import nên
/// mobile KHÔNG đẩy (giữ vé local, quầy xử lý tay).
bool isPushableVehicleType(String vehicleType) =>
    vehicleType == 'car' || vehicleType == 'motorbike';

/// `pass_type` server tương ứng gói tháng (contract §19.3).
/// Gói 6 tháng KHÔNG có enum tương ứng (monthly/quarterly/yearly ↔ 1/3/12)
/// → null = bỏ field, desktop fallback `months=` trong note (luôn có).
String? passTypeForMonths(int months) {
  switch (months) {
    case 1:
      return 'monthly';
    case 3:
      return 'quarterly';
    case 12:
      return 'yearly';
    default:
      return null;
  }
}

/// Dựng `note` đúng contract:
/// `[PENDING_REVIEW] code=<mã mobile>; name=<họ tên>; phone=<SĐT>; months=<n>`
/// (`;` + xuống dòng trong tên bị thay bằng space để không vỡ parse
/// regex `key=([^;]+)` phía desktop — parse best-effort từng key).
String buildPendingNote({
  required String passCode,
  required String customerName,
  required String customerPhone,
  required int months,
  String? extra,
}) {
  String clean(String s) => s.replaceAll(RegExp(r'[;\r\n]+'), ' ').trim();
  final buf = StringBuffer(remotePendingNotePrefix)
    ..write(' code=${clean(passCode)};')
    ..write(' name=${clean(customerName)};')
    ..write(' phone=${clean(customerPhone)};')
    ..write(' months=$months');
  final x = extra == null ? '' : clean(extra);
  if (x.isNotEmpty) buf.write('; $x');
  return buf.toString();
}

/// Chuẩn hóa biển số trước khi POST (mirror desktop `normalizePlate`):
/// UPPERCASE + strip space.
String normalizePlateForPush(String plate) =>
    plate.toUpperCase().replaceAll(RegExp(r'\s+'), '');

/// Dựng body POST `monthly_passes` ĐÚNG tên field schema server
/// (contract §19.3 — sai tên field → server 400, desktop không bao giờ thấy).
/// - `vehicle`: BỎ QUA (không gửi) khi null — xe chưa có trên server là
///   bình thường, desktop tạo vehicle local lúc import.
/// - `created_by`: không gửi (server tự gán theo auth).
/// - `payment_method`: ý định thanh toán (tham khảo) — mobile trả tiền tại
///   quầy nên luôn `cash`.
Map<String, dynamic> buildMonthlyPassBody({
  required String parkingLotId,
  required String customerId,
  required String licensePlate,
  required String vehicleType,
  required int price,
  required String startDate,
  required String endDate,
  required String note,
  String? passType,
  String? vehicleId,
  String paymentMethod = 'cash',
}) {
  return {
    'parking_lot': parkingLotId,
    'customer': customerId,
    if (vehicleId != null) 'vehicle': vehicleId,
    'license_plate': normalizePlateForPush(licensePlate),
    'vehicle_type': vehicleType,
    'price': price,
    'start_date': startDate,
    'end_date': endDate,
    'status': 'suspended',
    'payment_status': 'unpaid',
    'payment_method': paymentMethod,
    if (passType != null) 'pass_type': passType,
    'note': note,
  };
}

/// Body POST `vehicles` (best-effort tạo trước để gắn `vehicle` vào vé —
/// giới hạn demo §19.3: desktop vẫn bỏ qua id này, xe server-side không dùng).
Map<String, dynamic> buildVehicleBody({
  required String licensePlate,
  required String parkingLotId,
  required String vehicleType,
  String? customerId,
}) {
  return {
    'parking_lot': parkingLotId,
    if (customerId != null) 'customer': customerId,
    'license_plate': normalizePlateForPush(licensePlate),
    'vehicle_type': vehicleType,
  };
}

/// Escape giá trị cho filter PocketBase (`"` + `\` — mirror desktop
/// `escapePbFilter` trong `src/main/remote-passes.ts`).
String escapePbFilterValue(String s) =>
    s.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

/// Phân loại lỗi POST thành 3 nhóm (pure theo statusCode — caller map
/// Timeout/Socket → null = offline):
/// - null (rớt mạng/timeout) → offline: giữ pending, thử lại lần mở app sau.
/// - 400 (sai field) → fatal: retry vô ích, xóa pending (vé local giữ nguyên,
///   quầy duyệt tay — KHÔNG báo đỏ).
/// - còn lại (401 hết phiên / 403 thiếu quyền / 404 thiếu bảng / 5xx) →
///   retryable: giữ pending, thử lại lần mở app sau.
enum PushFailureKind { offline, retryable, fatal }

PushFailureKind classifyPushStatus(int? statusCode) {
  if (statusCode == null) return PushFailureKind.offline;
  if (statusCode == 400) return PushFailureKind.fatal;
  return PushFailureKind.retryable;
}

/// Đoán gói tháng từ kỳ hạn local (phục vụ retry các vé pending cũ không
/// còn `months` trong DB — requestPass sinh end = DateTime(y, m+months, d)
/// nên hiệu tháng lịch ≈ đúng gói, trừ case tràn ngày hiếm gặp).
/// Không đoán được → null (caller xóa pending, quầy xử lý tay).
int? monthsBetween(String startYmd, String endYmd) {
  // Parse thủ công để không throw với chuỗi lạ.
  List<int>? ymd(String s) {
    if (!RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(s)) return null;
    final y = int.tryParse(s.substring(0, 4));
    final mo = int.tryParse(s.substring(5, 7));
    final d = int.tryParse(s.substring(8, 10));
    if (y == null || mo == null || d == null) return null;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return [y, mo, d];
  }

  final a = ymd(startYmd);
  final b = ymd(endYmd);
  if (a == null || b == null) return null;
  final raw = (b[0] - a[0]) * 12 + (b[1] - a[1]);
  if (raw < 1) return null;
  // Snap về gói gần nhất {1,3,6,12} (hòa → gói nhỏ hơn).
  const options = [1, 3, 6, 12];
  var best = options.first;
  for (final o in options.skip(1)) {
    if ((o - raw).abs() < (best - raw).abs()) best = o;
  }
  return best;
}

/// MO-026 MOB-1 — Sync engine thuần (mirror `src/main/sync-engine.ts` BE-043/046).
///
/// File PURE (không chạm PocketBase/sqflite) để unit-test không cần mạng.
/// Quy tắc LWW §2.3 pb-sync-plan:
/// - 1 bên giờ hỏng → bên còn lại thắng.
/// - Chênh < 60s → SERVER thắng (tránh flip-flop đồng hồ lệch).
/// - Còn lại bên mới hơn thắng; bằng nhau → device_id nhỏ thắng
///   (thiếu tag remote → remote thắng, deterministic).
library;

/// Ngưỡng đồng hồ lệch: chênh dưới mức này → server thắng (§2.3).
const int lwwSkewMs = 60000;

enum LwwWinner { local, remote }

/// `'YYYY-MM-DD HH:MM:SS'` (UTC, SQLite datetime('now')) hoặc ISO → epoch ms.
/// NaN khi hỏng. Chuỗi DB không offset → ép `Z` (UTC).
double parseSyncTime(String? s) {
  if (s == null || s.trim().isEmpty) return double.nan;
  final t = s.trim();
  try {
    if (t.contains('T')) return DateTime.parse(t).millisecondsSinceEpoch.toDouble();
    final zoned = RegExp(r'Z$|[+-]\d{2}:?\d{2}$').hasMatch(t) ? t : '${t}Z';
    return DateTime.parse(zoned.replaceFirst(' ', 'T'))
        .millisecondsSinceEpoch
        .toDouble();
  } catch (_) {
    return double.nan;
  }
}

/// Luật conflict LWW + device_id (§2.3).
LwwWinner resolveLww(
  String? localUpdatedAt,
  String? remoteUpdated,
  String localDeviceId,
  String? remoteDeviceShort,
) {
  final l = parseSyncTime(localUpdatedAt);
  final r = parseSyncTime(remoteUpdated);
  if (l.isNaN) return LwwWinner.remote;
  if (r.isNaN) return LwwWinner.local;
  if (r == l) {
    final ln = localDeviceId.replaceAll('-', '').toLowerCase();
    final rn = (remoteDeviceShort ?? '').toLowerCase();
    if (rn.isEmpty) return LwwWinner.remote;
    return rn.compareTo(ln) <= 0 ? LwwWinner.remote : LwwWinner.local;
  }
  if ((r - l).abs() < lwwSkewMs) return LwwWinner.remote;
  return r > l ? LwwWinner.remote : LwwWinner.local;
}

/// Rút tag `[DEV:xxxxxxxx]` trong note server (echo/push chèn).
String? extractDevTag(Object? note) {
  if (note is! String) return null;
  final m = RegExp(r'\[DEV:([0-9a-f]{8})\]', caseSensitive: false).firstMatch(note);
  return m?.group(1)?.toLowerCase();
}

/// 8 ký tự đầu UUID bỏ gạch (device_short_id — mirror desktop `sync-device.ts`).
String deviceShortId(String deviceId) {
  final clean = deviceId.replaceAll('-', '').toLowerCase();
  return clean.length >= 8 ? clean.substring(0, 8) : clean;
}

/// true = row do chính máy này đẩy lên (pull về phải bỏ qua — §2.3 echo-skip).
bool isEchoRecord(Object? note, String deviceId) {
  final tag = extractDevTag(note);
  if (tag == null || tag.isEmpty || deviceId.isEmpty) return false;
  return tag == deviceShortId(deviceId);
}

/// Server `zones.status` → local is_active (lạ/khác 'active' → 0, an toàn).
int pbZoneStatusToLocal(Object? s) =>
    (s is String && s.trim().toLowerCase() == 'active') ? 1 : 0;

/// Server `zones.vehicle_type` (đơn) → local vehicle_type_allowed.
/// Server thêm bicycle/e_bike/truck → 'both' (nới, không chặn xe).
String pbVehicleToLocalAllowed(Object? v) {
  if (v == 'car' || v == 'motorbike') return v as String;
  return 'both';
}

/// Server `parking_spots.status` → local ('empty' ↔ 'available').
String pbSpotStatusToLocal(Object? s) {
  switch ((s is String ? s : '').trim()) {
    case 'empty':
      return 'available';
    case 'occupied':
    case 'reserved':
    case 'maintenance':
      return s as String;
    default:
      return 'available';
  }
}

/// Local → server: `available` ↔ `empty`, còn lại giữ nguyên.
String localSpotStatusToPb(String s) => s == 'available' ? 'empty' : s;

/// Local → server `reservations.status` (§1.1): pending giữ, completed→checked_in,
/// cancelled giữ, expired→no_show. Lạ → null (caller bỏ, không đẩy sai).
String? localReservationStatusToPb(String s) {
  switch (s) {
    case 'pending':
      return 'pending';
    case 'completed':
      return 'checked_in';
    case 'cancelled':
      return 'cancelled';
    case 'expired':
      return 'no_show';
    default:
      return null;
  }
}

/// Server → local cho PULL: `confirmed` về `pending` để check-in được ngay
/// (mirror BE-046 — quầy chỉ check-in được mã `pending`). Lạ → null.
String? pbReservationStatusToLocalPull(Object? s) {
  switch ((s is String ? s : '').trim()) {
    case 'pending':
    case 'confirmed':
      return 'pending';
    case 'checked_in':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'no_show':
      return 'expired';
    default:
      return null;
  }
}

/// Local → server `payments.method` (§1.1): cash giữ, transfer/card→bank_transfer,
/// e_wallet→momo. Lạ → 'cash' (không đẩy sai enum).
String localPaymentMethodToPb(String m) {
  switch (m) {
    case 'cash':
      return 'cash';
    case 'transfer':
    case 'card':
      return 'bank_transfer';
    case 'e_wallet':
      return 'momo';
    default:
      return 'cash';
  }
}

/// Sinh `code` local (UNIQUE, ≤10 ký tự) cho zone pull về (server không có code).
String deriveZoneCode(String remoteId) {
  final tail =
      remoteId.replaceAll(RegExp(r'[^A-Za-z0-9]'), '').toLowerCase();
  final t = tail.length >= 8
      ? tail.substring(tail.length - 8).toUpperCase()
      : (tail.toUpperCase().isEmpty ? 'XX' : tail.toUpperCase());
  return 'PB$t'.substring(0, 'PB$t'.length > 10 ? 10 : 'PB$t'.length);
}

/// Biển số chuẩn hóa như check-in (UPPERCASE, strip space — không throw).
String normalizePullPlate(Object? v) =>
    (v is String ? v : '').trim().toUpperCase().replaceAll(RegExp(r'\s+'), '');

/// Chuẩn hóa datetime server về 'YYYY-MM-DD HH:mm:ss'. Null khi không parse được.
String? normalizePullDateTime(Object? v) {
  if (v is! String) return null;
  final t = v.trim().replaceFirst('T', ' ');
  final m = RegExp(r'^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?').firstMatch(t);
  if (m == null) return null;
  return '${m.group(1)} ${m.group(2)}:${m.group(3) ?? '00'}';
}

/// Thứ tự push an toàn (§2.4): reference trước, transaction sau.
/// Mobile KHÔNG push zones/spots (read-only) — chỉ 5 nhóm của mình.
const List<String> mobilePushOrder = [
  'vehicles',
  'passes',
  'reservations',
  'sessions',
  'payments',
];

int pushPriority(String entity) {
  final i = mobilePushOrder.indexOf(entity);
  return i < 0 ? 999 : i;
}

/// 403 → vĩnh viễn (không retry vô hạn — mirror desktop `[PERMANENT]`).
bool isPermanentError(int? statusCode) => statusCode == 403;

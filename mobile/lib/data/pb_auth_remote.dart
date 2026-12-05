import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:pocketbase/pocketbase.dart';

import '../core/validators.dart';
import 'pb_client.dart';

/// Tác vụ auth remote qua PocketBase (MO-003, MO-029).
///
/// Quy ước server (verify LIST thật 2026-12-06, server
/// https://mqaue7.bot-keep.xyz, collection `users`):
/// - 1 auth collection `users`, login bằng `username`
///   (customer username = SĐT, staff = username).
/// - `email` required type=email → customer dùng `<SĐT>@quanlydoxe.local`
///   (pattern theo user mẫu `admin@quanlydoxe.local`).
/// - `role` required select system_admin/parking_manager/staff/customer
///   (customer đăng ký public ép `role = customer` ở client;
///   P2: thêm hook server ép role chống tự nâng quyền).
/// - Field tên là `name` (KHÔNG có `full_name`), trạng thái là `status`
///   select active/inactive (KHÔNG có `is_active`). Client vẫn gửi kèm
///   `full_name` vì PB bỏ qua field lạ khi create → tương thích cả
///   schema cũ/mới; đọc thì ưu tiên `name`/`status`, fallback
///   `full_name`/`is_active`.
/// - Đăng ký public: `createRule = ""`.
///
/// Mọi lỗi trả về [PbAuthFailure] với message tiếng Việt thân thiện —
/// KHÔNG lộ raw (`ClientException.response`) ra UI.
class PbRemoteUser {
  const PbRemoteUser({
    required this.id,
    required this.username,
    required this.fullName,
    required this.phone,
    required this.role,
    required this.isActive,
    required this.permissionsJson,
    required this.address,
    required this.startDate,
  });

  final String id;
  final String username;
  final String fullName;
  final String? phone;
  final String role; // admin | staff | customer
  final bool isActive;
  final String? permissionsJson; // JSON 5 flags, null = full staff cũ
  final String? address;
  final String? startDate;

  static const Set<String> validRoles = {'admin', 'staff', 'customer'};

  factory PbRemoteUser.fromRecord(RecordModel record) {
    final m = record.toJson();
    final rawRole = (m['role'] as String? ?? 'customer').trim();
    final perms = m['permissions'];
    // MO-029: server dùng `name`/`status`; fallback `full_name`/`is_active`
    // cho schema cũ. Role server system_admin/parking_manager map về
    // role local admin/staff (customer register luôn role customer).
    final name = (m['name'] as String? ?? '').trim();
    final legacyName = (m['full_name'] as String? ?? '').trim();
    final status = (m['status'] as String? ?? '').trim().toLowerCase();
    final legacyActive = m['is_active'] as bool?;
    return PbRemoteUser(
      id: record.id,
      username: (m['username'] as String? ?? '').trim(),
      fullName: name.isNotEmpty ? name : legacyName,
      phone: _str(m['phone']),
      role: _mapServerRole(rawRole),
      isActive: status.isNotEmpty
          ? status == 'active'
          : (legacyActive ?? true),
      permissionsJson:
          perms == null ? null : (perms is String ? perms : jsonEncode(perms)),
      address: _str(m['address']),
      startDate: _str(m['start_date']),
    );
  }

  /// Map role server → role local (mirror + role_id).
  static String _mapServerRole(String raw) {
    switch (raw) {
      case 'admin':
      case 'system_admin':
        return 'admin';
      case 'staff':
      case 'parking_manager':
        return 'staff';
      case 'customer':
        return 'customer';
      default:
        return 'customer';
    }
  }

  static String? _str(Object? v) {
    if (v is! String) return null;
    final t = v.trim();
    return t.isEmpty ? null : t;
  }
}

/// Lỗi auth remote đã Việt hóa (code tương thích [AuthException] local).
class PbAuthFailure implements Exception {
  const PbAuthFailure(this.code, this.message);

  final String code;
  final String message;
}

/// Đăng nhập PB bằng username (SĐT với customer).
/// Sai tài khoản/MK → [PbAuthFailure]; rớt mạng → [PbOfflineException].
Future<PbRemoteUser> pbLogin(
  PocketBase pb,
  String identity,
  String password,
) async {
  final id = identity.trim();
  if (id.length < 3) {
    throw const PbAuthFailure(
      'INVALID',
      'Tên đăng nhập/SĐT chưa đúng.',
    );
  }
  if (password.isEmpty) {
    throw const PbAuthFailure('INVALID', 'Vui lòng nhập mật khẩu.');
  }
  try {
    final auth = await pb
        .collection('users')
        .authWithPassword(id, password)
        .timeout(PbClient.rpcTimeout);
    final user = PbRemoteUser.fromRecord(auth.record);
    if (!user.isActive) {
      pb.authStore.clear();
      throw const PbAuthFailure(
        'LOCKED',
        'Tài khoản đã bị khóa — liên hệ quản trị viên.',
      );
    }
    return user;
  } on PbAuthFailure {
    rethrow;
  } on TimeoutException {
    throw const PbOfflineException();
  } on SocketException {
    throw const PbOfflineException();
  } on ClientException catch (e) {
    throw _mapClientError(e);
  }
}

/// Domain email server dùng cho customer (MO-029, verify LIST thật
/// 2026-12-06: `email` required type=email, pattern `admin@quanlydoxe.local`).
const String serverEmailDomain = 'quanlydoxe.local';

/// Email server của customer từ SĐT: `<SĐT>@quanlydoxe.local`.
String customerServerEmail(String phone) => '${phone.trim()}@$serverEmailDomain';

/// Body create `users` cho đăng ký customer — pure, có unit test (MO-029).
///
/// Khớp schema server verify 2026-12-06: `email` (required), `name`,
/// `status: active`, `role: customer`, `username`/`phone` = SĐT,
/// `password`/`passwordConfirm`. Giữ kèm `full_name` (= name) vì PB bỏ
/// qua field lạ khi create → tương thích cả schema cũ dùng `full_name`;
/// KHÔNG gửi `is_active` (server không có field này).
Map<String, Object?> registerCustomerBody({
  required String phone,
  required String password,
  required String fullName,
}) {
  final p = phone.trim();
  final name = fullName.trim();
  return {
    'username': p,
    'email': customerServerEmail(p),
    'phone': p,
    'name': name,
    'full_name': name,
    'role': 'customer',
    'status': 'active',
    'password': password,
    'passwordConfirm': password,
  };
}
/// Đăng ký customer mới trên PB (role luôn customer) + login lấy phiên.
/// Trùng SĐT → [PbAuthFailure] code PHONE_TAKEN; rớt mạng → [PbOfflineException].
/// Lỗi validation 400 khác (thiếu email sai schema…) → code REGISTER_REJECTED
/// với message rõ "Máy chủ từ chối tạo tài khoản (…)", KHÔNG dùng
/// WRONG_PASSWORD gây hiểu nhầm (MO-029).
Future<PbRemoteUser> pbRegisterCustomer(
  PocketBase pb, {
  required String phone,
  required String password,
  required String fullName,
}) async {
  final p = phone.trim();
  final name = fullName.trim();
  final phoneErr = Validators.phone(p);
  if (phoneErr != null) throw PbAuthFailure('INVALID_PHONE', phoneErr);
  final nameErr = Validators.fullName(name);
  if (nameErr != null) throw PbAuthFailure('INVALID_NAME', nameErr);
  final passErr = Validators.password(password);
  if (passErr != null) throw PbAuthFailure('WEAK_PASSWORD', passErr);

  try {
    await pb
        .collection('users')
        .create(body: registerCustomerBody(
          phone: p,
          password: password,
          fullName: name,
        ))
        .timeout(PbClient.rpcTimeout);
    // Đăng ký xong login ngay để có phiên (server không auto-login).
    return await pbLogin(pb, p, password);
  } on PbAuthFailure {
    rethrow;
  } on PbOfflineException {
    rethrow;
  } on TimeoutException {
    throw const PbOfflineException();
  } on SocketException {
    throw const PbOfflineException();
  } on ClientException catch (e) {
    throw _mapClientError(e, isRegister: true);
  }
}

/// Map ClientException → lỗi Việt, không lộ raw response.
///
/// - Login: PB gộp "không tồn tại + sai MK" thành 400 → WRONG_PASSWORD
///   (giữ nguyên, MO-006).
/// - Register (`isRegister: true`): 400 validation KHÔNG phải trùng unique
///   (thiếu `email`, sai schema…) → REGISTER_REJECTED "Máy chủ từ chối tạo
///   tài khoản (…)", KHÔNG dùng WRONG_PASSWORD gây hiểu nhầm (MO-029).
///   401/403 vẫn WRONG_PASSWORD như login.
PbAuthFailure _mapClientError(ClientException e, {bool isRegister = false}) {
  if (e.statusCode == 400) {
    if (_isUniqueViolation(e)) {
      return const PbAuthFailure(
        'PHONE_TAKEN',
        'SĐT đã được đăng ký. Hãy đăng nhập.',
      );
    }
    if (isRegister) {
      return PbAuthFailure(
        'REGISTER_REJECTED',
        'Máy chủ từ chối tạo tài khoản (${_firstValidationDetail(e)}). '
        'Kiểm tra lại thông tin rồi thử lại.',
      );
    }
    return const PbAuthFailure(
      'WRONG_PASSWORD',
      'Sai tài khoản hoặc mật khẩu. Kiểm tra lại.',
    );
  }
  if (e.statusCode == 401 || e.statusCode == 403) {
    return const PbAuthFailure(
      'WRONG_PASSWORD',
      'Sai tài khoản hoặc mật khẩu. Kiểm tra lại.',
    );
  }
  if (e.statusCode == 404) {
    return const PbAuthFailure(
      'NOT_FOUND',
      'Tài khoản không tồn tại. Kiểm tra lại SĐT.',
    );
  }
  if (e.statusCode >= 500) {
    return const PbAuthFailure(
      'PB_ERROR',
      'Máy chủ đang bận. Thử lại sau ít phút.',
    );
  }
  return const PbAuthFailure(
    'PB_ERROR',
    'Không kết nối được máy chủ. Thử lại sau.',
  );
}

/// PB trả data.{field}.code = validation_not_unique khi trùng UNIQUE.
bool _isUniqueViolation(ClientException e) {
  final resp = e.response;
  final data = resp['data'];
  if (data is! Map) return false;
  for (final v in data.values) {
    if (v is Map && v['code'] == 'validation_not_unique') return true;
  }
  return false;
}

/// Chi tiết validation đầu tiên trong response PB (VD `email: Missing
/// required value.`) để ghép vào message REGISTER_REJECTED — chỉ lấy
/// tên field + message ngắn, KHÔNG lộ raw response.
String _firstValidationDetail(ClientException e) {
  final data = e.response['data'];
  if (data is Map) {
    for (final entry in data.entries) {
      final v = entry.value;
      if (v is Map) {
        final msg = (v['message'] as String? ?? '').trim();
        if (msg.isNotEmpty) return '${entry.key}: $msg';
        final code = (v['code'] as String? ?? '').trim();
        if (code.isNotEmpty) return '${entry.key}: $code';
      }
    }
  }
  return 'mã ${e.statusCode}';
}

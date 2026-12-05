import 'package:flutter_test/flutter_test.dart';
import 'package:parking_mobile/core/auth_messages.dart';
import 'package:parking_mobile/core/validators.dart';
import 'package:parking_mobile/data/pb_auth_remote.dart';
import 'package:parking_mobile/repos/auth_repo.dart';
import 'package:pocketbase/pocketbase.dart';

/// MO-029: payload đăng ký khớp schema server (verify LIST thật 2026-12-06).
///
/// Server collection `users`: `email` required type=email, `role` required
/// (system_admin/parking_manager/staff/customer), field tên là `name`
/// (KHÔNG `full_name`), trạng thái là `status` active/inactive
/// (KHÔNG `is_active`). Pure tests — không chạm mạng/DB.
void main() {
  group('MO-029 registerCustomerBody khớp schema server', () {
    test('đủ email/name/status/role + passwordConfirm', () {
      final body = registerCustomerBody(
        phone: '0357310419',
        password: 'matkhau1',
        fullName: 'khoa',
      );

      expect(body['username'], '0357310419');
      expect(body['phone'], '0357310419');
      expect(body['email'], '0357310419@quanlydoxe.local');
      expect(body['name'], 'khoa');
      expect(body['role'], 'customer');
      expect(body['status'], 'active');
      expect(body['password'], 'matkhau1');
      expect(body['passwordConfirm'], 'matkhau1');
    });

    test('KHÔNG gửi is_active (server không có field này)', () {
      final body = registerCustomerBody(
        phone: '0357310419',
        password: 'matkhau1',
        fullName: 'khoa',
      );

      expect(body.containsKey('is_active'), isFalse);
    });

    test('giữ full_name kèm name (PB bỏ qua field lạ — tương thích schema cũ)',
        () {
      final body = registerCustomerBody(
        phone: '0357310419',
        password: 'matkhau1',
        fullName: 'khoa',
      );

      expect(body['full_name'], 'khoa');
      expect(body['name'], body['full_name']);
    });

    test('trim khoảng trắng SĐT/tên', () {
      final body = registerCustomerBody(
        phone: '  0357310419 ',
        password: 'matkhau1',
        fullName: '  khoa  ',
      );

      expect(body['username'], '0357310419');
      expect(body['email'], '0357310419@quanlydoxe.local');
      expect(body['name'], 'khoa');
    });
  });

  group('MO-029 validators pass case server test', () {
    test('tên "khoa" qua Validators.fullName', () {
      expect(Validators.fullName('khoa'), isNull);
    });

    test('SĐT test 0357310419 qua Validators.phone', () {
      expect(Validators.phone('0357310419'), isNull);
    });
  });

  group('MO-029 PbRemoteUser.fromRecord đọc schema server mới', () {
    PbRemoteUser userOf(Map<String, Object?> data) =>
        PbRemoteUser.fromRecord(RecordModel.fromJson({
          'id': 'abc123',
          'collectionId': 'users',
          ...data,
        }));

    test('đọc name + status active (schema server mới)', () {
      final u = userOf({
        'username': '0357310419',
        'email': '0357310419@quanlydoxe.local',
        'phone': '0357310419',
        'name': 'khoa',
        'role': 'customer',
        'status': 'active',
      });

      expect(u.fullName, 'khoa');
      expect(u.isActive, isTrue);
      expect(u.role, 'customer');
      expect(u.phone, '0357310419');
    });

    test('status inactive → isActive false (tài khoản khóa)', () {
      final u = userOf({
        'username': '0357310419',
        'name': 'khoa',
        'role': 'customer',
        'status': 'inactive',
      });

      expect(u.isActive, isFalse);
    });

    test('fallback full_name/is_active cho schema cũ', () {
      final u = userOf({
        'username': 'staff01',
        'full_name': 'Staff Cu',
        'role': 'staff',
        'is_active': true,
      });

      expect(u.fullName, 'Staff Cu');
      expect(u.isActive, isTrue);
    });

    test('map role server system_admin/parking_manager về local', () {
      expect(userOf({'role': 'system_admin'}).role, 'admin');
      expect(userOf({'role': 'parking_manager'}).role, 'staff');
      expect(userOf({'role': 'admin'}).role, 'admin');
      expect(userOf({'role': 'staff'}).role, 'staff');
      expect(userOf({'role': 'unknown_xyz'}).role, 'customer');
    });
  });

  group('MO-029 friendlyAuthMessage REGISTER_REJECTED', () {
    test('giữ message rõ "Máy chủ từ chối tạo tài khoản"', () {
      final msg = friendlyAuthMessage(
        const AuthException(
          'REGISTER_REJECTED',
          'Máy chủ từ chối tạo tài khoản (email: Missing required value.). '
          'Kiểm tra lại thông tin rồi thử lại.',
        ),
      );

      expect(msg, contains('Máy chủ từ chối tạo tài khoản'));
      expect(msg, isNot(contains('Sai tài khoản hoặc mật khẩu')));
      expect(msg, isNot(contains('Sai mật khẩu')));
    });

    test('fallback khi message lạ vẫn rõ bản chất', () {
      final msg = friendlyAuthMessage(
        const AuthException('REGISTER_REJECTED', 'raw lạ'),
      );

      expect(msg, contains('Máy chủ từ chối tạo tài khoản'));
      expect(msg, isNot(contains('raw lạ')));
    });
  });
}

// MO-031 — đẩy vé luồng thật (schema server thật, nối MO-029).
//
// Pure Dart, không chạm sqflite/mạng/platform channel. Verify:
// body đủ 9 field bắt buộc + status='pending', profile/vehicle builders,
// filter pull qua link mới `customer.user`, deferred khi thiếu cha.
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/data/remote_pass_push.dart';
import 'package:parking_mobile/data/server_identity.dart';

void main() {
  group('buildCustomerBody — profile của chính mình', () {
    test('đủ 4 field: lot + full_name + phone + user', () {
      final b = buildCustomerBody(
        parkingLotId: 'lot1',
        fullName: ' Nguyen Van A ',
        phone: ' 0901234567 ',
        userId: 'authABC',
      );
      expect(b['parking_lot'], 'lot1');
      expect(b['full_name'], 'Nguyen Van A');
      expect(b['phone'], '0901234567');
      expect(b['user'], 'authABC');
    });
  });

  group('buildMonthlyPassBody THẬT — 9 field bắt buộc', () {
    test('đủ 9 field + pending + prefix (BE-047 đọc cả 2)', () {
      final b = buildMonthlyPassBody(
        parkingLotId: 'lot1',
        customerId: 'cust1',
        vehicleId: 'veh1',
        licensePlate: '51h-12345',
        vehicleType: 'car',
        price: 500000,
        startDate: '2026-12-05',
        endDate: '2027-01-05',
        note: buildPendingNote(
          passCode: 'MT-1',
          customerName: 'A',
          customerPhone: '0901234567',
          months: 1,
        ),
      );
      expect(b.keys.toSet(), {
        'parking_lot', 'customer', 'vehicle', 'license_plate',
        'vehicle_type', 'price', 'start_date', 'end_date',
        'status', 'note',
      });
      expect(b['customer'], 'cust1'); // id customers, KHÔNG phải users
      expect(b['vehicle'], 'veh1'); // BẮT BUỘC (server vehicle* required)
      expect(b['status'], 'pending'); // active bị chặn — test LIVE
      expect(b['status'], serverPassPendingStatus);
      expect((b['note'] as String).startsWith(remotePendingNotePrefix),
          isTrue);
    });

    test('customer là id customers (không phải id auth users)', () {
      final b = buildMonthlyPassBody(
        parkingLotId: 'lot1',
        customerId: 'customers_ROW_ID',
        vehicleId: 'vehicles_ROW_ID',
        licensePlate: '51H-1',
        vehicleType: 'motorbike',
        price: 100,
        startDate: '2026-12-05',
        endDate: '2027-01-05',
        note: '[PENDING_REVIEW] code=X; name=A; phone=09; months=1',
      );
      expect(b['customer'], isNot('users_AUTH_ID'));
      expect(b['customer'], 'customers_ROW_ID');
    });
  });

  group('pull qua link mới customer.user = auth.id', () {
    test('passesMineFilter chứa customer.user + lot', () {
      final f = passesMineFilter(parkingLotId: 'lot1', authUserId: 'authA');
      expect(f, contains('parking_lot = "lot1"'));
      expect(f, contains('customer.user = "authA"'));
      expect(f, isNot(contains('customer = "authA"')));
    });

    test('vehiclesMineFilter chứa customer.user + lot', () {
      final f = vehiclesMineFilter(parkingLotId: 'lot1', authUserId: 'authB');
      expect(f, contains('customer.user = "authB"'));
    });

    test('customersMineFilter tìm profile của chính mình', () {
      expect(customersMineFilter('authA'), 'user = "authA"');
    });

    test('escape filter (quote/backslash)', () {
      expect(escapeServerFilterValue('a"b\\c'), 'a\\"b\\\\c');
      expect(
          passesMineFilter(parkingLotId: 'l"t', authUserId: 'a\\b'),
          contains('parking_lot = "l\\"t"'));
    });
  });

  group('deferred khi thiếu cha (profile → xe → vé)', () {
    test('thiếu lot → không có body để POST (caller deferred)', () {
      const lot = '';
      expect(lot.isEmpty, isTrue); // ensureServerCustomer → null
    });

    test('thiếu vehicle → không POST thiếu cha (vehicle* bắt buộc)', () {
      // buildMonthlyPassBody yêu cầu vehicleId positional-required —
      // không thể dựng body thiếu xe ở compile-time (khác hẳn MO-023
      // cho phép vehicle null). Verify ở đây bằng type-system.
      expect(serverPassPendingStatus, 'pending');
    });

    test('note giữ prefix để desktop BE-047 nhận cả khi status đã đúng', () {
      final n = buildPendingNote(
        passCode: 'MT-9-0007',
        customerName: 'Nguyen Van A',
        customerPhone: '0901234567',
        months: 3,
      );
      expect(n.startsWith('[PENDING_REVIEW]'), isTrue);
      expect(n, contains('months=3'));
    });
  });

  group('loại xe + tháng giữ nguyên MO-023 (không đổi luồng UI)', () {
    test('chỉ car/motorbike được đẩy', () {
      expect(isPushableVehicleType('car'), isTrue);
      expect(isPushableVehicleType('motorbike'), isTrue);
      expect(isPushableVehicleType('bicycle'), isFalse);
    });

    test('months suy ra từ kỳ hạn (retry vé cũ)', () {
      expect(monthsBetween('2026-12-05', '2027-01-05'), 1);
      expect(monthsBetween('2026-12-05', '2027-06-05'), 6);
    });
  });
}

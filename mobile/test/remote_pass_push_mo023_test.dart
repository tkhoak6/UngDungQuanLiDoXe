// MO-023 — unit test cho cầu vé mobile → server (nối BE-040).
//
// Pure Dart, không chạm sqflite/mạng/platform channel. DB/UI flow
// (insert cờ pending, migration v7, retry lúc mở app) verify bằng
// `flutter analyze` + test thiết bị thật theo contract.
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/data/remote_pass_push.dart';

void main() {
  group('buildPendingNote — đúng contract §19.3', () {
    test('đúng format mẫu trong contract', () {
      expect(
        buildPendingNote(
          passCode: 'MT-9-0007',
          customerName: 'Nguyen Van A',
          customerPhone: '0901234567',
          months: 3,
        ),
        '[PENDING_REVIEW] code=MT-9-0007; '
        'name=Nguyen Van A; phone=0901234567; months=3',
      );
    });

    test('mở đầu bằng marker bắt buộc', () {
      final n = buildPendingNote(
        passCode: 'MT-1',
        customerName: 'A',
        customerPhone: '09',
        months: 1,
      );
      expect(n.startsWith(remotePendingNotePrefix), isTrue);
    });

    test('tên chứa ; hoặc xuống dòng không vỡ parse (thành space)', () {
      final n = buildPendingNote(
        passCode: 'MT-1',
        customerName: 'Nguyen;Van\nA',
        customerPhone: '0901234567',
        months: 6,
      );
      expect(n, contains('name=Nguyen Van A;'));
      expect(n, contains('months=6'));
    });

    test('extra optional gắn sau months', () {
      final n = buildPendingNote(
        passCode: 'MT-1',
        customerName: 'A',
        customerPhone: '09',
        months: 12,
        extra: 'khu C',
      );
      expect(n.endsWith('; khu C'), isTrue);
    });
  });

  group('passTypeForMonths — monthly/quarterly/yearly ↔ 1/3/12', () {
    test('map đúng 3 gói có enum', () {
      expect(passTypeForMonths(1), 'monthly');
      expect(passTypeForMonths(3), 'quarterly');
      expect(passTypeForMonths(12), 'yearly');
    });

    test('gói 6 tháng → null (bỏ field, desktop fallback months=)', () {
      expect(passTypeForMonths(6), isNull);
    });
  });

  group('isPushableVehicleType — chỉ car/motorbike', () {
    test('car + motorbike được đẩy', () {
      expect(isPushableVehicleType('car'), isTrue);
      expect(isPushableVehicleType('motorbike'), isTrue);
    });

    test('bicycle/e_bike/truck KHÔNG đẩy (desktop chặn import)', () {
      expect(isPushableVehicleType('bicycle'), isFalse);
      expect(isPushableVehicleType('e_bike'), isFalse);
      expect(isPushableVehicleType('truck'), isFalse);
      expect(isPushableVehicleType(''), isFalse);
    });
  });

  group('buildMonthlyPassBody — schema THẬT (MO-031 REAL-CONTRACT v2)', () {
    Map<String, dynamic> body() => buildMonthlyPassBody(
          parkingLotId: 'lot123',
          customerId: 'custABC',
          vehicleId: 'vehXYZ',
          licensePlate: '51h-12345',
          vehicleType: 'car',
          price: 450000,
          startDate: '2026-12-05',
          endDate: '2027-01-05',
          note: '[PENDING_REVIEW] code=MT-1; name=A; phone=09; months=1',
        );

    test('đủ 9 field bắt buộc + status pending + note prefix', () {
      final b = body();
      expect(b['parking_lot'], 'lot123');
      expect(b['customer'], 'custABC');
      expect(b['vehicle'], 'vehXYZ');
      expect(b['license_plate'], '51H-12345'); // UPPERCASE
      expect(b['vehicle_type'], 'car');
      expect(b['price'], 450000);
      expect(b['start_date'], '2026-12-05');
      expect(b['end_date'], '2027-01-05');
      // MO-031: customer chỉ được create status='pending' (active bị chặn).
      expect(b['status'], 'pending');
      expect(b['note'], startsWith('[PENDING_REVIEW]'));
      expect(b.keys.toSet(),
          {'parking_lot', 'customer', 'vehicle', 'license_plate',
           'vehicle_type', 'price', 'start_date', 'end_date',
           'status', 'note'});
    });

    test('KHÔNG có created_by / payment_status / pass_type cũ', () {
      final b = body();
      expect(b.containsKey('created_by'), isFalse);
      expect(b.containsKey('payment_status'), isFalse);
      expect(b.containsKey('payment_method'), isFalse);
      expect(b.containsKey('pass_type'), isFalse);
    });

    test('vehicle BẮT BUỘC (server vehicle* required) + biển normalize', () {
      final b = buildMonthlyPassBody(
        parkingLotId: 'lot123',
        customerId: 'custABC',
        vehicleId: 'vehXYZ',
        licensePlate: '51h 12345',
        vehicleType: 'motorbike',
        price: 100,
        startDate: '2026-12-05',
        endDate: '2027-06-05',
        note: '[PENDING_REVIEW] code=MT-1; name=A; phone=09; months=6',
      );
      expect(b['vehicle'], 'vehXYZ');
      expect(b['license_plate'], '51H12345');
      expect(b['status'], 'pending');
    });

    test('biển số strip space + uppercase', () {
      expect(normalizePlateForPush('51h 123.45'), '51H123.45');
    });
  });

  group('classifyPushStatus — offline giữ cờ, 400 xóa cờ', () {
    test('null (rớt mạng/timeout) → offline', () {
      expect(classifyPushStatus(null), PushFailureKind.offline);
    });

    test('400 → fatal (retry vô ích)', () {
      expect(classifyPushStatus(400), PushFailureKind.fatal);
    });

    test('401/403/404/5xx → retryable (lần mở app sau thử tiếp)', () {
      expect(classifyPushStatus(401), PushFailureKind.retryable);
      expect(classifyPushStatus(403), PushFailureKind.retryable);
      expect(classifyPushStatus(404), PushFailureKind.retryable);
      expect(classifyPushStatus(500), PushFailureKind.retryable);
    });
  });

  group('escapePbFilterValue — mirror desktop escapePbFilter', () {
    test('escape " và \\', () {
      expect(escapePbFilterValue('a"b\\c'), 'a\\"b\\\\c');
    });
  });

  group('monthsBetween — đoán gói từ kỳ hạn (retry vé cũ)', () {
    test('đúng 4 gói chuẩn', () {
      expect(monthsBetween('2026-12-05', '2027-01-05'), 1);
      expect(monthsBetween('2026-12-05', '2027-03-05'), 3);
      expect(monthsBetween('2026-12-05', '2027-06-05'), 6);
      expect(monthsBetween('2026-12-05', '2027-12-05'), 12);
    });

    test('chuỗi lạ/ngược → null', () {
      expect(monthsBetween('05/12/2026', '2027-01-05'), isNull);
      expect(monthsBetween('2026-12-05', 'xx'), isNull);
      expect(monthsBetween('2027-01-05', '2026-12-05'), isNull);
    });
  });

  group('buildVehicleBody — xe best-effort', () {
    test('đủ 3 field bắt buộc + customer optional', () {
      final b = buildVehicleBody(
        licensePlate: '51h-1',
        parkingLotId: 'lot123',
        vehicleType: 'car',
        customerId: 'userABC',
      );
      expect(b['license_plate'], '51H-1');
      expect(b['parking_lot'], 'lot123');
      expect(b['vehicle_type'], 'car');
      expect(b['customer'], 'userABC');
    });
  });
}

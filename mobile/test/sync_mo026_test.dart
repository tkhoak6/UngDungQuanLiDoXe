// MO-026 MOB-1 — unit test cho sync engine (mirror desktop BE-043/046).
//
// Pure Dart, không chạm sqflite/mạng. DB migration (v8) + outbox enqueue +
// worker push/pull verify bằng `flutter analyze` + test thiết bị thật.
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/data/sync_engine.dart';

void main() {
  group('resolveLww — Last-Write-Wins + 60s server-thắng (§2.3)', () {
    test('remote mới hơn hẳn → remote thắng', () {
      expect(
        resolveLww('2026-12-05 10:00:00', '2026-12-05 12:00:00', 'dev-a', null),
        LwwWinner.remote,
      );
    });

    test('local mới hơn hẳn → local thắng', () {
      expect(
        resolveLww('2026-12-05 12:00:00', '2026-12-05 10:00:00', 'dev-a', null),
        LwwWinner.local,
      );
    });

    test('chênh < 60s (đồng hồ lệch) → server thắng kể cả local mới hơn', () {
      expect(
        resolveLww('2026-12-05 10:00:30', '2026-12-05 10:00:00', 'dev-a', null),
        LwwWinner.remote,
      );
    });

    test('bằng nhau → device_id nhỏ thắng', () {
      expect(
        resolveLww('2026-12-05 10:00:00', '2026-12-05 10:00:00', 'ff', '00'),
        LwwWinner.remote,
      );
      expect(
        resolveLww('2026-12-05 10:00:00', '2026-12-05 10:00:00', '00', 'ff'),
        LwwWinner.local,
      );
    });

    test('bằng nhau + thiếu tag remote → remote thắng (deterministic)', () {
      expect(
        resolveLww('2026-12-05 10:00:00', '2026-12-05 10:00:00', 'dev-a', null),
        LwwWinner.remote,
      );
    });

    test('giờ hỏng 1 bên → bên còn lại thắng', () {
      expect(resolveLww('garbage', '2026-12-05 10:00:00', 'd', null),
          LwwWinner.remote);
      expect(resolveLww('2026-12-05 10:00:00', 'garbage', 'd', null),
          LwwWinner.local);
    });
  });

  group('echo-skip (§2.3b)', () {
    test('rút tag DEV từ note', () {
      expect(extractDevTag('[LOCAL:R-1] [DEV:abcdef12]'), 'abcdef12');
    });

    test('đúng máy đẩy → echo', () {
      expect(
          isEchoRecord(
              'note [DEV:abcdef12]', 'abcdef12-0000-0000-0000-000000000000'),
          isTrue);
      expect(isEchoRecord('note không tag', 'abcdef12'), isFalse);
      expect(isEchoRecord('[DEV:00000000]', 'abcdef12'), isFalse);
    });

    test('deviceShortId = 8 ký tự đầu bỏ gạch', () {
      expect(deviceShortId('abcdef12-3456-7890-abcd-ef1234567890'), 'abcdef12');
    });
  });

  group('map enum (§1.1)', () {
    test('zone status lạ → 0 (an toàn)', () {
      expect(pbZoneStatusToLocal('active'), 1);
      expect(pbZoneStatusToLocal('inactive'), 0);
      expect(pbZoneStatusToLocal('weird'), 0);
    });

    test('vehicle lạ (bicycle/…) → both (nới, không chặn xe)', () {
      expect(pbVehicleToLocalAllowed('car'), 'car');
      expect(pbVehicleToLocalAllowed('bicycle'), 'both');
      expect(pbVehicleToLocalAllowed(null), 'both');
    });

    test('spot empty ↔ available', () {
      expect(pbSpotStatusToLocal('empty'), 'available');
      expect(pbSpotStatusToLocal('occupied'), 'occupied');
      expect(localSpotStatusToPb('available'), 'empty');
      expect(localSpotStatusToPb('reserved'), 'reserved');
    });

    test('reservation local lạ → null (không đẩy sai enum)', () {
      expect(localReservationStatusToPb('pending'), 'pending');
      expect(localReservationStatusToPb('completed'), 'checked_in');
      expect(localReservationStatusToPb('active'), isNull);
    });

    test('pull confirmed → pending để check-in ngay (BE-046)', () {
      expect(pbReservationStatusToLocalPull('confirmed'), 'pending');
      expect(pbReservationStatusToLocalPull('checked_in'), 'completed');
      expect(pbReservationStatusToLocalPull('bogus'), isNull);
    });

    test('payment method local → server', () {
      expect(localPaymentMethodToPb('transfer'), 'bank_transfer');
      expect(localPaymentMethodToPb('card'), 'bank_transfer');
      expect(localPaymentMethodToPb('e_wallet'), 'momo');
      expect(localPaymentMethodToPb('cash'), 'cash');
      expect(localPaymentMethodToPb('bogus'), 'cash');
    });
  });

  group('helpers pull', () {
    test('normalizePullDateTime chấp nhận space + ISO', () {
      expect(normalizePullDateTime('2026-12-05 08:00:00'), '2026-12-05 08:00:00');
      expect(normalizePullDateTime('2026-12-05T08:00:00.000Z'),
          '2026-12-05 08:00:00');
      expect(normalizePullDateTime('bogus'), isNull);
    });

    test('deriveZoneCode prefix PB, ≤10 ký tự', () {
      final c = deriveZoneCode('pbc_1317801859xyz');
      expect(c.startsWith('PB'), isTrue);
      expect(c.length, lessThanOrEqualTo(10));
    });

    test('normalizePullPlate UPPERCASE + strip space', () {
      expect(normalizePullPlate(' 51h 12345 '), '51H12345');
    });
  });

  group('thứ tự push + lỗi (§2.2/§2.4)', () {
    test('reference trước transaction sau', () {
      final order = ['payments', 'sessions', 'vehicles', 'passes', 'reservations']
        ..sort((a, b) =>
            pushPriority(a).compareTo(pushPriority(b)));
      expect(order, ['vehicles', 'passes', 'reservations', 'sessions', 'payments']);
    });

    test('entity lạ xếp cuối, 403 là permanent', () {
      expect(pushPriority('zones'), 999);
      expect(isPermanentError(403), isTrue);
      expect(isPermanentError(500), isFalse);
    });
  });
}

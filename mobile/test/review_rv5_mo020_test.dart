// MO-020 (RV-005 fix batch) — unit test cho logic thuần RV5-06→15.
//
// Pure Dart, không chạm sqflite/mạng/platform channel. DB/UI flow
// (sweep txn, check-in gán ô, remember xoay vòng, sync flag) verify bằng
// `flutter analyze` + test thiết bị thật theo contract.
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/core/anpr.dart';
import 'package:parking_mobile/core/reservations.dart';
import 'package:parking_mobile/models/entities.dart';
import 'package:parking_mobile/notifications/notification_content.dart';
import 'package:parking_mobile/notifications/notification_logic.dart';
import 'package:parking_mobile/notifications/notification_scheduler.dart';

void main() {
  group('RV5-10: countdown tới start_time', () {
    test('tương lai → dương, đã qua → âm, sai format → null', () {
      final now = DateTime(2026, 11, 12, 13, 30);
      expect(
        minutesToStart(
            date: '2026-11-12', startTime: '14:00', now: now),
        30,
      );
      expect(
        minutesToStart(
            date: '2026-11-12', startTime: '13:00', now: now),
        -30,
      );
      expect(
        minutesToStart(date: '12/11/2026', startTime: '14:00', now: now),
        isNull,
      );
      expect(
        minutesToStart(date: '2026-11-12', startTime: 'xx', now: now),
        isNull,
      );
    });
  });

  group('RV5-13: hạn E2 = giờ kết thúc + 20p', () {
    test('shiftHm cộng phút, vòng 24h, lỗi → 00:00 + minutes', () {
      expect(shiftHm('14:00', 20), '14:20');
      expect(shiftHm('16:00', 20), '16:20');
      expect(shiftHm('23:50', 20), '00:10');
      expect(shiftHm('xx', 20), '00:20');
    });

    test('e2Copy body ghi hạn tới (không phải giờ bắt đầu)', () {
      final c = e2Copy(
        code: 'R-1',
        zoneCode: 'A',
        startHm: '14:00',
        deadlineHm: '16:20',
      );
      expect(c.body, contains('14:00'));
      expect(c.body, contains('16:20'));
      expect(c.body, isNot(contains('Tới trước 14:00 nếu không')));
    });
  });

  group('RV5-14: E1 summary dedupe', () {
    PassSweepItem item(String code) => PassSweepItem(
          passCode: code,
          plate: '51H-1',
          endDateYmd: '2026-11-15',
          price: 100,
          status: 'active',
        );

    test('summary bị skip khi key tóm tắt đã gửi (mở app lại không bắn)', () {
      final now = DateTime(2026, 11, 12, 7);
      final passes = [item('MT-1'), item('MT-2')];
      final first = planPassSweep(
          passes: passes, now: now, sentKeys: const {});
      expect(first.length, 1);
      final summaryKey = first.first.dedupeKey;
      expect(summaryKey, startsWith('e1.summary.'));
      // Mở app lần 2 với đúng key tóm tắt → im lặng.
      final second = planPassSweep(
          passes: passes, now: now, sentKeys: {summaryKey});
      expect(second, isEmpty);
    });

    test('summary đánh dấu luôn key riêng từng vé (alsoMark)', () {
      final now = DateTime(2026, 11, 12, 7);
      final out = planPassSweep(
        passes: [item('MT-1'), item('MT-2')],
        now: now,
        sentKeys: const {},
      );
      expect(out.length, 1);
      expect(
        out.first.alsoMark,
        containsAll([
          'e1.MT-1.2026-11-15.d3',
          'e1.MT-2.2026-11-15.d3',
        ]),
      );
      // Lẻ từng vé vẫn bắn khi chưa gửi.
      final single = planPassSweep(
          passes: [item('MT-3')], now: now, sentKeys: const {});
      expect(single.length, 1);
      expect(single.first.alsoMark, isEmpty);
    });
  });

  group('RV5-11: ANPR 3 mảnh + lọc dòng rác', () {
    test('OCR tách 3 mảnh "51H/123/45" vẫn ghép được', () {
      expect(Anpr.extractCandidates('51H\n123\n45'), ['51H12345']);
      expect(Anpr.extractCandidates('51H\n123\n45\nXYZ'), ['51H12345']);
    });

    test('isJunkLine: giờ/ngày/mảnh 1 ký tự là rác, biển thật giữ lại', () {
      expect(Anpr.isJunkLine('12:30'), isTrue);
      expect(Anpr.isJunkLine('2026-11-12'), isTrue);
      expect(Anpr.isJunkLine('A'), isTrue);
      expect(Anpr.isJunkLine('   '), isTrue);
      // Mảnh 2 ký tự giữ lại để ghép 3 mảnh ("51H/123/45").
      expect(Anpr.isJunkLine('45'), isFalse);
      expect(Anpr.isJunkLine('51H-12345'), isFalse);
      expect(Anpr.isJunkLine('HELLOWORLD'), isFalse);
    });

    test('bestEffort bỏ dòng giờ trước khi prefill', () {
      expect(
        Anpr.bestEffort('12:30\n51H-12345'),
        '51H12345',
      );
      // Toàn rác → fallback dòng đầu (không mất text cho user sửa).
      expect(Anpr.bestEffort('12:30'), '1230');
      // Hành vi cũ giữ nguyên: dòng chữ đầu tiên, cắt 10.
      expect(Anpr.bestEffort('\n  65-ab \n829.65'), '65AB');
      expect(Anpr.bestEffort('HELLOWORLD!!!'), 'HELLOWORLD');
      expect(Anpr.bestEffort(''), isEmpty);
    });

    test('2 biển kề dòng không tạo ứng viên ảo (hồi quy MO-017)', () {
      expect(
        Anpr.extractCandidates('29AB12345\n51H12345'),
        ['29AB12345', '51H12345'],
      );
      expect(Anpr.extractCandidates('VIETNAM\n51H-12345\nXYZ'), ['51H12345']);
    });
  });

  group('RV5-06: ZoneAvailability có reservedSpots (default 0)', () {
    test('constructor cũ không vỡ, fromMap thiếu cột → 0', () {
      const z = ZoneAvailability(
        zoneId: 1,
        zoneCode: 'A',
        freeSpots: 5,
        occupiedSpots: 1,
        maintenanceSpots: 0,
        capacity: 6,
      );
      expect(z.reservedSpots, 0);
      final m = ZoneAvailability.fromMap({
        'zone_id': 1,
        'zone_code': 'A',
        'free_spots': 5,
        'occupied_spots': 1,
        'maintenance_spots': 0,
        'capacity': 6,
      });
      expect(m.reservedSpots, 0);
    });
  });
}

// MO-024 — unit test cho QA-3 + QA-4 (nối DS-024 / design-qa-03).
//
// Pure Dart (không pump widget, không chạm sqflite/mạng): mapping snackbar
// trung thực theo kết quả đẩy thật + default cờ pending của PassRow.
// Flow DB/UI (badge "Chờ mạng", selector loại xe, retry mở app) verify bằng
// `flutter analyze` + test thiết bị thật theo contract.
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/models/entities.dart';
import 'package:parking_mobile/repos/pass_push_repo.dart';
import 'package:parking_mobile/screens/customer_more.dart';

void main() {
  group('passPushFeedback — QA-3: snackbar phản ánh đúng trạng thái push', () {
    test('pushed → báo đã gửi quầy, hết pending', () {
      final fb = passPushFeedback(PassPushResult.pushed);
      expect(fb.stillPending, isFalse);
      expect(fb.text, contains('Đã gửi tới quầy'));
    });

    test('offline → đã lưu máy + tự gửi khi có mạng, còn pending', () {
      final fb = passPushFeedback(PassPushResult.offline);
      expect(fb.stillPending, isTrue);
      expect(fb.text, contains('Đã lưu trên máy'));
      expect(fb.text, contains('quầy chưa thấy'));
      expect(fb.text, contains('tự gửi khi có mạng'));
    });

    test('chưa phiên / chưa cấu hình bãi / lỗi server → pending như offline',
        () {
      for (final r in [
        PassPushResult.skippedNoSession,
        PassPushResult.skippedNoLot,
        PassPushResult.serverError,
      ]) {
        final fb = passPushFeedback(r);
        expect(fb.stillPending, isTrue, reason: '$r phải còn pending');
        expect(fb.text, contains('Đã lưu trên máy'));
      }
    });

    test('xe lạ → chặn push + báo rõ quầy xử lý tay (không gửi sai)', () {
      final fb = passPushFeedback(PassPushResult.skippedVehicleType);
      expect(fb.stillPending, isFalse);
      expect(fb.text, contains('quầy xử lý tay'));
    });

    test('fatal (server 400) → giữ vé local, hẹn đối soát tại quầy', () {
      final fb = passPushFeedback(PassPushResult.fatal);
      expect(fb.stillPending, isFalse);
      expect(fb.text, contains('Đã lưu trên máy'));
      expect(fb.text, contains('quầy'));
    });

    test('không có copy nào màu đỏ / chữ lỗi — toàn neutral', () {
      for (final r in PassPushResult.values) {
        final text = passPushFeedback(r).text.toLowerCase();
        expect(text, isNot(contains('lỗi')));
        expect(text, isNot(contains('thất bại')));
        expect(text, isNot(contains('không gửi được')));
      }
    });
  });

  group('PassRow.remotePushPending — QA-3: badge chờ mạng', () {
    test('default false (vé cũ / đã đẩy — không hiện badge)', () {
      const p = PassRow(
        id: 1,
        passCode: 'MT-1',
        licensePlate: '51H12345',
        zoneCode: 'A',
        startDate: '2026-12-01',
        endDate: '2027-01-01',
        price: 100000,
        status: 'pending',
      );
      expect(p.remotePushPending, isFalse);
    });

    test('vé mới giữ được cờ true (hiện badge "Chờ mạng")', () {
      const p = PassRow(
        id: 2,
        passCode: 'MT-2',
        licensePlate: '51H12345',
        zoneCode: 'A',
        startDate: '2026-12-01',
        endDate: '2027-01-01',
        price: 100000,
        status: 'pending',
        remotePushPending: true,
      );
      expect(p.remotePushPending, isTrue);
    });
  });
}

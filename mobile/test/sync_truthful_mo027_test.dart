// MO-027 — unit test cho hiển thị sync trung thực (DS-027 §1/§2a/§3-mobile).
//
// Pure Dart: `syncLineText` + `zonePriceLabel` trong `lib/state/providers.dart`.
// Không chạm sqflite/mạng. Gate persist (sync_kv) + pending count (outbox)
// verify bằng `flutter analyze` + test thiết bị thật (cần DB + PB staging).
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/state/providers.dart';

void main() {
  group('syncLineText — P1 trung thực (DS-027 §1)', () {
    test('chưa sync lần nào → dòng offline', () {
      expect(
        syncLineText(at: null, offline: true),
        'Ngoại tuyến — sẽ đồng bộ khi có mạng.',
      );
    });

    test('online + có giờ → "Đã đồng bộ HH:MM"', () {
      final at = DateTime(2026, 12, 5, 9, 7);
      expect(
        syncLineText(at: at, offline: false),
        'Đã đồng bộ 09:07.',
      );
    });

    test('offline + giờ cũ → "lần cuối lúc HH:MM", không giả vờ mới', () {
      final at = DateTime(2026, 12, 5, 7, 30);
      final s = syncLineText(at: at, offline: true);
      expect(s.contains('lần cuối lúc 07:30'), true);
      expect(s.startsWith('Ngoại tuyến'), true);
      expect(s.contains('Đã đồng bộ'), false);
    });

    test('pending > 0 → "Còn N thay đổi chưa gửi"', () {
      final at = DateTime(2026, 12, 5, 9, 7);
      expect(
        syncLineText(at: at, offline: false, pending: 3),
        'Đã đồng bộ 09:07. Còn 3 thay đổi chưa gửi.',
      );
      expect(
        syncLineText(at: null, offline: true, pending: 2),
        'Ngoại tuyến — sẽ đồng bộ khi có mạng. Còn 2 thay đổi chưa gửi.',
      );
    });

    test('pending = 0 → không hậu tố', () {
      final at = DateTime(2026, 12, 5, 9, 7);
      expect(syncLineText(at: at, offline: false, pending: 0).contains('Còn'), false);
    });
  });

  group('zonePriceLabel — P2a không render 0₫/giờ (DS-027 §2a)', () {
    test('giá 0 (zone pull) → "Liên hệ quầy"', () {
      expect(zonePriceLabel(code: 'A', pricePerHour: 0), 'Khu A · Liên hệ quầy');
    });

    test('giá âm → "Liên hệ quầy"', () {
      expect(zonePriceLabel(code: 'B', pricePerHour: -5), 'Khu B · Liên hệ quầy');
    });

    test('giá dương → giữ "X ₫/giờ"', () {
      expect(zonePriceLabel(code: 'A', pricePerHour: 5000), 'Khu A · 5.000 ₫/giờ');
    });
  });
}

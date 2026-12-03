// MO-022 — chuẩn chữ tên khu + legend (nối FE-040).
//
// Pure Dart: assert map seed/migration trong AppDb khớp hợp đồng chữ,
// không chạm sqflite (chỉ đọc static const, không gọi `.db`).
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/db/app_db.dart';

void main() {
  group('MO-022: seed 3 tên khu có dấu (cài mới đúng luôn)', () {
    test('zoneSeedNames khớp hợp đồng chữ FE-040', () {
      expect(AppDb.zoneSeedNames['A'], 'Khu A - Ô Tô');
      expect(AppDb.zoneSeedNames['B'], 'Khu B - Xe Máy');
      expect(AppDb.zoneSeedNames['C'], 'Khu C - Hỗn Hợp');
      expect(AppDb.zoneSeedNames.length, 3);
    });

    test('legacy map giữ đúng 3 giá trị seed cũ (để migration WHERE khớp)', () {
      expect(AppDb.zoneLegacyNames['A'], 'Khu A - O to');
      expect(AppDb.zoneLegacyNames['B'], 'Khu B - Xe may');
      expect(AppDb.zoneLegacyNames['C'], 'Khu C - Hon hop');
    });

    test('seed mới khác legacy (migration có việc để làm)', () {
      for (final code in ['A', 'B', 'C']) {
        expect(AppDb.zoneSeedNames[code],
            isNot(equals(AppDb.zoneLegacyNames[code])));
      }
    });
  });
}

// MO-021 (NEW-QA-M1) — sweep so local–local, hết trễ ~7h do UTC.
//
// `expires_at` ghi bằng `stampOf(DateTime.now())` (giờ tường local) nên
// predicate sweep phải dùng cùng hệ giờ. Test này dùng FakeDb ghi lại SQL:
//  - sweep KHÔNG còn chứa `datetime('now')` (UTC) trong câu lệnh;
//  - now local được truyền làm param `?` cho cả SELECT lẫn UPDATE;
//  - case lệch múi giờ VN (UTC+7): mã hết hạn thật 1p trước (local) thì
//    predicate local nổ, còn predicate UTC cũ (`local - 7h`) thì trượt
//    (đúng bug cũ: giữ ô ma + E2 bắn thừa ~7h);
//  - mã vừa sweep được trả về để caller hủy alarm E2 (giữ nguyên MO-020).
import 'package:flutter_test/flutter_test.dart';

import 'package:parking_mobile/core/reservations.dart';
import 'package:parking_mobile/db/app_db.dart';
import 'package:parking_mobile/repos/customer_repo.dart';

/// Fake tối thiểu cho `dynamic d` của sweepExpired: chỉ cần rawQuery,
/// rawUpdate, update với đúng chữ ký sqflite. Lọc `expires_at < ?` bằng
/// so sánh chuỗi (định dạng stamp sortable `YYYY-MM-DD HH:MM:SS`).
class FakeDb {
  FakeDb(this.reservations);

  /// Mỗi row: {'code': String, 'spot_id': int?, 'expires_at': String}.
  final List<Map<String, Object?>> reservations;

  final List<String> sqlLog = [];
  final List<List<Object?>> argLog = [];
  final List<Map<String, Object?>> spotUpdates = [];

  Future<List<Map<String, Object?>>> rawQuery(
      String sql, [List<Object?>? args]) async {
    sqlLog.add(sql);
    argLog.add(args ?? const []);
    final now = (args ?? const []).isNotEmpty
        ? args!.first as String
        : '9999-12-31 23:59:59';
    return reservations
        .where((r) =>
            (r['status'] as String) == 'pending' &&
            (r['expires_at'] as String).compareTo(now) < 0)
        .map((r) => {'code': r['code'], 'spot_id': r['spot_id']})
        .toList();
  }

  Future<int> rawUpdate(String sql, [List<Object?>? args]) async {
    sqlLog.add(sql);
    argLog.add(args ?? const []);
    final now = (args ?? const []).isNotEmpty
        ? args!.first as String
        : '9999-12-31 23:59:59';
    var n = 0;
    for (final r in reservations) {
      if ((r['status'] as String) == 'pending' &&
          (r['expires_at'] as String).compareTo(now) < 0) {
        r['status'] = 'expired';
        n++;
      }
    }
    return n;
  }

  Future<int> update(String table,
      Map<String, Object?> values, {
        String? where,
        List<Object?>? whereArgs,
      }) async {
    spotUpdates.add({
      'table': table,
      'values': values,
      'where': where,
      'whereArgs': whereArgs,
    });
    return 1;
  }
}

void main() {
  group('MO-021 NEW-QA-M1: sweep dùng giờ tường local', () {
    test('SQL không còn datetime(now) UTC, now local đi theo param ?', () async {
      final db = FakeDb([
        {
          'code': 'R-1',
          'spot_id': 7,
          'expires_at': '2026-11-12 10:00:00',
          'status': 'pending',
        },
      ]);
      final repo = CustomerRepo(AppDb.instance);
      // Gọi sweep trên repo nhưng với FakeDb: sweepExpired chỉ dùng `d`
      // được truyền vào, không chạm `_db` nên không cần SQLite thật.
      final codes = await repo.sweepExpired(db, nowLocal: '2026-11-12 10:01:00');

      expect(codes, ['R-1']);
      for (final sql in db.sqlLog) {
        expect(sql, isNot(contains("datetime('now')")));
        expect(sql, contains('expires_at < ?'));
      }
      // Cả SELECT lẫn UPDATE đều nhận cùng now local.
      expect(
        db.argLog,
        everyElement(equals(['2026-11-12 10:01:00'])),
      );
      // Ô reserved được trả về available → E2 của mã vừa sweep vẫn hủy
      // được ở caller (MO-020 giữ nguyên: codes trả về).
      expect(db.spotUpdates.single['table'], 'parking_spots');
      expect(
        (db.spotUpdates.single['values'] as Map)['status'],
        'available',
      );
    });

    test('lệch múi giờ VN: hết hạn thật 1p (local) thì sweep nổ ngay', () async {
      // expires_at local = 10:00, giờ máy local = 10:01 → đã hết hạn thật.
      // Predicate UTC cũ so với 03:01 (local - 7h) sẽ TRƯỢT (bug cũ trễ 7h).
      const expiredLocal = '2026-11-12 10:00:00';
      const nowLocal = '2026-11-12 10:01:00';
      const nowUtcOld = '2026-11-12 03:01:00'; // datetime('now') cũ ở VN

      FakeDb seed() => FakeDb([
            {
              'code': 'R-TZ',
              'spot_id': 3,
              'expires_at': expiredLocal,
              'status': 'pending',
            },
          ]);
      final repo = CustomerRepo(AppDb.instance);

      final fixed = await repo.sweepExpired(seed(), nowLocal: nowLocal);
      expect(fixed, ['R-TZ'], reason: 'local–local phải nổ ngay khi quá hạn');

      final missedByOldUtc =
          await repo.sweepExpired(seed(), nowLocal: nowUtcOld);
      expect(missedByOldUtc, isEmpty,
          reason: 'predicate UTC cũ trượt mã đã hết hạn thật (bug NEW-QA-M1)');
    });

    test('mặc định (không truyền nowLocal) dùng stampOf(DateTime.now())',
        () async {
      final db = FakeDb([]);
      final repo = CustomerRepo(AppDb.instance);
      await repo.sweepExpired(db);
      expect(db.sqlLog, isNotEmpty);
      final passed = db.argLog.first.first as String;
      // Định dạng stamp local `YYYY-MM-DD HH:MM:SS`, lệch giờ máy < 2 phút.
      final parsed = DateTime.tryParse(passed.replaceAll(' ', 'T'));
      expect(parsed, isNotNull);
      expect(
        parsed!.difference(DateTime.now()).inMinutes.abs(),
        lessThanOrEqualTo(2),
      );
      expect(passed, stampOf(parsed));
    });

    test('không có mã hết hạn → không UPDATE, trả về rỗng', () async {
      final db = FakeDb([
        {
          'code': 'R-FUTURE',
          'spot_id': 9,
          'expires_at': '2026-11-12 12:00:00',
          'status': 'pending',
        },
      ]);
      final repo = CustomerRepo(AppDb.instance);
      final codes =
          await repo.sweepExpired(db, nowLocal: '2026-11-12 10:01:00');
      expect(codes, isEmpty);
      expect(db.spotUpdates, isEmpty);
      expect(
        db.sqlLog.where((s) => s.startsWith('UPDATE')),
        isEmpty,
      );
    });
  });
}

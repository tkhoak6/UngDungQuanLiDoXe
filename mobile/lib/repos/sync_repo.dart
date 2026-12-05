import 'dart:async';
import 'dart:convert';
import 'dart:developer' as dev;
import 'dart:io';
import 'dart:math';

import 'package:pocketbase/pocketbase.dart';
import 'package:sqflite/sqflite.dart';

import '../data/pb_client.dart';
import '../data/remote_pass_push.dart';
import '../data/server_identity.dart';
import '../data/sync_engine.dart';
import '../db/app_db.dart';
import '../models/entities.dart';
import 'server_profile_repo.dart';

/// MO-026 MOB-1 — Worker đồng bộ mobile (mirror desktop BE-043→046, thu gọn).
///
/// - PUSH: đọc `sync_outbox` pending theo thứ tự §2.4 ([mobilePushOrder]),
///   POST/PATCH lên PocketBase, đánh synced + lưu `sync_idmap` (idempotency —
///   retry không tạo trùng). 403 → `[PERMANENT]` (không retry vô hạn);
///   400 → fatal (xóa pending, giữ local); rớt mạng → giữ pending.
/// - PULL: `zones`+`spots` read-only; `vehicles`/`passes`/`reservations`/
///   `sessions`/`payments` của chính SĐT mình (filter lot + customer).
///   LWW 60s server-thắng + echo-skip + spot derived (mirror sync_engine).
/// - Best-effort tuyệt đối: KHÔNG bao giờ throw ra UI; offline → giữ pending,
///   KHÔNG banner đỏ (caller hiện dòng trạng thái xám).
class SyncRepo {
  SyncRepo(this._db, this._pbLoader);

  final AppDb _db;
  final Future<PbClient?> Function() _pbLoader;

  /// Ghi 1 row outbox trong CÙNG transaction nghiệp vụ (coalesce: row pending
  /// cũ cùng (entity, entity_id) → UPDATE payload, mirror BE-045).
  /// Không bao giờ throw (bọc trong repo gọi — bảng sync có thể chưa migrate).
  static Future<void> enqueue(
    DatabaseExecutor txn, {
    required String entity,
    required int entityId,
    String op = 'upsert',
    Map<String, dynamic>? payload,
  }) async {
    try {
      final body = jsonEncode(payload ?? <String, dynamic>{});
      final n = await txn.update(
        'sync_outbox',
        {
          'op': op,
          'payload': body,
          'created_at': _stamp(),
          'attempts': 0,
          'last_error': null,
        },
        where: 'entity = ? AND entity_id = ? AND synced_at IS NULL',
        whereArgs: [entity, entityId],
      );
      if (n == 0) {
        try {
          await txn.insert('sync_outbox', {
            'entity': entity,
            'entity_id': entityId,
            'op': op,
            'payload': body,
          });
        } catch (_) {
          // Đua coalesce (UNIQUE partial) → update lại.
          await txn.update(
            'sync_outbox',
            {'op': op, 'payload': body, 'last_error': null},
            where: 'entity = ? AND entity_id = ? AND synced_at IS NULL',
            whereArgs: [entity, entityId],
          );
        }
      }
    } catch (_) {
      // Bảng sync chưa migrate (DB cũ) → bỏ qua, nghiệp vụ local vẫn xong.
    }
  }

  /// Device id ổn định của máy (lưu `sync_kv.device_id`, sinh 1 lần).
  Future<String> deviceId() async {
    try {
      final d = await _db.db;
      final rows = await d.query('sync_kv',
          where: 'k = ?', whereArgs: ['device_id'], limit: 1);
      if (rows.isNotEmpty) {
        final v = (rows.first['v'] as String?) ?? '';
        if (v.isNotEmpty) return v;
      }
      final rnd = Random.secure();
      final hex =
          List.generate(32, (_) => rnd.nextInt(16).toRadixString(16)).join();
      final id =
          '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
      await d.insert('sync_kv', {'k': 'device_id', 'v': id});
      return id;
    } catch (_) {
      return 'mobile-local';
    }
  }

  /// Đếm outbox còn pending (mirror desktop `getPendingCount`, DS-027 §1c).
  /// Không throw — bảng chưa migrate → 0.
  Future<int> pendingOutboxCount() async {
    try {
      final d = await _db.db;
      final r = await d.rawQuery(
          "SELECT COUNT(*) AS c FROM sync_outbox WHERE synced_at IS NULL AND (last_error IS NULL OR last_error NOT LIKE '[PERMANENT]%')");
      return ((r.first['c'] as int?) ?? 0);
    } catch (_) {
      return 0;
    }
  }

  /// Cờ gate lite persist trong `sync_kv` (MO-027 P3 — không reset im lặng
  /// sang vòng sau). Mở khóa khi 1 payment đẩy thành công.
  Future<bool> _getPayBlockedFlag() async {
    try {
      final d = await _db.db;
      final rows = await d.query('sync_kv',
          where: 'k = ?', whereArgs: ['pay_blocked'], limit: 1);
      if (rows.isEmpty) return false;
      return ((rows.first['v'] as String?) ?? '') == '1';
    } catch (_) {
      return false;
    }
  }

  Future<void> _setPayBlockedFlag(bool blocked) async {
    try {
      final d = await _db.db;
      if (blocked) {
        await d.insert('sync_kv', {'k': 'pay_blocked', 'v': '1'},
            conflictAlgorithm: ConflictAlgorithm.replace);
      } else {
        await d.delete('sync_kv', where: 'k = ?', whereArgs: ['pay_blocked']);
      }
    } catch (_) {}
  }

  /// Chạy 1 vòng push + pull. Không throw — mọi lỗi → [SyncResult] offline.
  /// [user] null (guest) → chỉ pull zones/spots công khai, bỏ qua mine-only.
  Future<SyncResult> syncNow({AppUser? user}) async {
    final PbClient? pb;
    try {
      pb = await _pbLoader().timeout(const Duration(seconds: 8));
    } catch (_) {
      return const SyncResult(offline: true);
    }
    if (pb == null) return const SyncResult(offline: true);
    try {
      final ok = await pb.client
          .collection('users')
          .authRefresh()
          .timeout(PbClient.rpcTimeout)
          .then((_) => true);
      if (!ok) return const SyncResult(offline: true);
    } on TimeoutException {
      return const SyncResult(offline: true);
    } on SocketException {
      return const SyncResult(offline: true);
    } on ClientException catch (e) {
      if (e.statusCode == 401) return const SyncResult(offline: true);
      // Lỗi khác (403/404/5xx khi refresh) → coi như offline đợt này.
      return const SyncResult(offline: true);
    } catch (_) {
      return const SyncResult(offline: true);
    }
    final lot = pb.parkingLotId;
    if (lot == null || lot.isEmpty) return const SyncResult(offline: true);
    final customerId = pb.client.authStore.record?.id;
    if (customerId == null || customerId.isEmpty) {
      return const SyncResult(offline: true);
    }

    final devId = await deviceId();
    var pushed = 0;
    var pulled = 0;
    var pullOk = 0;
    var pullFailed = 0;
    var payBlocked = await _getPayBlockedFlag();
    try {
      final pr = await _pushAll(pb,
          lot: lot,
          customerId: customerId,
          devId: devId,
          authUserId: customerId,
          user: user);
      pushed = pr.pushed;
      payBlocked = pr.payBlocked;
    } catch (_) {
      // Push fail 1 phần — pull vẫn chạy (không chặn UI).
      payBlocked = await _getPayBlockedFlag();
    }
    try {
      final lr = await _pullAll(pb,
          lot: lot, customerId: customerId, devId: devId, user: user);
      pulled = lr.pulled;
      pullOk = lr.ok;
      pullFailed = lr.failed;
    } catch (_) {
      // Pull fail toàn bộ ở tầng _pullAll (hiếm — từng collection đã nuốt
      // lỗi riêng) → coi như không collection nào thành công.
      pullFailed += 1;
    }
    final pending = await pendingOutboxCount();
    // MO-027 P1 (DS-027 §1 a/a2): CHỈ đóng dấu `at = now` khi ≥1 collection
    // pull không lỗi. Vòng thất bại toàn phần (mất mạng giữa chừng sau auth,
    // PB 500/timeout từng collection) KHÔNG được đóng dấu mới — caller giữ
    // `at` cũ và hiện dòng "lúc HH:MM" (trung thực, không success giả).
    // `failed > 0` phân biệt "kéo về 0 vì lỗi" với "kéo về 0 vì không có gì mới".
    if (pullOk == 0) {
      return SyncResult(
          offline: true,
          pushed: pushed,
          pulled: pulled,
          failed: pullFailed,
          payBlocked: payBlocked,
          pending: pending);
    }
    return SyncResult(
        offline: false,
        pushed: pushed,
        pulled: pulled,
        failed: pullFailed,
        payBlocked: payBlocked,
        pending: pending,
        at: DateTime.now());
  }

  // ---------------- PUSH ----------------

  /// Đẩy outbox theo thứ tự §2.4. Trả số row đã synced + cờ gate lite
  /// (đã persist — xem [_getPayBlockedFlag]).
  /// MO-031 — đảm bảo profile server sau login/register (public để
  /// `app.dart` gọi best-effort sau login). Null = deferred (thiếu
  /// lot/offline/lỗi — giữ message cũ, KHÔNG báo đỏ).
  Future<String?> ensureServerProfile(AppUser user) async {
    final PbClient? pb;
    try {
      pb = await _pbLoader().timeout(const Duration(seconds: 8));
    } catch (_) {
      return null;
    }
    if (pb == null || !pb.hasSession) return null;
    final authId = pb.client.authStore.record?.id;
    if (authId == null || authId.isEmpty) return null;
    return ServerProfileRepo(_db, _pbLoader)
        .ensureServerCustomer(user: user, authUserId: authId);
  }

  Future<({int pushed, bool payBlocked})> _pushAll(
    PbClient pb, {
    required String lot,
    required String customerId,
    required String devId,
    required String authUserId,
    AppUser? user,
  }) async {
    final persistedBlocked = await _getPayBlockedFlag();
    final d = await _db.db;
    late List<Map<String, Object?>> rows;
    try {
      rows = await d.query('sync_outbox',
          where: 'synced_at IS NULL AND (last_error IS NULL OR last_error NOT LIKE ?)',
          whereArgs: ['[PERMANENT]%'],
          orderBy: 'id',
          limit: 100);
    } catch (_) {
      return (pushed: 0, payBlocked: persistedBlocked); // Chưa migrate → chưa có gì để đẩy.
    }
    if (rows.isEmpty) return (pushed: 0, payBlocked: persistedBlocked);
    rows.sort((a, b) {
      final pa = pushPriority(a['entity'] as String);
      final pb2 = pushPriority(b['entity'] as String);
      if (pa != pb2) return pa.compareTo(pb2);
      return (a['id'] as int).compareTo(b['id'] as int);
    });
    var ok = 0;
    var payFails = 0;
    // MO-027 P3 (DS-027 §3): gate lite PERSIST qua các vòng (sync_kv),
    // không còn là biến local reset im lặng. Khi đã khóa, bỏ qua payments
    // cho tới khi 1 payment đẩy thành công (mở khóa) — thu ngân thấy dòng
    // vàng trong SyncStatusLine suốt thời gian khóa.
    var payBlocked = persistedBlocked;
    // MO-031: profile cha cho vehicles/passes (REAL-CONTRACT v2).
    // Null (thiếu lot/offline/lỗi) → 2 nhóm này deferred từng row, các
    // nhóm khác vẫn đẩy bình thường.
    String? serverCustomerId;
    if (user != null) {
      serverCustomerId = await ServerProfileRepo(_db, _pbLoader)
          .ensureServerCustomer(user: user, authUserId: authUserId);
    }
    for (final r in rows) {
      final id = r['id'] as int;
      final entity = r['entity'] as String;
      if (entity == 'payments' && payBlocked) continue;
      // Thiếu dependency (cha chưa map) → để lại, retry batch sau (§2.4).
      final res = await _pushOne(pb, d,
          rowId: id,
          entity: entity,
          entityId: r['entity_id'] as int,
          lot: lot,
          customerId: customerId,
          devId: devId,
          authUserId: authUserId,
          serverCustomerId: serverCustomerId);
      if (res == _PushOutcome.pushed) {
        ok++;
        if (entity == 'payments') {
          payFails = 0;
          if (payBlocked) {
            // 1 payment qua được → mở khóa, xóa cờ persist.
            payBlocked = false;
            await _setPayBlockedFlag(false);
          }
        }
      } else if (res == _PushOutcome.offline) {
        break; // Rớt mạng giữa chừng → dừng, lần sau thử tiếp.
      } else if (res == _PushOutcome.deferred) {
        continue; // Thiếu cha → batch sau.
      } else if (entity == 'payments' && res == _PushOutcome.error) {
        payFails++;
        // Money-safety gate (lite, mirror BE-045): 3 lỗi payment liên tiếp
        // → khóa nhóm payments (giữ pending, không xóa local), persist cờ.
        if (payFails >= 3 && !payBlocked) {
          payBlocked = true;
          await _setPayBlockedFlag(true);
        }
      }
    }
    return (pushed: ok, payBlocked: payBlocked);
  }

  Future<_PushOutcome> _pushOne(
    PbClient pb,
    Database d, {
    required int rowId,
    required String entity,
    required int entityId,
    required String lot,
    required String customerId,
    required String devId,
    required String authUserId,
    String? serverCustomerId,
  }) async {
    try {
      switch (entity) {
        case 'vehicles':
          return await _pushVehicle(pb, d,
              rowId: rowId, localId: entityId, lot: lot, customerId: customerId, devId: devId, authUserId: authUserId, serverCustomerId: serverCustomerId);
        case 'passes':
          return await _pushPass(pb, d,
              rowId: rowId, localId: entityId, lot: lot, customerId: customerId, devId: devId, authUserId: authUserId, serverCustomerId: serverCustomerId);
        case 'reservations':
          return await _pushReservation(pb, d,
              rowId: rowId, localId: entityId, lot: lot, customerId: customerId, devId: devId);
        case 'sessions':
          return await _pushSession(pb, d,
              rowId: rowId, localId: entityId, lot: lot, customerId: customerId, devId: devId);
        case 'payments':
          return await _pushPayment(pb, d,
              rowId: rowId, localId: entityId, lot: lot, customerId: customerId, devId: devId);
        default:
          // zones/spots/users/shifts/attendance: mobile không push (read-only
          // / out-of-scope MOB-1) → đánh synced để không kẹt queue.
          await _markSynced(d, rowId, note: '[SKIP] mobile-readonly');
          return _PushOutcome.pushed;
      }
    } on TimeoutException {
      return _PushOutcome.offline;
    } on SocketException {
      return _PushOutcome.offline;
    } on ClientException catch (e) {
      if (e.statusCode == 403) {
        await _markError(d, rowId, '[PERMANENT] 403 ${e.toString()}', synced: true);
        return _PushOutcome.error;
      }
      if (e.statusCode == 400) {
        // Fatal: retry vô ích → xóa pending, giữ local (quầy xử lý tay).
        await _markError(d, rowId, '[FATAL] 400 ${e.toString()}', synced: true);
        await _clearLocalFlag(d, entity, entityId);
        return _PushOutcome.error;
      }
      await _markError(d, rowId, '${e.statusCode} ${e.toString()}');
      return _PushOutcome.error;
    } catch (e) {
      await _markError(d, rowId, '$e');
      return _PushOutcome.error;
    }
  }

  Future<String?> _remoteId(Database d, String entity, int localId) async {
    try {
      final rows = await d.query('sync_idmap',
          where: 'entity = ? AND local_id = ?',
          whereArgs: [entity, localId],
          limit: 1);
      if (rows.isEmpty) return null;
      return rows.first['remote_id'] as String?;
    } catch (_) {
      return null;
    }
  }

  Future<void> _saveIdmap(Database d, String entity, int localId, String remoteId) async {
    try {
      await d.insert('sync_idmap',
          {'entity': entity, 'local_id': localId, 'remote_id': remoteId},
          conflictAlgorithm: ConflictAlgorithm.replace);
    } catch (_) {}
  }

  Future<void> _markSynced(Database d, int rowId, {String? note}) async {
    try {
      await d.update(
          'sync_outbox',
          {
            'synced_at': _stamp(),
            'attempts': 0,
            if (note != null) 'last_error': note,
          },
          where: 'id = ?',
          whereArgs: [rowId]);
    } catch (_) {}
  }

  Future<void> _markError(Database d, int rowId, String err, {bool synced = false}) async {
    try {
      await d.rawUpdate(
          "UPDATE sync_outbox SET attempts = attempts + 1, last_error = ?, synced_at = CASE WHEN ? = 1 THEN ${_nowSql()} ELSE synced_at END WHERE id = ?",
          [err.substring(0, err.length > 500 ? 500 : err.length), synced ? 1 : 0, rowId]);
    } catch (_) {}
  }

  static String _nowSql() => "datetime('now')";

  /// Sau khi outbox synced/fatal → tắt cờ local tương ứng (đỡ hiển thị pending).
  Future<void> _clearLocalFlag(Database d, String entity, int localId) async {
    try {
      switch (entity) {
        case 'passes':
          await d.update('monthly_passes', {'remote_push_pending': 0},
              where: 'id = ?', whereArgs: [localId]);
        case 'sessions':
          await d.update('parking_sessions', {'pending_sync': 0},
              where: 'id = ?', whereArgs: [localId]);
        case 'payments':
          await d.update('payments', {'pending_sync': 0},
              where: 'id = ?', whereArgs: [localId]);
        case 'reservations':
          await d.update('reservations', {'pending_sync': 0},
              where: 'id = ?', whereArgs: [localId]);
      }
    } catch (_) {}
  }

  Future<_PushOutcome> _pushVehicle(
    PbClient pb,
    Database d, {
    required int rowId,
    required int localId,
    required String lot,
    required String customerId,
    required String devId,
    required String authUserId,
    String? serverCustomerId,
  }) async {
    final rows =
        await d.query('vehicles', where: 'id = ?', whereArgs: [localId], limit: 1);
    if (rows.isEmpty) {
      await _markSynced(d, rowId, note: '[SKIP] vehicle gone');
      return _PushOutcome.pushed;
    }
    final v = rows.first;
    final plate = normalizePlateForPush((v['license_plate'] as String?) ?? '');
    final vtype = (v['vehicle_type'] as String?) ?? '';
    if (plate.isEmpty || !isPushableVehicleType(vtype)) {
      await _markSynced(d, rowId, note: '[SKIP] vehicle-type');
      return _PushOutcome.pushed;
    }
    // MO-031: xe server cần cha `customers` — thiếu → deferred retry.
    if (serverCustomerId == null || serverCustomerId.isEmpty) {
      return _PushOutcome.deferred;
    }
    final existing = await _remoteId(d, 'vehicles', localId);
    final body = buildVehicleBody(
      licensePlate: plate,
      parkingLotId: lot,
      vehicleType: vtype,
      customerId: serverCustomerId,
    );
    final rec = existing == null
        ? await pb.client.collection('vehicles').create(body: body).timeout(PbClient.rpcTimeout)
        : await _patchOrCreate(pb, collection: 'vehicles', remoteId: existing, body: body);
    await _saveIdmap(d, 'vehicles', localId, rec.id);
    await _markSynced(d, rowId);
    return _PushOutcome.pushed;
  }

  Future<_PushOutcome> _pushPass(
    PbClient pb,
    Database d, {
    required int rowId,
    required int localId,
    required String lot,
    required String customerId,
    required String devId,
    required String authUserId,
    String? serverCustomerId,
  }) async {
    final rows = await d.rawQuery('''
SELECT p.*, v.license_plate, v.vehicle_type FROM monthly_passes p
JOIN vehicles v ON v.id = p.vehicle_id WHERE p.id = ? LIMIT 1''', [localId]);
    if (rows.isEmpty) {
      await _markSynced(d, rowId, note: '[SKIP] pass gone');
      return _PushOutcome.pushed;
    }
    final p = rows.first;
    final vtype = (p['vehicle_type'] as String?) ?? '';
    if (!isPushableVehicleType(vtype)) {
      await _markSynced(d, rowId, note: '[SKIP] vehicle-type');
      await _clearLocalFlag(d, 'passes', localId);
      return _PushOutcome.pushed;
    }
    final months = monthsBetween(
            (p['start_date'] as String?) ?? '', (p['end_date'] as String?) ?? '') ??
        -1;
    if (months == -1) {
      await _markSynced(d, rowId, note: '[SKIP] months-unknown');
      await _clearLocalFlag(d, 'passes', localId);
      return _PushOutcome.pushed;
    }
    // MO-031 REAL-CONTRACT v2: vé cần cha `customers` — thiếu → deferred.
    if (serverCustomerId == null || serverCustomerId.isEmpty) {
      return _PushOutcome.deferred;
    }
    // Dependency: vehicle trước (idempotent — đã map thì tái dùng).
    var vehicleRemote = await _remoteId(
        d, 'vehicles', (p['vehicle_id'] as int?) ?? -1);
    vehicleRemote ??= await _ensureVehicleRemote(pb, d,
        plate: (p['license_plate'] as String?) ?? '',
        lot: lot,
        vehicleType: vtype,
        customerId: serverCustomerId);
    // MO-031: `vehicle*` BẮT BUỘC — thiếu xe → deferred, KHÔNG POST thiếu cha.
    if (vehicleRemote == null || vehicleRemote.isEmpty) {
      return _PushOutcome.deferred;
    }
    final note = buildPendingNote(
      passCode: (p['pass_code'] as String?) ?? '',
      customerName: (p['customer_name'] as String?) ?? '',
      customerPhone: (p['customer_phone'] as String?) ?? '',
      months: months,
      extra: '[DEV:${deviceShortId(devId)}]',
    );
    final body = buildMonthlyPassBody(
      parkingLotId: lot,
      customerId: serverCustomerId,
      vehicleId: vehicleRemote,
      licensePlate: (p['license_plate'] as String?) ?? '',
      vehicleType: vtype,
      price: (p['price'] as int?) ?? 0,
      startDate: (p['start_date'] as String?) ?? '',
      endDate: (p['end_date'] as String?) ?? '',
      note: note,
    );
    final existing = await _remoteId(d, 'passes', localId);
    final rec = existing == null
        ? await pb.client.collection('monthly_passes').create(body: body).timeout(PbClient.rpcTimeout)
        : await _patchOrCreate(pb, collection: 'monthly_passes', remoteId: existing, body: body);
    await _saveIdmap(d, 'passes', localId, rec.id);
    try {
      await d.update('monthly_passes',
          {'remote_server_id': rec.id, 'remote_push_pending': 0},
          where: 'id = ?', whereArgs: [localId]);
    } catch (_) {
      await _clearLocalFlag(d, 'passes', localId);
    }
    await _markSynced(d, rowId);
    return _PushOutcome.pushed;
  }

  Future<String?> _ensureVehicleRemote(
    PbClient pb,
    Database d, {
    required String plate,
    required String lot,
    required String vehicleType,
    required String customerId,
  }) async {
    try {
      final rec = await pb.client.collection('vehicles').create(
          body: buildVehicleBody(
              licensePlate: plate,
              parkingLotId: lot,
              vehicleType: vehicleType,
              customerId: customerId)).timeout(PbClient.rpcTimeout);
      return rec.id;
    } on ClientException {
      try {
        final res = await pb.client.collection('vehicles').getList(
            page: 1,
            perPage: 1,
            filter:
                'license_plate = "${escapePbFilterValue(normalizePlateForPush(plate))}"'
                ' && parking_lot = "${escapePbFilterValue(lot)}"').timeout(PbClient.rpcTimeout);
        if (res.items.isEmpty) return null;
        return res.items.first.id;
      } catch (_) {
        return null;
      }
    } catch (_) {
      return null;
    }
  }

  Future<_PushOutcome> _pushReservation(
    PbClient pb,
    Database d, {
    required int rowId,
    required int localId,
    required String lot,
    required String customerId,
    required String devId,
  }) async {
    final rows = await d.rawQuery('''
SELECT r.*, v.vehicle_type, v.license_plate AS vplate FROM reservations r
LEFT JOIN vehicles v ON v.id = r.vehicle_id WHERE r.id = ? LIMIT 1''', [localId]);
    if (rows.isEmpty) {
      await _markSynced(d, rowId, note: '[SKIP] reservation gone');
      return _PushOutcome.pushed;
    }
    final r = rows.first;
    final status = localReservationStatusToPb((r['status'] as String?) ?? '');
    if (status == null) {
      // Trạng thái local lạ (VD active legacy) → không đẩy sai enum.
      await _markSynced(d, rowId, note: '[SKIP] status-unknown');
      await _clearLocalFlag(d, 'reservations', localId);
      return _PushOutcome.pushed;
    }
    final win = _localWindowToRange(
        date: (r['date'] as String?) ?? '',
        start: (r['start_time'] as String?) ?? '',
        end: (r['end_time'] as String?) ?? '');
    if (win == null) {
      await _markSynced(d, rowId, note: '[SKIP] window-invalid');
      await _clearLocalFlag(d, 'reservations', localId);
      return _PushOutcome.pushed;
    }
    final vtype = (r['vehicle_type'] as String?) ?? 'motorbike';
    final zoneRemote = await _remoteId(d, 'zones', (r['zone_id'] as int?) ?? -1);
    final spotArg = (r['spot_id'] as int?);
    final spotRemote =
        spotArg == null ? null : await _remoteId(d, 'spots', spotArg);
    final code = (r['code'] as String?) ?? '';
    final body = <String, dynamic>{
      'parking_lot': lot,
      'reserved_from': win.$1,
      'reserved_to': win.$2,
      'status': status,
      'license_plate': normalizePlateForPush(
          (r['license_plate'] as String?) ?? (r['vplate'] as String?) ?? ''),
      'vehicle_type': (vtype == 'car' || vtype == 'motorbike') ? vtype : 'motorbike',
      'guest_phone': ((r['customer_phone'] as String?) ?? '').substring(
          0, (((r['customer_phone'] as String?) ?? '').length > 20
              ? 20
              : ((r['customer_phone'] as String?) ?? '').length)),
      if (zoneRemote != null) 'zone': zoneRemote,
      if (spotRemote != null) 'spot': spotRemote,
      'note': '[LOCAL:$code] [DEV:${deviceShortId(devId)}]',
    };
    final existing = await _remoteId(d, 'reservations', localId);
    final rec = existing == null
        ? await pb.client.collection('reservations').create(body: body).timeout(PbClient.rpcTimeout)
        : await _patchOrCreate(pb, collection: 'reservations', remoteId: existing, body: body);
    await _saveIdmap(d, 'reservations', localId, rec.id);
    await _markSynced(d, rowId);
    await _clearLocalFlag(d, 'reservations', localId);
    return _PushOutcome.pushed;
  }

  /// `date/start/end` local (wall-clock, qua đêm end<=start) → ISO range server.
  /// Null khi format hỏng (CHECK local cũng sẽ từ chối — không đẩy sai).
  (String, String)? _localWindowToRange({
    required String date,
    required String start,
    required String end,
  }) {
    if (!RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(date)) return null;
    if (!RegExp(r'^\d{2}:\d{2}$').hasMatch(start)) return null;
    if (!RegExp(r'^\d{2}:\d{2}$').hasMatch(end)) return null;
    final toDate = end.compareTo(start) > 0 ? date : _addDays(date, 1);
    if (toDate == null) return null;
    return ('$date $start:00', '$toDate $end:00');
  }

  String? _addDays(String ymd, int days) {
    try {
      final p = ymd.split('-').map(int.parse).toList();
      final dt = DateTime(p[0], p[1], p[2]).add(Duration(days: days));
      return '${dt.year}-${dt.month.toString().padLeft(2, '0')}-${dt.day.toString().padLeft(2, '0')}';
    } catch (_) {
      return null;
    }
  }

  Future<_PushOutcome> _pushSession(
    PbClient pb,
    Database d, {
    required int rowId,
    required int localId,
    required String lot,
    required String customerId,
    required String devId,
  }) async {
    final rows = await d.rawQuery('''
SELECT s.*, v.license_plate, v.vehicle_type FROM parking_sessions s
JOIN vehicles v ON v.id = s.vehicle_id WHERE s.id = ? LIMIT 1''', [localId]);
    if (rows.isEmpty) {
      await _markSynced(d, rowId, note: '[SKIP] session gone');
      return _PushOutcome.pushed;
    }
    final s = rows.first;
    final status = (s['status'] as String?) ?? '';
    final vtype = (s['vehicle_type'] as String?) ?? 'motorbike';
    final zoneRemote = await _remoteId(d, 'zones', (s['zone_id'] as int?) ?? -1);
    if (zoneRemote == null) return _PushOutcome.deferred; // §2.4: chờ cha.
    final spotArg = (s['spot_id'] as int?);
    final spotRemote =
        spotArg == null ? null : await _remoteId(d, 'spots', spotArg);
    final passArg = (s['monthly_pass_id'] as int?);
    final passRemote =
        passArg == null ? null : await _remoteId(d, 'passes', passArg);
    final ticket = (s['ticket_code'] as String?) ?? '';
    final body = <String, dynamic>{
      'parking_lot': lot,
      'ticket_code': ticket,
      'license_plate': normalizePlateForPush((s['license_plate'] as String?) ?? ''),
      'vehicle_type': (vtype == 'car' || vtype == 'motorbike') ? vtype : 'motorbike',
      'customer': customerId,
      'zone': zoneRemote,
      if (spotRemote != null) 'spot': spotRemote,
      if (passRemote != null) 'monthly_pass': passRemote,
      'check_in_at': _toIso((s['check_in_at'] as String?) ?? ''),
      if ((s['check_out_at'] as String?) != null)
        'check_out_at': _toIso((s['check_out_at'] as String?) ?? ''),
      'status': status == 'parked' ? 'parking' : status,
      'fee_amount': (s['total_fee'] as int?) ?? 0,
      'payment_status': passRemote != null ? 'paid' : 'unpaid',
      'note': '[DEV:${deviceShortId(devId)}]'
          '${(s['discount_amount'] as int? ?? 0) > 0 ? ' [GIAM:${s['discount_amount']}]' : ''}',
    };
    final existing = await _remoteId(d, 'sessions', localId);
    // Coalesce BE-045: check-in parked → check-out completed trước khi worker
    // chạy → UPDATE 1 record server (không POST 2 lần lệch thứ tự).
    final rec = existing == null
        ? await pb.client.collection('parking_sessions').create(body: body).timeout(PbClient.rpcTimeout)
        : await _patchOrCreate(pb, collection: 'parking_sessions', remoteId: existing, body: body);
    await _saveIdmap(d, 'sessions', localId, rec.id);
    await _markSynced(d, rowId);
    await _clearLocalFlag(d, 'sessions', localId);
    return _PushOutcome.pushed;
  }

  Future<_PushOutcome> _pushPayment(
    PbClient pb,
    Database d, {
    required int rowId,
    required int localId,
    required String lot,
    required String customerId,
    required String devId,
  }) async {
    final rows = await d.query('payments',
        where: 'id = ?', whereArgs: [localId], limit: 1);
    if (rows.isEmpty) {
      await _markSynced(d, rowId, note: '[SKIP] payment gone');
      return _PushOutcome.pushed;
    }
    final p = rows.first;
    final sessArg = (p['session_id'] as int?);
    final passArg = (p['monthly_pass_id'] as int?);
    final sessRemote =
        sessArg == null ? null : await _remoteId(d, 'sessions', sessArg);
    final passRemote =
        passArg == null ? null : await _remoteId(d, 'passes', passArg);
    if (sessRemote == null && passRemote == null) {
      return _PushOutcome.deferred; // §2.4: session/pass cha chưa map.
    }
    // Append-only dedup (mirror BE-045): idmap trước, trùng tag không POST lại.
    final existing = await _remoteId(d, 'payments', localId);
    if (existing == null) {
      final tag =
          '[PAY:${deviceShortId(devId)}|local:$localId]';
      final dup = await _findByNoteTag(pb,
          collection: 'payments', tag: tag, lot: lot);
      if (dup != null) {
        await _saveIdmap(d, 'payments', localId, dup);
        await _markSynced(d, rowId);
        await _clearLocalFlag(d, 'payments', localId);
        return _PushOutcome.pushed;
      }
    }
    final body = <String, dynamic>{
      'parking_lot': lot,
      'amount': (p['amount'] as int?) ?? 0,
      'method': localPaymentMethodToPb((p['payment_method'] as String?) ?? 'cash'),
      'status': 'paid',
      'paid_at': _toIso((p['paid_at'] as String?) ?? ''),
      if (sessRemote != null) 'session': sessRemote,
      if (passRemote != null) 'monthly_pass': passRemote,
      'note':
          '${(p['note'] as String?) ?? ''} [PAY:${deviceShortId(devId)}|local:$localId]',
    };
    final rec = existing == null
        ? await pb.client.collection('payments').create(body: body).timeout(PbClient.rpcTimeout)
        : await _patchOrCreate(pb, collection: 'payments', remoteId: existing, body: body);
    await _saveIdmap(d, 'payments', localId, rec.id);
    await _markSynced(d, rowId);
    await _clearLocalFlag(d, 'payments', localId);
    return _PushOutcome.pushed;
  }

  Future<String?> _findByNoteTag(
    PbClient pb, {
    required String collection,
    required String tag,
    required String lot,
  }) async {
    try {
      final res = await pb.client.collection(collection).getList(
          page: 1,
          perPage: 1,
          filter:
              'note ~ "${escapePbFilterValue(tag)}" && parking_lot = "${escapePbFilterValue(lot)}"').timeout(PbClient.rpcTimeout);
      if (res.items.isEmpty) return null;
      return res.items.first.id;
    } catch (_) {
      return null;
    }
  }

  /// PATCH id đã map; 404 (record server bị xóa tay) → POST lại + trả id mới.
  Future<RecordModel> _patchOrCreate(
    PbClient pb, {
    required String collection,
    required String remoteId,
    required Map<String, dynamic> body,
  }) async {
    try {
      return await pb.client
          .collection(collection)
          .update(remoteId, body: body)
          .timeout(PbClient.rpcTimeout);
    } on ClientException catch (e) {
      if (e.statusCode == 404) {
        return await pb.client
            .collection(collection)
            .create(body: body)
            .timeout(PbClient.rpcTimeout);
      }
      rethrow;
    }
  }

  // ---------------- PULL ----------------

  /// Pull từng collection — mỗi collection trả null khi fetch lỗi
  /// (phân biệt "lỗi" với "không có gì mới", DS-027 §1 a2). `ok` = số
  /// collection fetch thành công (quyết định có đóng dấu `at` không).
  Future<({int pulled, int ok, int failed})> _pullAll(
    PbClient pb, {
    required String lot,
    required String customerId,
    required String devId,
    AppUser? user,
  }) async {
    var pulled = 0;
    var ok = 0;
    var failed = 0;
    void tally(int? r) {
      if (r == null) {
        failed++;
      } else {
        ok++;
        pulled += r;
      }
    }

    tally(await _pullZones(pb, lot: lot, devId: devId));
    tally(await _pullSpots(pb, lot: lot, devId: devId));
    // Mine-only: chỉ khi đã login (guest → bỏ qua, không lộ dữ liệu người khác).
    if (user != null) {
      final phone = user.phone ?? user.username;
      tally(await _pullVehicles(pb, lot: lot, customerId: customerId, devId: devId, phone: phone));
      tally(await _pullPasses(pb, lot: lot, customerId: customerId, devId: devId, phone: phone));
      tally(await _pullReservations(pb, lot: lot, customerId: customerId, devId: devId, user: user));
      tally(await _pullSessions(pb, lot: lot, customerId: customerId, devId: devId, phone: phone));
      tally(await _pullPayments(pb, lot: lot, devId: devId));
    }
    return (pulled: pulled, ok: ok, failed: failed);
  }

  String _lotFilter(String lot) =>
      'parking_lot = "${escapePbFilterValue(lot)}"';

  Future<String?> _lastPull(String entity) async {
    try {
      final d = await _db.db;
      final rows = await d.query('sync_state',
          where: 'entity = ?', whereArgs: [entity], limit: 1);
      if (rows.isEmpty) return null;
      return rows.first['last_pull'] as String?;
    } catch (_) {
      return null;
    }
  }

  Future<void> _setLastPull(String entity, String iso) async {
    try {
      final d = await _db.db;
      await d.insert(
          'sync_state', {'entity': entity, 'last_pull': iso},
          conflictAlgorithm: ConflictAlgorithm.replace);
    } catch (_) {}
  }

  Future<int?> _pullZones(PbClient pb, {required String lot, required String devId}) async {
    final last = await _lastPull('zones');
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('zones').getList(
          page: 1,
          perPage: 200,
          filter: last == null
              ? _lotFilter(lot)
              : '${_lotFilter(lot)} && updated >= "$last"',
          sort: 'updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    String? maxUpdated = last;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledZone(
          remoteId: rec.id,
          name: (data['name'] as String?) ?? '',
          capacity: (data['capacity'] as num?)?.toInt() ?? 1,
          status: data['status'],
          vehicleType: data['vehicle_type'],
          updated: _recUpdated(rec),
          devId: devId)) {
        n++;
      }
      final u = _recUpdated(rec);
      if (maxUpdated == null || u.compareTo(maxUpdated) > 0) maxUpdated = u;
    }
    if (maxUpdated != null && maxUpdated != last) await _setLastPull('zones', maxUpdated);
    return n;
  }

  Future<bool> _upsertPulledZone({
    required String remoteId,
    required String name,
    required int capacity,
    required Object? status,
    required Object? vehicleType,
    required String updated,
    required String devId,
  }) async {
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'zones', remoteId);
      final label = name.trim().isEmpty ? 'Khu ${remoteId.length >= 6 ? remoteId.substring(remoteId.length - 6) : remoteId}' : name.trim();
      final cap = capacity > 0 ? (capacity > 2000 ? 2000 : capacity) : 1;
      final allowed = pbVehicleToLocalAllowed(vehicleType);
      final active = pbZoneStatusToLocal(status);
      if (mapped == null) {
        final code = deriveZoneCode(remoteId);
        try {
          final id = await d.insert('parking_zones', {
            'code': code,
            'name': label.substring(0, label.length > 100 ? 100 : label.length),
            'vehicle_type_allowed': allowed,
            'capacity': cap,
            'price_per_hour': 0,
            'price_per_day': 0,
            'is_active': active,
          });
          await _saveIdmap(d, 'zones', id, remoteId);
          return true;
        } on DatabaseException catch (e) {
          if (!e.toString().contains('UNIQUE')) rethrow;
          return false; // Code đụng seed tay → giữ local, lần sau thử lại.
        }
      }
      final cur = await d.query('parking_zones',
          where: 'id = ?', whereArgs: [mapped], limit: 1);
      if (cur.isEmpty) {
        await d.delete('sync_idmap',
            where: 'entity = ? AND remote_id = ?',
            whereArgs: ['zones', remoteId]);
        return await _upsertPulledZone(
            remoteId: remoteId, name: name, capacity: capacity, status: status, vehicleType: vehicleType, updated: updated, devId: devId);
      }
      final winner = resolveLww((cur.first['updated_at'] as String?) ?? '',
          updated, devId, null);
      if (winner == LwwWinner.local) return false;
      await d.update(
          'parking_zones',
          {
            'name': label.substring(0, label.length > 100 ? 100 : label.length),
            'vehicle_type_allowed': allowed,
            'capacity': cap,
            'is_active': active,
          },
          where: 'id = ?',
          whereArgs: [mapped]);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<int?> _findLocalByRemote(Database d, String entity, String remoteId) async {
    try {
      final rows = await d.query('sync_idmap',
          where: 'entity = ? AND remote_id = ?',
          whereArgs: [entity, remoteId],
          limit: 1);
      if (rows.isEmpty) return null;
      return rows.first['local_id'] as int?;
    } catch (_) {
      return null;
    }
  }

  Future<int?> _pullSpots(PbClient pb, {required String lot, required String devId}) async {
    final last = await _lastPull('spots');
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('parking_spots').getList(
          page: 1,
          perPage: 200,
          filter: last == null
              ? _lotFilter(lot)
              : '${_lotFilter(lot)} && updated >= "$last"',
          sort: 'updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    String? maxUpdated = last;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledSpot(
          remoteId: rec.id,
          zoneRemote: _relationId(data['zone']),
          code: (data['code'] as String?) ?? '',
          status: pbSpotStatusToLocal(data['status']),
          updated: _recUpdated(rec),
          devId: devId)) {
        n++;
      }
      final u = _recUpdated(rec);
      if (maxUpdated == null || u.compareTo(maxUpdated) > 0) maxUpdated = u;
    }
    if (maxUpdated != null && maxUpdated != last) await _setLastPull('spots', maxUpdated);
    return n;
  }

  String _relationId(Object? v) {
    if (v is String) return v.trim();
    if (v is Map && v['id'] is String) return (v['id'] as String).trim();
    return '';
  }

  /// `updated` của RecordModel — đọc từ `data` để tránh member deprecated
  /// của SDK pocketbase 0.25 (`use get<String>('updated')`).
  String _recUpdated(RecordModel rec) =>
      (rec.data['updated'] as String?) ?? '';

  Future<bool> _upsertPulledSpot({
    required String remoteId,
    required String zoneRemote,
    required String code,
    required String status,
    required String updated,
    required String devId,
  }) async {
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'spots', remoteId);
      if (isEchoBypass(remoteId)) return false;
      final zoneLocal = zoneRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'zones', zoneRemote);
      if (zoneLocal == null) return false; // §2.4: cha chưa map → batch sau.
      final number = code.trim().isEmpty
          ? 'P-${remoteId.length >= 6 ? remoteId.substring(remoteId.length - 6) : remoteId}'
          : code.trim();
      if (mapped == null) {
        try {
          final id = await d.insert('parking_spots',
              {'zone_id': zoneLocal, 'spot_number': number, 'status': status});
          await _saveIdmap(d, 'spots', id, remoteId);
          return true;
        } on DatabaseException catch (e) {
          if (!e.toString().contains('UNIQUE')) rethrow;
          // Đụng (zone, spot_number) với row local có sẵn → nhận làm counterpart.
          final dup = await d.query('parking_spots',
              where: 'zone_id = ? AND spot_number = ?',
              whereArgs: [zoneLocal, number],
              limit: 1);
          if (dup.isEmpty) return false;
          final id = dup.first['id'] as int;
          await _saveIdmap(d, 'spots', id, remoteId);
          return await _applySpotUpdate(d,
              localId: id, zoneLocal: zoneLocal, number: number, status: status, updated: updated, devId: devId);
        }
      }
      return await _applySpotUpdate(d,
          localId: mapped, zoneLocal: zoneLocal, number: number, status: status, updated: updated, devId: devId);
    } catch (_) {
      return false;
    }
  }

  bool isEchoBypass(String remoteId) => remoteId.isEmpty;

  Future<bool> _applySpotUpdate(
    Database d, {
    required int localId,
    required int zoneLocal,
    required String number,
    required String status,
    required String updated,
    required String devId,
  }) async {
    try {
      final cur = await d.query('parking_spots',
          where: 'id = ?', whereArgs: [localId], limit: 1);
      if (cur.isEmpty) {
        await d.delete('sync_idmap',
            where: 'entity = ? AND local_id = ?', whereArgs: ['spots', localId]);
        return false;
      }
      final winner = resolveLww((cur.first['updated_at'] as String?) ?? '',
          updated, devId, null);
      if (winner == LwwWinner.local) return false;
      // Ngoại lệ §2.3: chỗ còn xe parked local → giữ 'occupied' (derived).
      final busy = await d.rawQuery(
          'SELECT COUNT(*) AS c FROM parking_sessions WHERE spot_id = ? AND status = ?',
          [localId, 'parked']);
      final hasBusy = (((busy.first['c'] as int?) ?? 0) > 0);
      if (hasBusy && status != 'occupied') {
        await d.update('parking_spots', {'zone_id': zoneLocal, 'spot_number': number},
            where: 'id = ?', whereArgs: [localId]);
        return true;
      }
      try {
        await d.update(
            'parking_spots',
            {'zone_id': zoneLocal, 'spot_number': number, 'status': status},
            where: 'id = ?',
            whereArgs: [localId]);
      } on DatabaseException catch (e) {
        if (!e.toString().contains('UNIQUE')) rethrow;
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  /// MO-031 — pull xe của mình qua link mới `customer.user = auth.id`
  /// (server đã mở; filter cũ `customer = users.id` SAI — customer là id
  /// row `customers`, không phải id auth).
  Future<int?> _pullVehicles(PbClient pb,
      {required String lot, required String customerId, required String devId, required String phone}) async {
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('vehicles').getList(
          page: 1,
          perPage: 200,
          filter: vehiclesMineFilter(parkingLotId: lot, authUserId: customerId),
          sort: 'updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledVehicle(
          remoteId: rec.id,
          plate: normalizePullPlate(data['license_plate']),
          vtype: (data['vehicle_type'] as String?) ?? 'motorbike',
          updated: _recUpdated(rec),
          devId: devId,
          phone: phone)) {
        n++;
      }
    }
    return n;
  }

  Future<bool> _upsertPulledVehicle({
    required String remoteId,
    required String plate,
    required String vtype,
    required String updated,
    required String devId,
    required String phone,
  }) async {
    if (plate.length < 2) return false;
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'vehicles', remoteId);
      final type = (vtype == 'car' || vtype == 'motorbike') ? vtype : 'motorbike';
      if (mapped != null) {
        final cur = await d.query('vehicles',
            where: 'id = ?', whereArgs: [mapped], limit: 1);
        if (cur.isEmpty) {
          await d.delete('sync_idmap',
              where: 'entity = ? AND remote_id = ?',
              whereArgs: ['vehicles', remoteId]);
        } else {
          final winner = resolveLww(
              (cur.first['updated_at'] as String?) ?? '', updated, devId, null);
          if (winner == LwwWinner.local) return false;
          await d.update('vehicles', {'vehicle_type': type},
              where: 'id = ?', whereArgs: [mapped]);
          return true;
        }
      }
      // Khớp theo biển (UNIQUE local) → nhận counterpart, không tạo trùng.
      final dup = await d.query('vehicles',
          where: 'license_plate = ?', whereArgs: [plate], limit: 1);
      if (dup.isNotEmpty) {
        final id = dup.first['id'] as int;
        await _saveIdmap(d, 'vehicles', id, remoteId);
        return false;
      }
      final id = await d.insert('vehicles', {
        'license_plate': plate,
        'vehicle_type': type,
        'owner_name': '',
        'owner_phone': phone,
      });
      await _saveIdmap(d, 'vehicles', id, remoteId);
      return true;
    } catch (_) {
      return false;
    }
  }

  /// MO-031 — pull vé của mình qua link mới `customer.user = auth.id`
  /// (verify bằng filter này: A thấy 1 vé mình, B thấy 0, B xem vé A bị
  /// chặn, guest rỗng). Filter cũ `customer = users.id` SAI.
  Future<int?> _pullPasses(PbClient pb,
      {required String lot, required String customerId, required String devId, required String phone}) async {
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('monthly_passes').getList(
          page: 1,
          perPage: 200,
          filter: passesMineFilter(parkingLotId: lot, authUserId: customerId),
          sort: 'updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledPass(
          remoteId: rec.id,
          plate: normalizePullPlate(data['license_plate']),
          vtype: (data['vehicle_type'] as String?) ?? 'motorbike',
          status: (data['status'] as String?) ?? 'pending',
          start: (data['start_date'] as String?) ?? '',
          end: (data['end_date'] as String?) ?? '',
          price: (data['price'] as num?)?.toInt() ?? 0,
          vehicleRemote: _relationId(data['vehicle']),
          updated: _recUpdated(rec),
          devId: devId,
          phone: phone)) {
        n++;
      }
    }
    return n;
  }

  Future<bool> _upsertPulledPass({
    required String remoteId,
    required String plate,
    required String vtype,
    required String status,
    required String start,
    required String end,
    required int price,
    required String vehicleRemote,
    required String updated,
    required String devId,
    required String phone,
  }) async {
    const allowed = {'pending', 'active', 'expired', 'suspended', 'cancelled'};
    if (!allowed.contains(status) || plate.length < 2) return false;
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'passes', remoteId);
      // Xe: idmap vehicle trước, else khớp/tạo tối thiểu theo biển.
      var vehicleId = vehicleRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'vehicles', vehicleRemote);
      vehicleId ??= await _ensureLocalVehicle(d,
          plate: plate,
          vtype: (vtype == 'car' || vtype == 'motorbike') ? vtype : 'motorbike',
          phone: phone);
      if (mapped != null) {
        final cur = await d.query('monthly_passes',
            where: 'id = ?', whereArgs: [mapped], limit: 1);
        if (cur.isEmpty) {
          await d.delete('sync_idmap',
              where: 'entity = ? AND remote_id = ?',
              whereArgs: ['passes', remoteId]);
        } else {
          final winner = resolveLww(
              (cur.first['updated_at'] as String?) ?? '', updated, devId, null);
          if (winner == LwwWinner.local) return false;
          await d.update('monthly_passes', {'status': status},
              where: 'id = ?', whereArgs: [mapped]);
          return true;
        }
      }
      final code =
          'MT-PB-${remoteId.length >= 6 ? remoteId.substring(remoteId.length - 6).toUpperCase() : remoteId.toUpperCase()}';
      try {
        final id = await d.insert('monthly_passes', {
          'pass_code': code,
          'vehicle_id': vehicleId,
          'customer_name': '',
          'customer_phone': phone,
          'start_date': start.isEmpty ? '2000-01-01' : start.substring(0, start.length > 10 ? 10 : start.length),
          'end_date': end.isEmpty ? '2000-01-02' : end.substring(0, end.length > 10 ? 10 : end.length),
          'price': price,
          'status': status,
          'remote_server_id': remoteId,
          'remote_push_pending': 0,
        });
        await _saveIdmap(d, 'passes', id, remoteId);
        return true;
      } on DatabaseException catch (e) {
        if (!e.toString().contains('UNIQUE')) rethrow;
        return false;
      }
    } catch (_) {
      return false;
    }
  }

  Future<int> _ensureLocalVehicle(Database d,
      {required String plate, required String vtype, required String phone}) async {
    final found = await d.query('vehicles',
        where: 'license_plate = ?', whereArgs: [plate], limit: 1);
    if (found.isNotEmpty) return found.first['id'] as int;
    return d.insert('vehicles', {
      'license_plate': plate,
      'vehicle_type': vtype,
      'owner_name': '',
      'owner_phone': phone,
    });
  }

  Future<int?> _pullReservations(PbClient pb,
      {required String lot,
      required String customerId,
      required String devId,
      required AppUser user}) async {
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('reservations').getList(
          page: 1,
          perPage: 200,
          filter:
              '${_lotFilter(lot)} && (customer = "$customerId" || guest_phone = "${escapePbFilterValue(user.phone ?? user.username)}")',
          sort: 'updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledReservation(
          remoteId: rec.id,
          status: pbReservationStatusToLocalPull(data['status']),
          plate: normalizePullPlate(data['license_plate']),
          from: normalizePullDateTime(data['reserved_from']),
          to: normalizePullDateTime(data['reserved_to']),
          zoneRemote: _relationId(data['zone']),
          spotRemote: _relationId(data['spot']),
          guestPhone: ((data['guest_phone'] as String?) ?? '').trim(),
          updated: _recUpdated(rec),
          devId: devId,
          user: user)) {
        n++;
      }
    }
    return n;
  }

  Future<bool> _upsertPulledReservation({
    required String remoteId,
    required String? status,
    required String plate,
    required String? from,
    required String? to,
    required String zoneRemote,
    required String spotRemote,
    required String guestPhone,
    required String updated,
    required String devId,
    required AppUser user,
  }) async {
    if (status == null || plate.length < 2 || from == null || to == null) {
      return false;
    }
    // Tách khung server → field local (duration 15p–4h, qua đêm end<=start).
    final win = _splitPullWindow(from, to);
    if (win == null) return false;
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'reservations', remoteId);
      final zoneLocal = zoneRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'zones', zoneRemote);
      if (zoneLocal == null) return false; // §2.4: cha chưa map → batch sau.
      if (mapped != null) {
        final cur = await d.query('reservations',
            where: 'id = ?', whereArgs: [mapped], limit: 1);
        if (cur.isEmpty) {
          await d.delete('sync_idmap',
              where: 'entity = ? AND remote_id = ?',
              whereArgs: ['reservations', remoteId]);
        } else {
          // Terminal local (xe đã vào bãi) → không bao giờ ghi đè.
          if ((cur.first['status'] as String?) == 'completed') return false;
          final winner = resolveLww(
              (cur.first['updated_at'] as String?) ?? '', updated, devId, null);
          if (winner == LwwWinner.local) return false;
          await d.update(
              'reservations',
              {
                'license_plate': plate,
                'zone_id': zoneLocal,
                'date': win.$1,
                'start_time': win.$2,
                'end_time': win.$3,
                'status': status,
                'expires_at': win.$4,
              },
              where: 'id = ?',
              whereArgs: [mapped]);
          return true;
        }
      }
      // Chống trùng: local pending/active cùng zone + biển + khung chồng lấn.
      if (await _hasOverlap(d,
          zoneLocal: zoneLocal, plate: plate, from: from, to: to, excludeId: mapped)) {
        return false;
      }
      final vehicleId = await _ensureLocalVehicle(d,
          plate: plate, vtype: 'motorbike', phone: user.phone ?? user.username);
      final code = await _genReservationCode(d, win.$1);
      if (code == null) return false;
      try {
        final id = await d.insert('reservations', {
          'code': code,
          'user_id': user.id,
          'vehicle_id': vehicleId,
          'license_plate': plate,
          'customer_phone': user.phone ?? user.username,
          'zone_id': zoneLocal,
          'date': win.$1,
          'start_time': win.$2,
          'end_time': win.$3,
          'status': status,
          'expires_at': win.$4,
        });
        await _saveIdmap(d, 'reservations', id, remoteId);
        return true;
      } on DatabaseException catch (e) {
        final msg = e.toString();
        if (!msg.contains('UNIQUE') && !msg.contains('CHECK')) rethrow;
        return false;
      }
    } catch (_) {
      return false;
    }
  }

  /// Tách 'YYYY-MM-DD HH:mm:ss' range → (date, start HH:mm, end HH:mm, expiresAt).
  /// Null khi giờ hỏng / duration ngoài 15p–4h (mirror desktop BE-046).
  (String, String, String, String)? _splitPullWindow(String from, String to) {
    final fm = RegExp(r'^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}$').firstMatch(from);
    final tm = RegExp(r'^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}$').firstMatch(to);
    if (fm == null || tm == null || to.compareTo(from) <= 0) return null;
    final date = fm.group(1)!;
    final start = fm.group(2)!;
    final end = tm.group(2)!;
    if (start == end) return null;
    int mins(String h) => int.parse(h.substring(0, 2)) * 60 + int.parse(h.substring(3, 5));
    var dur = mins(end) - mins(start);
    if (dur <= 0) dur += 24 * 60;
    if (dur < 15 || dur > 240) return null;
    var total = mins(end) + 20;
    var expDate = to.substring(0, 10);
    if (total >= 24 * 60) {
      total -= 24 * 60;
      expDate = _addDays(expDate, 1) ?? expDate;
    }
    final exp =
        '$expDate ${total ~/ 60 < 10 ? '0${total ~/ 60}' : '${total ~/ 60}'}:${(total % 60).toString().padLeft(2, '0')}:00';
    return (date, start, end, exp);
  }

  Future<bool> _hasOverlap(Database d,
      {required int zoneLocal,
      required String plate,
      required String from,
      required String to,
      required int? excludeId}) async {
    try {
      final rows = await d.query('reservations',
          where: "zone_id = ? AND license_plate = ? AND status IN ('pending','active')",
          whereArgs: [zoneLocal, plate]);
      for (final r in rows) {
        if (excludeId != null && r['id'] == excludeId) continue;
        final w = _localRowWindow(
            date: (r['date'] as String?) ?? '',
            start: (r['start_time'] as String?) ?? '',
            end: (r['end_time'] as String?) ?? '');
        if (w == null) continue;
        if (from.compareTo(w.$2) < 0 && w.$1.compareTo(to) < 0) return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  (String, String)? _localRowWindow(
      {required String date, required String start, required String end}) {
    if (date.isEmpty || start.isEmpty || end.isEmpty) return null;
    final from = '$date $start:00';
    final toDate = end.compareTo(start) > 0 ? date : _addDays(date, 1);
    if (toDate == null) return null;
    return (from, '$toDate $end:00');
  }

  Future<String?> _genReservationCode(Database d, String date) async {
    try {
      final compact = date.replaceAll('-', '');
      final c = await d.rawQuery(
          'SELECT COUNT(*) AS c FROM reservations WHERE date = ?', [date]);
      var n = (((c.first['c'] as int?) ?? 0)) + 1;
      for (var i = 0; i < 100; i++) {
        if (n > 9999) return null;
        final code = 'R-$compact-${n.toString().padLeft(4, '0')}';
        final dup = await d.query('reservations',
            where: 'code = ?', whereArgs: [code], limit: 1);
        if (dup.isEmpty) return code;
        n++;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<int?> _pullSessions(PbClient pb,
      {required String lot, required String customerId, required String devId, required String phone}) async {
    late List<RecordModel> items;
    try {
      final res = await pb.client.collection('parking_sessions').getList(
          page: 1,
          perPage: 100,
          filter: '${_lotFilter(lot)} && customer = "$customerId"',
          sort: '-updated').timeout(PbClient.rpcTimeout);
      items = res.items;
    } catch (_) {
      return null;
    }
    var n = 0;
    for (final rec in items) {
      final data = rec.data;
      if (isEchoRecord(data['note'], devId)) continue;
      if (await _upsertPulledSession(
          remoteId: rec.id,
          ticket: (data['ticket_code'] as String?) ?? '',
          plate: normalizePullPlate(data['license_plate']),
          vtype: (data['vehicle_type'] as String?) ?? 'motorbike',
          status: (data['status'] as String?) ?? '',
          checkIn: normalizePullDateTime(data['check_in_at']) ?? '',
          checkOut: normalizePullDateTime(data['check_out_at']),
          zoneRemote: _relationId(data['zone']),
          spotRemote: _relationId(data['spot']),
          passRemote: _relationId(data['monthly_pass']),
          totalFee: (data['fee_amount'] as num?)?.toInt(),
          updated: _recUpdated(rec),
          devId: devId,
          phone: phone)) {
        n++;
      }
    }
    return n;
  }

  Future<bool> _upsertPulledSession({
    required String remoteId,
    required String ticket,
    required String plate,
    required String vtype,
    required String status,
    required String checkIn,
    required String? checkOut,
    required String zoneRemote,
    required String spotRemote,
    required String passRemote,
    required int? totalFee,
    required String updated,
    required String devId,
    required String phone,
  }) async {
    final localStatus = status == 'parking'
        ? 'parked'
        : (status == 'completed' || status == 'cancelled' ? status : null);
    if (localStatus == null || ticket.isEmpty || plate.length < 2 || checkIn.isEmpty) {
      return false;
    }
    try {
      final d = await _db.db;
      final mapped = await _findLocalByRemote(d, 'sessions', remoteId);
      final zoneLocal = zoneRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'zones', zoneRemote);
      if (zoneLocal == null) return false;
      final spotLocal = spotRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'spots', spotRemote);
      final passLocal = passRemote.isEmpty
          ? null
          : await _findLocalByRemote(d, 'passes', passRemote);
      final vehicleId = await _ensureLocalVehicle(d,
          plate: plate,
          vtype: (vtype == 'car' || vtype == 'motorbike') ? vtype : 'motorbike',
          phone: phone);
      if (mapped != null) {
        final cur = await d.query('parking_sessions',
            where: 'id = ?', whereArgs: [mapped], limit: 1);
        if (cur.isEmpty) {
          await d.delete('sync_idmap',
              where: 'entity = ? AND remote_id = ?',
              whereArgs: ['sessions', remoteId]);
        } else {
          final winner = resolveLww(
              (cur.first['updated_at'] as String?) ?? '', updated, devId, null);
          if (winner == LwwWinner.local) return false;
          await d.update(
              'parking_sessions',
              {
                'check_out_at': checkOut,
                'status': localStatus,
                if (totalFee != null) 'total_fee': totalFee,
              },
              where: 'id = ?',
              whereArgs: [mapped]);
          return true;
        }
      }
      // Khớp ticket_code (UNIQUE local) → nhận counterpart.
      final dup = await d.query('parking_sessions',
          where: 'ticket_code = ?', whereArgs: [ticket], limit: 1);
      if (dup.isNotEmpty) {
        final id = dup.first['id'] as int;
        await _saveIdmap(d, 'sessions', id, remoteId);
        return false;
      }
      try {
        final id = await d.insert('parking_sessions', {
          'ticket_code': ticket,
          'vehicle_id': vehicleId,
          'spot_id': spotLocal,
          'zone_id': zoneLocal,
          'monthly_pass_id': passLocal,
          'check_in_at': checkIn,
          'check_out_at': checkOut,
          'status': localStatus,
          'total_fee': totalFee,
          'pending_sync': 0,
        });
        await _saveIdmap(d, 'sessions', id, remoteId);
        return true;
      } on DatabaseException catch (e) {
        if (!e.toString().contains('UNIQUE')) rethrow;
        return false;
      }
    } catch (_) {
      return false;
    }
  }

  Future<int?> _pullPayments(PbClient pb, {required String lot, required String devId}) async {
    try {
      final d = await _db.db;
      // Sessions gần đây đã map → pull payments theo từng session (giới hạn 20).
      final maps = await d.query('sync_idmap',
          where: 'entity = ?', whereArgs: ['sessions'], limit: 20);
      if (maps.isEmpty) return 0;
      var n = 0;
      for (final m in maps) {
        final localId = m['local_id'] as int;
        final remoteId = (m['remote_id'] as String?) ?? '';
        if (remoteId.isEmpty) continue;
        List<RecordModel> items;
        try {
          final res = await pb.client.collection('payments').getList(
              page: 1,
              perPage: 20,
              filter: 'session = "$remoteId"',
              sort: '-updated').timeout(PbClient.rpcTimeout);
          items = res.items;
        } catch (_) {
          continue;
        }
        for (final rec in items) {
          final data = rec.data;
          if (await _upsertPulledPayment(d,
              remoteId: rec.id,
              sessionLocal: localId,
              amount: (data['amount'] as num?)?.toInt() ?? 0,
              method: (data['method'] as String?) ?? 'cash',
              paidAt: normalizePullDateTime(data['paid_at']) ?? '',
              note: (data['note'] as String?) ?? '',
              updated: _recUpdated(rec),
              devId: devId)) {
            n++;
          }
        }
      }
      return n;
    } catch (_) {
      return null;
    }
  }

  Future<bool> _upsertPulledPayment(
    Database d, {
    required String remoteId,
    required int sessionLocal,
    required int amount,
    required String method,
    required String paidAt,
    required String note,
    required String updated,
    required String devId,
  }) async {
    if (paidAt.isEmpty) return false;
    const allowed = {'cash', 'vietqr', 'bank_transfer', 'momo'};
    final m = allowed.contains(method) ? method : 'cash';
    try {
      final mapped = await _findLocalByRemote(d, 'payments', remoteId);
      if (mapped != null) {
        return false; // append-only: đã có → không update.
      }
      // Khớp local (session + amount + paid_at) → nhận counterpart.
      final dup = await d.query('payments',
          where: 'session_id = ? AND amount = ? AND paid_at = ?',
          whereArgs: [sessionLocal, amount, paidAt],
          limit: 1);
      if (dup.isNotEmpty) {
        await _saveIdmap(d, 'payments', dup.first['id'] as int, remoteId);
        return false;
      }
      final id = await d.insert('payments', {
        'session_id': sessionLocal,
        'amount': amount,
        'payment_method': m == 'bank_transfer'
            ? 'transfer'
            : (m == 'momo' ? 'e_wallet' : 'cash'),
        'paid_at': paidAt,
        'note': note.length > 500 ? note.substring(0, 500) : note,
        'pending_sync': 0,
      });
      await _saveIdmap(d, 'payments', id, remoteId);
      return true;
    } catch (_) {
      return false;
    }
  }

  String _toIso(String stamp) {
    final t = stamp.trim();
    if (t.isEmpty) return DateTime.now().toUtc().toIso8601String();
    try {
      if (t.contains('T')) return DateTime.parse(t).toUtc().toIso8601String();
      return DateTime.parse('${t.replaceFirst(' ', 'T')}Z')
          .toUtc()
          .toIso8601String();
    } catch (_) {
      return DateTime.now().toUtc().toIso8601String();
    }
  }

  static String _stamp() {
    final n = DateTime.now();
    String two(int v) => v.toString().padLeft(2, '0');
    return '${n.year}-${two(n.month)}-${two(n.day)} ${two(n.hour)}:${two(n.minute)}:${two(n.second)}';
  }

  static void log(String msg) => dev.log('sync: $msg', name: 'SyncRepo');
}

/// Kết quả 1 vòng sync — không throw, không banner đỏ.
///
/// MO-027 P1/P3 (DS-027 §1+§3): `at` chỉ non-null khi ≥1 collection pull
/// không lỗi (caller giữ `at` cũ khi offline); `failed` phân biệt "kéo về 0
/// vì lỗi" với "kéo về 0 vì không có gì mới"; `payBlocked` lộ gate lite ra UI;
/// `pending` mirror số outbox còn kẹt để hiện "Còn N thay đổi chưa gửi".
class SyncResult {
  const SyncResult({
    required this.offline,
    this.pushed = 0,
    this.pulled = 0,
    this.failed = 0,
    this.payBlocked = false,
    this.pending = 0,
    this.at,
  });

  final bool offline;
  final int pushed;
  final int pulled;

  /// Số collection pull fetch lỗi trong vòng này.
  final int failed;

  /// Gate money-safety lite đang khóa nhóm payments (persist qua các vòng).
  final bool payBlocked;

  /// Số row outbox còn pending sau vòng này.
  final int pending;
  final DateTime? at;
}

enum _PushOutcome { pushed, offline, deferred, error }

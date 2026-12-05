import 'dart:async';
import 'dart:developer' as dev;
import 'dart:io';

import 'package:pocketbase/pocketbase.dart';
import 'package:sqflite/sqflite.dart';

import '../data/pb_client.dart';
import '../data/remote_pass_push.dart';
import '../db/app_db.dart';
import '../models/entities.dart';
import 'customer_repo.dart';
import 'server_profile_repo.dart';

/// Kết quả 1 lần đẩy vé (không bao giờ throw ra UI — caller giữ im lặng,
/// KHÔNG báo đỏ; thiếu mạng chỉ giữ cờ để lần mở app sau thử lại).
enum PassPushResult {
  /// Đã POST lên server, đã lưu `remote_server_id`.
  pushed,

  /// Rớt mạng/timeout/chưa có PB client — giữ pending, lần sau thử lại.
  offline,

  /// Chưa đăng nhập online (không có `customer*` server) — giữ pending,
  /// dừng retry đợt này (login xong lần mở sau thử tiếp).
  skippedNoSession,

  /// Chưa cấu hình ID bãi (`parking_lot*` bắt buộc) — giữ pending,
  /// dừng retry đợt này.
  skippedNoLot,

  /// Loại xe desktop không hỗ trợ (chỉ car/motorbike) — xóa pending,
  /// vé local giữ nguyên, quầy xử lý tay.
  skippedVehicleType,

  /// Server 400 (sai field) — retry vô ích, xóa pending, vé local giữ nguyên.
  fatal,

  /// Server từ chối tạm (401/403/404/5xx...) — giữ pending, lần sau thử lại.
  serverError,
}

/// Đẩy vé pending local lên PocketBase `monthly_passes` theo schema THẬT
/// (MO-031 REAL-CONTRACT v2, verify LIVE — nối MO-029).
///
/// Thứ tự bắt buộc: profile (`customers`) → xe (`vehicles`) → vé
/// (`monthly_passes` đủ 9 field + `status='pending'` + note giữ prefix
/// `[PENDING_REVIEW]`). Thiếu cha (chưa login/thiếu lot/offline) → deferred
/// (giữ pending, retry lần mở app sau — KHÔNG báo đỏ).
///
/// - KHÔNG chặn flow local (vé local tạo xong trước, đẩy chạy nền sau).
/// - KHÔNG báo đỏ (mọi lỗi → [PassPushResult], chỉ `dev.log`).
/// - 1 chiều: duyệt/từ chối chỉ đổi DB local quầy, KHÔNG viết ngược.
///
/// GIỚI HẠN (ghi rõ — không phải bug còn sót):
/// 1. `users.customer` link: server không cho tự link → app KHÔNG đọc/ghi
///    link này; identity đi qua `customers.user = auth.id` + idmap cache.
/// 2. Vé giới hạn khu → nhập về luôn `zone NULL` (= mọi khu, passes server
///    KHÔNG có field zone); quầy đối soát phạm vi bằng miệng.
/// 3. Tên/SĐT/pass_code chỉ sống trong `note` (parse best-effort).
/// 4. 1 chiều: không sync trạng thái duyệt + thanh toán ngược (P2).
class PassPushRepo {
  PassPushRepo(this._customer, this._db, this._pbLoader);

  final CustomerRepo _customer;
  final AppDb _db;
  final Future<PbClient?> Function() _pbLoader;

  ServerProfileRepo get _profiles => ServerProfileRepo(_db, _pbLoader);

  /// Đẩy 1 vé — KHÔNG throw. Cần [user] để ensure profile cha
  /// (null = chưa login → deferred `skippedNoSession`, giữ pending).
  Future<PassPushResult> pushOne(PendingPassPush p, {AppUser? user}) async {
    if (!isPushableVehicleType(p.vehicleType)) {
      await _safeClear(p.localId);
      dev.log('pass-push: skip vehicle_type=${p.vehicleType} (${p.passCode})',
          name: 'PassPushRepo');
      return PassPushResult.skippedVehicleType;
    }
    if (p.months != 1 && p.months != 3 && p.months != 6 && p.months != 12) {
      await _safeClear(p.localId);
      dev.log('pass-push: skip months lạ (${p.passCode})',
          name: 'PassPushRepo');
      return PassPushResult.fatal;
    }
    final PbClient? pb;
    try {
      pb = await _pbLoader().timeout(const Duration(seconds: 8));
    } catch (_) {
      return PassPushResult.offline;
    }
    if (pb == null || !pb.hasSession) return PassPushResult.offline;
    if (user == null) return PassPushResult.skippedNoSession;
    final authId = pb.client.authStore.record?.id;
    if (authId == null || authId.isEmpty) {
      return PassPushResult.skippedNoSession;
    }
    final lot = pb.parkingLotId;
    if (lot == null || lot.isEmpty) return PassPushResult.skippedNoLot;

    try {
      // MO-031 (thứ tự bắt buộc): profile → xe → vé. Thiếu cha → giữ
      // pending, retry lần mở app sau (KHÔNG báo đỏ, KHÔNG POST thiếu cha).
      final serverCustomerId =
          await _profiles.ensureServerCustomer(user: user, authUserId: authId);
      if (serverCustomerId == null || serverCustomerId.isEmpty) {
        // Không phân biệt được thiếu lot/offline/lỗi — giữ pending để
        // retry; message UI dùng chung nhánh "quầy chưa thấy…" (trung thực,
        // không báo đỏ). Thiếu lot thật cũng chỉ retry sau khi cấu hình.
        dev.log('pass-push: deferred thiếu profile (${p.passCode})',
            name: 'PassPushRepo');
        return PassPushResult.skippedNoLot;
      }
      final vehicleLocalId = await _localVehicleId(p);
      final vehicleRemote = vehicleLocalId == null
          ? null
          : await _profiles.ensureServerVehicle(
              localVehicleId: vehicleLocalId,
              plate: p.licensePlate,
              vehicleType: p.vehicleType,
              serverCustomerId: serverCustomerId,
            );
      if (vehicleRemote == null || vehicleRemote.isEmpty) {
        dev.log('pass-push: deferred thiếu xe (${p.passCode})',
            name: 'PassPushRepo');
        return PassPushResult.serverError;
      }
      final rec = await pb.client
          .collection('monthly_passes')
          .create(
            body: buildMonthlyPassBody(
              parkingLotId: lot,
              customerId: serverCustomerId,
              vehicleId: vehicleRemote,
              licensePlate: p.licensePlate,
              vehicleType: p.vehicleType,
              price: p.price,
              startDate: p.startDate,
              endDate: p.endDate,
              note: buildPendingNote(
                passCode: p.passCode,
                customerName: p.customerName,
                customerPhone: p.customerPhone,
                months: p.months,
              ),
            ),
          )
          .timeout(PbClient.rpcTimeout);
      // Ghi id server best-effort: server đã có record — dù update local
      // có lỗi cũng coi như pushed (tránh POST trùng ở lần retry sau).
      try {
        await _customer.markRemotePushed(p.localId, rec.id);
      } catch (_) {
        try {
          await _customer.clearRemotePending(p.localId);
        } catch (_) {
          // Bỏ qua — cờ còn thì lần sau thử lại (desktop chặn nhập trùng
          // bằng luật clash plate local).
        }
      }
      // Cache idmap passes để retry thành PATCH thay vì POST trùng.
      try {
        final d = await _db.db;
        await d.insert(
            'sync_idmap',
            {'entity': 'passes', 'local_id': p.localId, 'remote_id': rec.id},
            conflictAlgorithm: ConflictAlgorithm.replace);
      } catch (_) {}
      dev.log('pass-push: ok ${p.passCode} → ${rec.id}',
          name: 'PassPushRepo');
      return PassPushResult.pushed;
    } on TimeoutException {
      return PassPushResult.offline;
    } on SocketException {
      return PassPushResult.offline;
    } on ClientException catch (e) {
      final kind = classifyPushStatus(e.statusCode);
      if (kind == PushFailureKind.fatal) await _safeClear(p.localId);
      dev.log('pass-push: server ${e.statusCode} (${p.passCode}) → $kind',
          name: 'PassPushRepo');
      return kind == PushFailureKind.fatal
          ? PassPushResult.fatal
          : PassPushResult.serverError;
    } catch (e) {
      dev.log('pass-push: lỗi không mong đợi ($e) — giữ pending',
          name: 'PassPushRepo');
      return PassPushResult.serverError;
    }
  }

  /// Thử lại toàn bộ vé còn cờ (gọi 1 lần lúc mở app sau login — best-effort).
  /// Gặp offline/hết phiên/thiếu bãi → dừng sớm (lần sau thử tiếp).
  /// Trả về số vé đẩy thành công.
  Future<int> retryPending({AppUser? user}) async {
    try {
      final items = await _customer.pendingRemotePushes();
      var ok = 0;
      for (final p in items) {
        final r = await pushOne(p, user: user);
        if (r == PassPushResult.pushed) ok++;
        if (r == PassPushResult.offline ||
            r == PassPushResult.skippedNoSession ||
            r == PassPushResult.skippedNoLot) {
          break;
        }
      }
      return ok;
    } catch (_) {
      return 0;
    }
  }

  /// Id vehicle local của vé (để ensure xe server + cache idmap).
  Future<int?> _localVehicleId(PendingPassPush p) async {
    try {
      final d = await _db.db;
      final rows = await d.query('vehicles',
          where: 'license_plate = ?',
          whereArgs: [normalizePlateForPush(p.licensePlate)],
          limit: 1);
      if (rows.isEmpty) return null;
      return rows.first['id'] as int?;
    } catch (_) {
      return null;
    }
  }

  Future<void> _safeClear(int localId) async {
    try {
      await _customer.clearRemotePending(localId);
    } catch (_) {
      // Best-effort — cờ còn thì lần sau thử lại.
    }
  }
}

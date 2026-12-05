import 'dart:async';
import 'dart:developer' as dev;
import 'dart:io';

import 'package:pocketbase/pocketbase.dart';

import '../data/pb_client.dart';
import '../data/remote_pass_push.dart';
import '../models/entities.dart';
import 'customer_repo.dart';

/// Kết quả 1 lần đẩy vé (không bao giờ throw ra UI — caller giữ im lặng,
/// KHÔNG báo đỏ; thiếu mạng thì giữ cờ để lần mở app sau thử lại).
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

/// Đẩy vé pending local lên PocketBase `monthly_passes` đúng contract
/// `api-contract.md` §19.3 (nối BE-040). Best-effort tuyệt đối:
/// - KHÔNG chặn flow local (vé local tạo xong trước, đẩy chạy nền sau).
/// - KHÔNG báo đỏ (mọi lỗi → [PassPushResult], chỉ `dev.log`).
/// - 1 chiều: duyệt/từ chối chỉ đổi DB local quầy, KHÔNG viết ngược.
///
/// 4 GIỚI HẠN demo (đã chốt BE-040, ghi rõ — không phải bug còn sót):
/// 1. Xe chưa có trên server: tạo best-effort trước (`vehicles`:
///    license_plate* + parking_lot* + vehicle_type*), gắn id vào vé nếu
///    được; thất bại → POST vé KHÔNG kèm `vehicle` (contract cho phép bỏ).
///    Nếu server bắt `vehicle*` mà tạo xe cũng fail → 400 → fatal.
/// 2. Vé giới hạn khu → nhập về luôn `zone NULL` (= mọi khu, server passes
///    KHÔNG có field zone); quầy đối soát phạm vi bằng miệng.
/// 3. Tên/SĐT/pass_code chỉ sống trong `note` (parse best-effort; thiếu key
///    nào desktop hiện null, vẫn nhập được nếu đủ biển/ngày/giá).
/// 4. 1 chiều: không sync trạng thái duyệt + thanh toán ngược (P2).
class PassPushRepo {
  PassPushRepo(this._customer, this._pbLoader);

  final CustomerRepo _customer;

  /// Loader do providers.dart cung cấp (trả null khi chưa khởi tạo client).
  final Future<PbClient?> Function() _pbLoader;

  /// Đẩy 1 vé — KHÔNG throw.
  Future<PassPushResult> pushOne(PendingPassPush p) async {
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
    final customerId = pb.client.authStore.record?.id;
    if (customerId == null || customerId.isEmpty) {
      return PassPushResult.skippedNoSession;
    }
    final lot = pb.parkingLotId;
    if (lot == null || lot.isEmpty) return PassPushResult.skippedNoLot;

    try {
      // Giới hạn 1: tạo xe best-effort trước (trùng biển → 400 → tìm id cũ
      // để tái dùng; mọi lỗi khác → bỏ vehicle, POST vé không kèm).
      final vehicleId = await _ensureVehicleId(
        pb,
        plate: p.licensePlate,
        lot: lot,
        vehicleType: p.vehicleType,
        customerId: customerId,
      );
      final rec = await pb.client
          .collection('monthly_passes')
          .create(
            body: buildMonthlyPassBody(
              parkingLotId: lot,
              customerId: customerId,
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
              passType: passTypeForMonths(p.months),
              vehicleId: vehicleId,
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
  Future<int> retryPending() async {
    try {
      final items = await _customer.pendingRemotePushes();
      var ok = 0;
      for (final p in items) {
        final r = await pushOne(p);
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

  /// Tạo (hoặc tái dùng) vehicle server — mọi lỗi → null (caller POST vé
  /// không kèm `vehicle`, đúng contract cho phép bỏ).
  Future<String?> _ensureVehicleId(
    PbClient pb, {
    required String plate,
    required String lot,
    required String vehicleType,
    required String customerId,
  }) async {
    try {
      final v = await pb.client
          .collection('vehicles')
          .create(
            body: buildVehicleBody(
              licensePlate: plate,
              parkingLotId: lot,
              vehicleType: vehicleType,
              customerId: customerId,
            ),
          )
          .timeout(PbClient.rpcTimeout);
      return v.id;
    } on ClientException {
      // Trùng biển (400 unique) hoặc thiếu quyền — thử tìm xe cũ tái dùng.
      return _findVehicleId(pb, plate: plate, lot: lot);
    } catch (_) {
      return null;
    }
  }

  Future<String?> _findVehicleId(
    PbClient pb, {
    required String plate,
    required String lot,
  }) async {
    try {
      final res = await pb.client
          .collection('vehicles')
          .getList(
            page: 1,
            perPage: 1,
            filter:
                'license_plate = "${escapePbFilterValue(normalizePlateForPush(plate))}"'
                ' && parking_lot = "${escapePbFilterValue(lot)}"',
          )
          .timeout(PbClient.rpcTimeout);
      if (res.items.isEmpty) return null;
      return res.items.first.id;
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

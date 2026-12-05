import 'dart:async';
import 'dart:developer' as dev;
import 'dart:io';

import 'package:pocketbase/pocketbase.dart';
import 'package:sqflite/sqflite.dart';

import '../data/pb_client.dart';
import '../data/remote_pass_push.dart';
import '../data/server_identity.dart';
import '../db/app_db.dart';
import '../models/entities.dart';

/// MO-031 — profile + xe server thật (REAL-CONTRACT v2).
///
/// - `ensureServerCustomer`: tìm/tạo `customers` profile của chính mình
///   {lot, full_name, phone=auth.phone, user=auth.id}, cache id vào
///   `sync_idmap` (entity `customers`, local_id = id user local).
///   Thiếu lot / offline / chưa login → null (caller deferred + giữ message
///   cũ "Đã lưu trên máy — quầy chưa thấy…", KHÔNG báo đỏ).
/// - `ensureServerVehicle`: tìm qua idmap → tạo nếu chưa có
///   {lot, customer (id customers), plate, type}, cache id (entity
///   `vehicles`, local_id = id vehicle local).
/// - Best-effort tuyệt đối: KHÔNG bao giờ throw (mọi lỗi → null).
class ServerProfileRepo {
  ServerProfileRepo(this._db, this._pbLoader);

  final AppDb _db;
  final Future<PbClient?> Function() _pbLoader;

  /// Id server customers đã cache (null = chưa có).
  Future<String?> serverCustomerId(int localUserId) =>
      _remoteId('customers', localUserId);

  /// Đảm bảo profile server sau login/register. Null = deferred (thiếu
  /// lot/offline/lỗi — caller giữ pending, retry lần mở app sau).
  Future<String?> ensureServerCustomer({
    required AppUser user,
    required String authUserId,
  }) async {
    final PbClient? pb;
    try {
      pb = await _pbLoader().timeout(const Duration(seconds: 8));
    } catch (_) {
      return null;
    }
    if (pb == null || !pb.hasSession) return null;
    final lot = pb.parkingLotId;
    if (lot == null || lot.isEmpty) return null;
    final phone = (user.phone ?? user.username).trim();
    if (phone.isEmpty || authUserId.isEmpty) return null;
    try {
      final d = await _db.db;
      // 1. Cache idmap trước (server không cho list lại theo link cũ —
      // idmap là nguồn thật duy nhất).
      final cached = await _remoteId('customers', user.id);
      if (cached != null && cached.isNotEmpty) {
        try {
          await pb.client
              .collection('customers')
              .getOne(cached)
              .timeout(PbClient.rpcTimeout);
          return cached;
        } catch (_) {
          // Cache chết (row bị xóa tay) → tìm/tạo lại bên dưới.
        }
      }
      // 2. Best-effort tìm profile có sẵn của mình (server đã mở list
      // theo `user = auth.id`; chưa mở → rỗng/lỗi → sang tạo).
      try {
        final found = await pb.client
            .collection('customers')
            .getList(
              page: 1,
              perPage: 1,
              filter: customersMineFilter(authUserId),
            )
            .timeout(PbClient.rpcTimeout);
        if (found.items.isNotEmpty) {
          final id = found.items.first.id;
          await _saveIdmap(d, 'customers', user.id, id);
          return id;
        }
      } catch (_) {
        // List bị chặn/lỗi → sang tạo (trùng unique → tìm lại).
      }
      // 3. Tạo profile của chính mình.
      try {
        final rec = await pb.client
            .collection('customers')
            .create(
              body: buildCustomerBody(
                parkingLotId: lot,
                fullName: user.fullName.isEmpty ? phone : user.fullName,
                phone: phone,
                userId: authUserId,
              ),
            )
            .timeout(PbClient.rpcTimeout);
        await _saveIdmap(d, 'customers', user.id, rec.id);
        dev.log('server-profile: created ${rec.id} ($phone)',
            name: 'ServerProfileRepo');
        return rec.id;
      } on ClientException {
        // Trùng unique (phone/user) → tìm lại 1 lần rồi dùng.
        try {
          final found = await pb.client
              .collection('customers')
              .getList(
                page: 1,
                perPage: 1,
                filter: customersMineFilter(authUserId),
              )
              .timeout(PbClient.rpcTimeout);
          if (found.items.isNotEmpty) {
            final id = found.items.first.id;
            await _saveIdmap(d, 'customers', user.id, id);
            return id;
          }
        } catch (_) {}
        return null;
      }
    } catch (_) {
      return null;
    }
  }

  /// Đảm bảo xe server (cần `serverCustomerId` cha). Null = deferred.
  Future<String?> ensureServerVehicle({
    required int localVehicleId,
    required String plate,
    required String vehicleType,
    required String serverCustomerId,
  }) async {
    final clean = normalizePlateForPush(plate);
    if (clean.isEmpty || serverCustomerId.isEmpty) return null;
    if (!isPushableVehicleType(vehicleType)) return null;
    final PbClient? pb;
    try {
      pb = await _pbLoader().timeout(const Duration(seconds: 8));
    } catch (_) {
      return null;
    }
    if (pb == null || !pb.hasSession) return null;
    final lot = pb.parkingLotId;
    if (lot == null || lot.isEmpty) return null;
    try {
      final d = await _db.db;
      final cached = await _remoteId('vehicles', localVehicleId);
      if (cached != null && cached.isNotEmpty) {
        try {
          await pb.client
              .collection('vehicles')
              .getOne(cached)
              .timeout(PbClient.rpcTimeout);
          return cached;
        } catch (_) {
          // Cache chết → tạo/tìm lại bên dưới.
        }
      }
      try {
        final rec = await pb.client
            .collection('vehicles')
            .create(
              body: buildVehicleBody(
                licensePlate: clean,
                parkingLotId: lot,
                vehicleType: vehicleType,
                customerId: serverCustomerId,
              ),
            )
            .timeout(PbClient.rpcTimeout);
        await _saveIdmap(d, 'vehicles', localVehicleId, rec.id);
        return rec.id;
      } on ClientException {
        // Trùng biển → tìm xe cũ tái dùng.
        try {
          final res = await pb.client
              .collection('vehicles')
              .getList(
                page: 1,
                perPage: 1,
                filter: 'license_plate = "${escapePbFilterValue(clean)}"'
                    ' && parking_lot = "${escapePbFilterValue(lot)}"',
              )
              .timeout(PbClient.rpcTimeout);
          if (res.items.isEmpty) return null;
          final id = res.items.first.id;
          await _saveIdmap(d, 'vehicles', localVehicleId, id);
          return id;
        } catch (_) {
          return null;
        }
      }
    } on TimeoutException {
      return null;
    } on SocketException {
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<String?> _remoteId(String entity, int localId) async {
    try {
      final d = await _db.db;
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

  Future<void> _saveIdmap(
      Database d, String entity, int localId, String remoteId) async {
    try {
      await d.insert(
          'sync_idmap',
          {'entity': entity, 'local_id': localId, 'remote_id': remoteId},
          conflictAlgorithm: ConflictAlgorithm.replace);
    } catch (_) {}
  }
}

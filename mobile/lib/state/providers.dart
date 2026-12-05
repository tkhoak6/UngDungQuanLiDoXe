import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/format.dart';
import '../data/pb_client.dart';
import '../data/qr_key_store.dart';
import '../data/remember_session_store.dart';
import '../db/app_db.dart';
import '../models/entities.dart';
import '../repos/auth_repo.dart';
import '../repos/customer_repo.dart';
import '../repos/hybrid_auth_repo.dart';
import '../repos/parking_repo.dart';
import '../repos/pass_push_repo.dart';
import '../repos/qr_repo.dart';
import '../repos/staff_repo.dart';
import '../repos/server_profile_repo.dart';
import '../repos/sync_repo.dart';

/// Session: null = guest. Riverpod StateProvider để GoRouter redirect.
final sessionProvider = StateProvider<AppUser?>((ref) => null);

/// Nguồn phiên hiện tại: online (PocketBase) hay local ngoại tuyến.
final authSourceProvider = StateProvider<AuthSource?>((ref) => null);

/// Message "bắt login lại" sau resume fail (hết hạn/đổi pass/khóa) —
/// LoginScreen hiện 1 lần rồi xóa. Null = mở app bình thường.
final resumeNoticeProvider = StateProvider<String?>((ref) => null);

/// Tự login lại 1 lần lúc mở app (MO-018). True = đã resume session.
/// Chạy 1 lần duy nhất (FutureProvider cache) — ParkingApp hiện splash
/// trong lúc chờ, xong mới dựng router.
final sessionRestoreProvider = FutureProvider<bool>((ref) async {
  final hybrid = ref.read(hybridAuthRepoProvider);
  final attempt = await hybrid.restoreRemembered();
  if (!attempt.resumed) {
    final reason = attempt.reason;
    if (reason != null) {
      ref.read(resumeNoticeProvider.notifier).state =
          resumeMessage(reason);
    }
    return false;
  }
  ref.read(authSourceProvider.notifier).state = attempt.source;
  ref.read(sessionProvider.notifier).state = attempt.user;
  return true;
});

/// PocketBase client — khởi tạo 1 lần (đọc URL + phiên đã lưu).
final pbClientProvider = FutureProvider<PbClient>((ref) async {
  final prefs = await SharedPreferences.getInstance();
  final client = PbClient(prefs);
  await client.init();
  return client;
});

Future<PbClient?> _loadPb(Ref ref) async {
  try {
    return await ref
        .read(pbClientProvider.future)
        .timeout(const Duration(seconds: 8));
  } catch (_) {
    return null;
  }
}

final highContrastProvider = StateProvider<bool>((ref) => false);

final dbProvider = Provider<AppDb>((ref) => AppDb.instance);
final authRepoProvider =
    Provider<AuthRepo>((ref) => AuthRepo(ref.watch(dbProvider)));
final hybridAuthRepoProvider = Provider<HybridAuthRepo>((ref) =>
    HybridAuthRepo(
        ref.watch(authRepoProvider), ref.watch(dbProvider), () => _loadPb(ref)));
final parkingRepoProvider =
    Provider<ParkingRepo>((ref) => ParkingRepo(ref.watch(dbProvider)));
final customerRepoProvider =
    Provider<CustomerRepo>((ref) => CustomerRepo(ref.watch(dbProvider)));

/// MO-023 — cầu vé pending local → server (best-effort, nối BE-040).
/// MO-031 REAL-CONTRACT v2: profile → xe → vé (cần AppDb cho idmap).
/// Loader PB tái dùng `_loadPb` (null khi chưa init → push coi như offline).
final passPushRepoProvider = Provider<PassPushRepo>((ref) => PassPushRepo(
      ref.watch(customerRepoProvider),
      ref.watch(dbProvider),
      () => _loadPb(ref),
    ));

/// MO-031 — profile + xe server thật (ensure sau login/register).
final serverProfileRepoProvider = Provider<ServerProfileRepo>(
    (ref) => ServerProfileRepo(ref.watch(dbProvider), () => _loadPb(ref)));
final qrKeyStoreProvider = Provider<QrKeyStore>((ref) => QrKeyStore());
final qrRepoProvider = Provider<QrTicketRepo>(
    (ref) => QrTicketRepo(ref.watch(dbProvider), ref.watch(qrKeyStoreProvider)));
final staffRepoProvider =
    Provider<StaffRepo>((ref) => StaffRepo(ref.watch(dbProvider)));
final syncQueueProvider =
    Provider<SyncQueue>((ref) => SyncQueue(ref.watch(dbProvider)));

/// MO-026 MOB-1 — worker đồng bộ 2 chiều (outbox push + pull mine-only).
/// Loader PB tái dùng `_loadPb` (null khi chưa init → coi như offline).
final syncRepoProvider = Provider<SyncRepo>(
    (ref) => SyncRepo(ref.watch(dbProvider), () => _loadPb(ref)));

/// Trạng thái sync hiển thị 1 dòng nhỏ ở UI (không banner đỏ khi offline).
/// null = chưa chạy vòng nào (mở app lần đầu / guest chưa login).
final syncStatusProvider = StateProvider<SyncStatus?>((ref) => null);

final offlineProvider = StreamProvider<bool>((ref) {
  final c = Connectivity();
  return c.onConnectivityChanged
      .map((results) => results.contains(ConnectivityResult.none));
});

/// MO-026 MOB-1 + MO-027 P1/P3 — 1 dòng trạng thái sync (không banner đỏ).
/// - `at` null + offline → chưa đồng bộ lần nào: "Ngoại tuyến — …".
/// - `pending` > 0 → thêm "Còn N thay đổi chưa gửi".
/// - `payBlocked` → dòng vàng cảnh báo thu ngân (gate lite persist).
class SyncStatus {
  const SyncStatus(
      {this.at, this.offline = true, this.pending = 0, this.payBlocked = false});

  final DateTime? at;
  final bool offline;

  /// Số thay đổi local còn kẹt chưa đẩy lên server.
  final int pending;

  /// Gate money-safety lite đang khóa nhóm payments.
  final bool payBlocked;
}

/// Pure — text 1 dòng trạng thái sync (MO-027 P1, test được không cần widget).
/// - Chưa sync lần nào → dòng offline.
/// - Offline + có `at` cũ → "Ngoại tuyến (lần cuối lúc HH:MM)…" (giờ cũ gắn
///   chữ "lúc", không giả vờ vừa xong — DS-027 §1b).
/// - Online + `at` → "Đã đồng bộ HH:MM"; kèm pending khi > 0.
String syncLineText({required DateTime? at, required bool offline, int pending = 0}) {
  String two(int v) => v.toString().padLeft(2, '0');
  final pend = pending > 0 ? ' Còn $pending thay đổi chưa gửi.' : '';
  if (at == null) return 'Ngoại tuyến — sẽ đồng bộ khi có mạng.$pend';
  if (offline) {
    return 'Ngoại tuyến (lần cuối lúc ${two(at.hour)}:${two(at.minute)})'
        ' — sẽ đồng bộ khi có mạng.$pend';
  }
  return 'Đã đồng bộ ${two(at.hour)}:${two(at.minute)}.$pend';
}

/// Pure — nhãn giá khu trên map (MO-027 P2a, DS-027 §2a).
/// Zone pull về local giá = 0 (local-only) → KHÔNG render "0₫/giờ"
/// (gây hiểu là miễn phí) mà hiện "Liên hệ quầy".
String zonePriceLabel({required String code, required int pricePerHour}) {
  if (pricePerHour <= 0) return 'Khu $code · Liên hệ quầy';
  return 'Khu $code · ${vnd(pricePerHour)}/giờ';
}

/// Breadcrumb vai trò cho redirect: guest / customer / staff / admin.
String roleOf(AppUser? u) => u == null ? 'guest' : u.roleName;

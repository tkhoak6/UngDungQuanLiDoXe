import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/qr_ticket.dart';
import '../core/retained_future.dart';
import '../core/tokens.dart';
import '../core/auth_messages.dart';
import '../core/validators.dart';
import '../models/entities.dart';
import '../notifications/notifications.dart';
import '../repos/auth_repo.dart';
import '../repos/hybrid_auth_repo.dart';
import '../state/providers.dart';
import '../state/session_actions.dart';
import '../widgets/ui.dart';

/// Cá nhân (P1 một cột): SĐT read-only + họ tên + đổi MK + đăng xuất.
class ProfileScreen extends ConsumerStatefulWidget {
  const ProfileScreen({super.key});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen> {
  final _name = TextEditingController();
  final _cur = TextEditingController();
  final _fresh = TextEditingController();
  final _confirm = TextEditingController();
  bool _dirty = false;
  bool _saving = false;
  String? _msg;

  /// RV5-04: cờ pending đồng bộ tài khoản (null = đang tải).
  bool? _needsSync;
  bool _syncing = false;

  @override
  void dispose() {
    _name.dispose();
    _cur.dispose();
    _fresh.dispose();
    _confirm.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final me = ref.watch(sessionProvider);
    if (me == null) {
      return const Center(child: Text('Chưa đăng nhập.'));
    }
    if (_name.text.isEmpty && !_dirty) _name.text = me.fullName;
    final highContrast = ref.watch(highContrastProvider);
    final source = ref.watch(authSourceProvider);
    _loadSyncFlag(me);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Cá nhân', style: AppText.appBar),
        actions: [
          IconButton(
            tooltip: 'Máy chủ',
            onPressed: () => context.push('/settings'),
            icon: const Icon(Icons.dns_outlined),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(AppGaps.s16),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(AppGaps.s16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Thông tin', style: AppText.cardTitle),
                  const SizedBox(height: AppGaps.s12),
                  Text(me.phone ?? me.username,
                      style: AppText.mono(14)),
                  const Text('Dùng để đăng nhập',
                      style: AppText.helper),
                  const SizedBox(height: AppGaps.s12),
                  TextField(
                    controller: _name,
                    decoration: const InputDecoration(
                        labelText: 'Họ và tên'),
                    onChanged: (_) =>
                        setState(() => _dirty = true),
                  ),
                  const SizedBox(height: AppGaps.s12),
                  PrimaryButton(
                    label: _saving ? 'Đang lưu…' : 'Lưu thay đổi',
                    loading: _saving,
                    onPressed: !_dirty
                        ? null
                        : () => _saveName(me),
                  ),
                  const Text(
                    'Muốn đổi số điện thoại — vui lòng ra quầy.',
                    style: AppText.helper,
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: AppGaps.s24),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(AppGaps.s16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Đồng bộ máy chủ',
                      style: AppText.cardTitle),
                  const SizedBox(height: AppGaps.s8),
                  Row(
                    children: [
                      const Text('Trạng thái: ',
                          style: AppText.helper),
                      if (_needsSync == null)
                        const Text('Đang kiểm tra…',
                            style: AppText.helper)
                      else if (_needsSync!)
                        AppBadge.warning('Chưa đồng bộ')
                      else
                        AppBadge.success('Đã đồng bộ'),
                    ],
                  ),
                  // RV5-04: tài khoản tạo offline cần nút đẩy thật (nhập
                  // lại MK vì app KHÔNG lưu password). Retry tự động lúc
                  // mở app không thể thiếu MK nên banner này giữ tới khi
                  // user đồng bộ tay (ghi rõ giới hạn trong summary).
                  if (_needsSync == true) ...[
                    const SizedBox(height: AppGaps.s8),
                    const Text(
                      'Tài khoản mới tạo/đổi mật khẩu offline nên chỉ nằm '
                      'trên máy này. Mất/cài lại máy là mất tài khoản.',
                      style: AppText.helper,
                    ),
                  ],
                  const SizedBox(height: AppGaps.s12),
                  PrimaryButton(
                    label: _syncing ? 'Đang đồng bộ…' : 'Đồng bộ ngay',
                    loading: _syncing,
                    onPressed: () => _syncNow(me),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: AppGaps.s24),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(AppGaps.s16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Đổi mật khẩu',
                      style: AppText.cardTitle),
                  const SizedBox(height: AppGaps.s12),
                  TextField(
                      controller: _cur,
                      obscureText: true,
                      decoration: const InputDecoration(
                          labelText: 'Mật khẩu hiện tại')),
                  const SizedBox(height: AppGaps.s12),
                  TextField(
                      controller: _fresh,
                      obscureText: true,
                      decoration: const InputDecoration(
                          labelText: 'Mật khẩu mới (≥6 ký tự)')),
                  const SizedBox(height: AppGaps.s12),
                  TextField(
                      controller: _confirm,
                      obscureText: true,
                      decoration: const InputDecoration(
                          labelText: 'Xác nhận mật khẩu mới')),
                  const SizedBox(height: AppGaps.s12),
                  PrimaryButton(
                    label: 'Đổi mật khẩu',
                    onPressed: () => _changePassword(me),
                  ),
                ],
              ),
            ),
          ),
          if (_msg != null) ...[
            const SizedBox(height: AppGaps.s12),
            Text(_msg!, style: AppText.body),
          ],
          const SizedBox(height: AppGaps.s24),
          Row(
            children: [
              const Text('Chế độ: ', style: AppText.helper),
              source == AuthSource.local
                  ? AppBadge.warning('Ngoại tuyến (local)')
                  : AppBadge.success('Online (PocketBase)'),
            ],
          ),
          const SizedBox(height: AppGaps.s8),
          SwitchListTile(
            title: const Text('Tương phản cao'),
            value: highContrast,
            onChanged: (v) => ref
                .read(highContrastProvider.notifier)
                .state = v,
          ),
          // MO-015 §5.2: toggle trạng thái Thông báo + Mở cài đặt.
          const NotifStatusTile(),
          const SizedBox(height: AppGaps.s8),
          PrimaryButton(
            label: 'Đăng xuất',
            danger: true,
            onPressed: () {
              signOut(ref);
              context.go('/map');
            },
          ),
          const SizedBox(height: AppGaps.s8),
          const Text('Parking Mobile V1 · build 1.0.0+1',
              style: AppText.helper, textAlign: TextAlign.center),
        ],
      ),
    );
  }

  Future<void> _saveName(AppUser me) async {
    final err = Validators.fullName(_name.text);
    if (err != null) {
      setState(() => _msg = err);
      return;
    }
    setState(() => _saving = true);
    try {
      final updated = await ref
          .read(authRepoProvider)
          .updateProfileName(me.id, _name.text);
      ref.read(sessionProvider.notifier).state = updated;
      setState(() {
        _dirty = false;
        _msg = 'Đã cập nhật họ tên.';
      });
    } on AuthException catch (e) {
      setState(() => _msg = e.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _changePassword(AppUser me) async {
    final err = Validators.newPassword(_fresh.text, _cur.text) ??
        Validators.confirmPassword(_confirm.text, _fresh.text);
    if (err != null) {
      setState(() => _msg = err);
      return;
    }
    try {
      // RV5-15: thử đẩy lên server TRƯỚC — server từ chối thì local
      // giữ nguyên + báo rõ; offline thì đổi local + gắn cờ.
      final outcome =
          await ref.read(hybridAuthRepoProvider).changePassword(
                userId: me.id,
                current: _cur.text,
                fresh: _fresh.text,
              );
      if (!mounted) return;
      final note = outcome == PasswordChangeOutcome.pushed
          ? 'Đổi mật khẩu thành công (đã đồng bộ máy chủ). Vui lòng đăng nhập lại.'
          : 'Đã đổi trên máy này — sẽ đồng bộ khi có mạng. Vui lòng đăng nhập lại.';
      // RV5-15: bắt login lại phiên hiện tại (thu hồi remember).
      await signOut(ref);
      if (!mounted) return;
      context.go('/login');
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(note)));
    } on AuthException catch (e) {
      setState(() => _msg = friendlyAuthMessage(e));
    }
  }

  /// RV5-04: đồng bộ tay tài khoản còn cờ pending (hỏi lại MK, KHÔNG lưu).
  Future<void> _syncNow(AppUser me) async {
    final pw = await showDialog<String>(
      context: context,
      builder: (ctx) {
        final c = TextEditingController();
        return AlertDialog(
          title: const Text('Đồng bộ tài khoản'),
          content: TextField(
            controller: c,
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(
                labelText: 'Nhập mật khẩu để xác thực'),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('Hủy'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(c.text),
              child: const Text('Đồng bộ'),
            ),
          ],
        );
      },
    );
    if (pw == null || pw.isEmpty) return;
    if (!context.mounted) return;
    setState(() => _syncing = true);
    try {
      await ref
          .read(hybridAuthRepoProvider)
          .syncAccountNow(userId: me.id, password: pw);
      if (!mounted) return;
      setState(() {
        _needsSync = false;
        _msg = 'Đã đồng bộ tài khoản lên máy chủ.';
      });
    } on AuthException catch (e) {
      if (!mounted) return;
      setState(() => _msg = friendlyAuthMessage(e));
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  /// RV5-04: tải cờ pending 1 lần (refresh sau mỗi lần đồng bộ tay).
  void _loadSyncFlag(AppUser me) {
    if (_needsSync != null) return;
    ref.read(authRepoProvider).needsServerSync(me.id).then((v) {
      if (mounted) setState(() => _needsSync = v);
    }).catchError((_) {});
  }
}

/// Tôi (staff): hồ sơ gọn + lịch sử ca mình + đồng bộ + đăng xuất.
class StaffMeScreen extends ConsumerStatefulWidget {
  const StaffMeScreen({super.key});

  @override
  ConsumerState<StaffMeScreen> createState() => _StaffMeScreenState();
}

class _StaffMeScreenState extends ConsumerState<StaffMeScreen> {
  int _reload = 0;
  final _key = TextEditingController();
  String? _keyMsg;
  bool _keySaving = false;
  // MO-013: ô dán khóa nằm trong FutureBuilder — giữ future để setState
  // (lưu/xóa khóa, đồng bộ…) không remount ô nhập.
  final _hasKeyRet = RetainedFuture<bool>();

  /// Tải lại trạng thái khóa sau lưu/xóa. Giữ value cũ lúc chờ.
  void _refreshKey() {
    if (!mounted) return;
    setState(() {
      _hasKeyRet.refresh(() => ref.read(qrKeyStoreProvider).hasKey);
    });
  }

  @override
  void dispose() {
    _key.dispose();
    super.dispose();
  }

  Future<void> _saveKey() async {
    final v = _key.text.trim();
    if (!QrTicket.isValidKeyB64(v)) {
      setState(() => _keyMsg =
          'Khóa không hợp lệ (cần base64 đúng 256-bit). Hỏi quản trị viên.');
      return;
    }
    setState(() {
      _keySaving = true;
      _keyMsg = null;
    });
    try {
      await ref.read(qrKeyStoreProvider).saveKey(keyB64: v);
      _key.clear();
      if (mounted) {
        _refreshKey();
        setState(() => _keyMsg = 'Đã lưu khóa QR trên máy này.');
      }
    } finally {
      if (mounted) setState(() => _keySaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // ignore: unused_local_variable
    final reload = _reload;
    final me = ref.watch(sessionProvider);
    if (me == null) {
      return const Center(child: Text('Chưa đăng nhập.'));
    }
    final repo = ref.watch(staffRepoProvider);
    final sync = ref.watch(syncQueueProvider);
    final canReport =
        resolvePerm(roleName: me.roleName, perms: me.permissions, key: 'report_self') ==
            1;
    final source = ref.watch(authSourceProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Tôi', style: AppText.appBar),
        actions: [
          IconButton(
            tooltip: 'Máy chủ',
            onPressed: () => context.push('/settings'),
            icon: const Icon(Icons.dns_outlined),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(AppGaps.s16),
        children: [
          Card(
            child: ListTile(
              title: Text(me.fullName, style: AppText.cardTitle),
              subtitle: Text(
                  '${me.roleName} · ${me.phone ?? me.username}'),
              trailing: source == AuthSource.local
                  ? AppBadge.warning('Local')
                  : AppBadge.success('Online'),
            ),
          ),
          const SizedBox(height: AppGaps.s16),
          if (canReport) ...[
            const Text('Lịch sử ca của tôi',
                style: AppText.cardTitle),
            FutureBuilder<List<AttendanceRow>>(
              future: repo.history(me.id),
              builder: (context, snap) {
                if (snap.connectionState ==
                    ConnectionState.waiting) {
                  return const LoadingList(rows: 2);
                }
                final rows = snap.data ?? [];
                if (rows.isEmpty) {
                  return const EmptyView(
                    title: 'Chưa có ca nào',
                    hint: 'Chấm công ở tab Chấm công.',
                  );
                }
                return Column(
                  children: rows
                      .map((a) => Card(
                            child: ListTile(
                              title: Text(
                                  '${a.shiftName} · ${a.workDate}'),
                              subtitle: Text(
                                  '${a.checkInAt ?? '—'} → ${a.checkOutAt ?? 'đang trực'}'),
                              trailing: a.checkOutAt == null
                                  ? AppBadge.info(
                                      'Đang trực')
                                  : AppBadge.success(
                                      'Đã chốt'),
                            ),
                          ))
                      .toList(),
                );
              },
            ),
          ],
          const SizedBox(height: AppGaps.s16),
          const Text('Khóa QR (máy này)', style: AppText.cardTitle),
          const SizedBox(height: AppGaps.s8),
          FutureBuilder<bool>(
            // MO-013: future giữ qua rebuild — setState không remount ô khóa.
            future: _hasKeyRet.of(
                'qr-key', () => ref.watch(qrKeyStoreProvider).hasKey),
            builder: (context, snap) {
              final has = snap.data ?? _hasKeyRet.value ?? false;
              return Card(
                child: Padding(
                  padding: const EdgeInsets.all(AppGaps.s12),
                  child: Column(
                    crossAxisAlignment:
                        CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              has
                                  ? 'Đã có khóa — quét QR offline được.'
                                  : 'Chưa có khóa — quét QR sẽ báo “chưa xác thực”.',
                              style: AppText.body,
                            ),
                          ),
                          const SizedBox(width: AppGaps.s8),
                          has
                              ? AppBadge.success('Có khóa')
                              : AppBadge.warning('Chưa có'),
                        ],
                      ),
                      const SizedBox(height: AppGaps.s8),
                      TextField(
                        controller: _key,
                        decoration: const InputDecoration(
                          labelText: 'Dán khóa (base64 từ quản trị viên)',
                          helperText:
                              'Chỉ nhập 1 lần khi có mạng. Khóa lưu trong Keystore, không hiện lại.',
                        ),
                      ),
                      if (_keyMsg != null) ...[
                        const SizedBox(height: AppGaps.s4),
                        Text(_keyMsg!, style: AppText.helper),
                      ],
                      const SizedBox(height: AppGaps.s8),
                      Row(
                        children: [
                          Expanded(
                            child: SizedBox(
                              height: 48,
                              child: OutlinedButton(
                                onPressed: _keySaving
                                    ? null
                                    : _saveKey,
                                child: Text(_keySaving
                                    ? 'Đang lưu…'
                                    : 'Lưu khóa'),
                              ),
                            ),
                          ),
                          if (has) ...[
                            const SizedBox(width: AppGaps.s8),
                            SizedBox(
                              height: 48,
                              child: TextButton(
                                onPressed: () async {
                                  await ref
                                      .read(qrKeyStoreProvider)
                                      .clear();
                                  if (mounted) {
                                    _refreshKey();
                                    setState(() => _keyMsg =
                                        'Đã xóa khóa trên máy này.');
                                  }
                                },
                                child: const Text('Xóa'),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
          const SizedBox(height: AppGaps.s16),
          FutureBuilder<int>(
            future: sync.pending(),
            builder: (context, snap) {
              final q = snap.data ?? 0;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // RV5-05: nhãn trung thực — V1 chỉ "ghi nhận kiểm tra",
                  // KHÔNG đẩy pending nào lên server (sync thật là P2).
                  PrimaryButton(
                    label: 'Ghi nhận kiểm tra ($q)',
                    onPressed: () async {
                      await sync.pushNow();
                      if (!context.mounted) return;
                      setState(() => _reload++);
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                            content: Text('Đã ghi nhận kiểm tra — '
                                'số liệu vẫn chờ đồng bộ máy chủ (P2).')),
                      );
                    },
                  ),
                  const SizedBox(height: AppGaps.s4),
                  const Text(
                    'Chưa đẩy lên máy chủ — đồng bộ thật ở P2.',
                    style: AppText.helper,
                    textAlign: TextAlign.center,
                  ),
                ],
              );
            },
          ),
          // MO-015 §5.2: toggle trạng thái Thông báo + Mở cài đặt.
          const NotifStatusTile(),
          const SizedBox(height: AppGaps.s12),
          PrimaryButton(
            label: 'Đăng xuất',
            danger: true,
            onPressed: () {
              signOut(ref);
              context.go('/map');
            },
          ),
        ],
      ),
    );
  }
}

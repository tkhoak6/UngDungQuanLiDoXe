import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/tokens.dart';
import '../core/auth_messages.dart';
import '../core/validators.dart';
import '../models/entities.dart';
import '../repos/auth_repo.dart';
import '../repos/hybrid_auth_repo.dart';
import '../state/providers.dart';
import '../state/session_actions.dart';
import '../widgets/ui.dart';

String _friendly(AuthException e) => friendlyAuthMessage(e);

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _user = TextEditingController();
  final _pass = TextEditingController();
  bool _obscure = true;
  bool _loading = false;

  /// MO-018 QUYẾT ĐỊNH: default ON — mobile là máy cá nhân, token nằm
  /// Keystore/Keychain + hash-only trong DB + xoay vòng + thu hồi khi
  /// logout (mirror BE-023). Tắt = phiên chỉ tồn tại tới khi thoát app.
  bool _remember = true;
  bool _noticeShown = false;
  String? _userErr;
  String? _passErr;
  String? _banner;

  Future<void> _submit() async {
    final userErr = _user.text.trim().length < 3
        ? 'Nhập SĐT (khách) hoặc tên đăng nhập (nhân viên).'
        : null;
    final passErr = Validators.password(_pass.text);
    setState(() {
      _userErr = userErr;
      _passErr = passErr;
      _banner = null;
    });
    if (userErr != null || passErr != null) return;
    // RV5-03: máy dùng chung — xem trước máy đang nhớ ai để báo rõ
    // khi login SĐT khác đè lên (best-effort, không chặn login).
    AppUser? rememberedBefore;
    try {
      rememberedBefore =
          await ref.read(hybridAuthRepoProvider).peekRememberedUser();
    } catch (_) {
      rememberedBefore = null;
    }
    setState(() => _loading = true);
    try {
      final res = await ref
          .read(hybridAuthRepoProvider)
          .login(_user.text, _pass.text);
      ref.read(authSourceProvider.notifier).state = res.source;
      ref.read(sessionProvider.notifier).state = res.user;
      // MO-018: ON → lưu remember (mở app sau tự vào); OFF → thu hồi
      // token cũ của máy (nếu có) để không tự resume lại.
      if (_remember) {
        await ref.read(hybridAuthRepoProvider).persistRememberMe(res.user.id);
      } else {
        await ref.read(hybridAuthRepoProvider).clearRemembered();
      }
      // RV5-03: login user khác khi máy đang nhớ user cũ → toast rõ.
      if (rememberedBefore != null &&
          rememberedBefore.id != res.user.id &&
          mounted) {
        final oldPhone =
            rememberedBefore.phone ?? rememberedBefore.username;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text('Máy đang nhớ $oldPhone — '
                  'tài khoản đó cần đăng nhập lại trên máy này.')),
        );
      }
    } on AuthException catch (e) {
      setState(() => _banner = _friendly(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    _user.dispose();
    _pass.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // MO-018: resume fail (hết hạn/đổi pass/khóa) → banner 1 lần ở form
    // login, rồi xóa để lần sau không hiện lại.
    if (!_noticeShown) {
      _noticeShown = true;
      final notice = ref.read(resumeNoticeProvider);
      if (notice != null && notice.isNotEmpty) {
        _banner = notice;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          ref.read(resumeNoticeProvider.notifier).state = null;
        });
      }
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text('Đăng nhập', style: AppText.appBar),
        actions: [
          IconButton(
            tooltip: 'Máy chủ',
            onPressed: () => context.push('/settings'),
            icon: const Icon(Icons.dns_outlined),
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppGaps.s16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_banner != null)
              ErrorBanner(
                  message: _banner!, onRetry: () => setState(() {})),
            TextField(
              controller: _user,
              keyboardType: TextInputType.text,
              textInputAction: TextInputAction.next,
              // K1 — tắt autocorrect/suggestions cho ô SĐT/username.
              autocorrect: false,
              enableSuggestions: false,
              textCapitalization: TextCapitalization.none,
              decoration: InputDecoration(
                labelText: 'SĐT (khách) / Tên đăng nhập (nhân viên)',
                errorText: _userErr,
              ),
              onChanged: (_) =>
                  setState(() => _userErr = null),
            ),
            const SizedBox(height: AppGaps.s12),
            TextField(
              controller: _pass,
              obscureText: _obscure,
              textInputAction: TextInputAction.done,
              // K1 — tắt autocorrect/suggestions cho ô mật khẩu.
              autocorrect: false,
              enableSuggestions: false,
              onSubmitted: (_) => _submit(),
              decoration: InputDecoration(
                labelText: 'Mật khẩu',
                errorText: _passErr,
                suffixIcon: IconButton(
                  tooltip: _obscure ? 'Hiện mật khẩu' : 'Ẩn mật khẩu',
                  onPressed: () =>
                      setState(() => _obscure = !_obscure),
                  icon: Icon(
                      _obscure ? Icons.visibility : Icons.visibility_off),
                ),
              ),
              onChanged: (_) =>
                  setState(() => _passErr = null),
            ),
            const SizedBox(height: AppGaps.s24),
            PrimaryButton(
                label: _loading ? 'Đang đăng nhập…' : 'Đăng nhập',
                loading: _loading,
                onPressed: _submit),
            // MO-018: ghi nhớ đăng nhập — default ON (máy cá nhân).
            CheckboxListTile(
              value: _remember,
              onChanged: (v) =>
                  setState(() => _remember = v ?? true),
              title: const Text('Ghi nhớ đăng nhập'),
              subtitle: const Text(
                  'Tự đăng nhập lại trong 30 ngày trên máy này.'),
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
            ),
            SizedBox(
              height: 48,
              child: TextButton(
                onPressed: () => context.push('/register'),
                child: const Text('Chưa có tài khoản? Đăng ký bằng SĐT'),
              ),
            ),
            SizedBox(
              height: 48,
              child: TextButton(
                onPressed: () => context.go('/map'),
                child: const Text('Tiếp tục xem sơ đồ (không cần login)'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  final _phone = TextEditingController();
  final _name = TextEditingController();
  final _pass = TextEditingController();
  final _confirm = TextEditingController();
  bool _loading = false;
  String? _phoneErr;
  String? _nameErr;
  String? _passErr;
  String? _confirmErr;
  String? _banner;
  String? _syncNote;

  Future<void> _submit() async {
    final phoneErr = Validators.phone(_phone.text);
    final nameErr = Validators.fullName(_name.text);
    final passErr = Validators.password(_pass.text);
    final confirmErr =
        Validators.confirmPassword(_confirm.text, _pass.text);
    setState(() {
      _phoneErr = phoneErr;
      _nameErr = nameErr;
      _passErr = passErr;
      _confirmErr = confirmErr;
      _banner = null;
      _syncNote = null;
    });
    if (phoneErr != null ||
        nameErr != null ||
        passErr != null ||
        confirmErr != null) {
      return;
    }
    setState(() => _loading = true);
    try {
      final res =
          await ref.read(hybridAuthRepoProvider).registerCustomer(
                phone: _phone.text,
                password: _pass.text,
                fullName: _name.text,
              );
      ref.read(authSourceProvider.notifier).state = res.source;
      ref.read(sessionProvider.notifier).state = res.user;
      // MO-018: đăng ký xong cũng remember luôn (default ON như login).
      await ref.read(hybridAuthRepoProvider).persistRememberMe(res.user.id);
      // MO-010 offline-first: register luôn thành công local → vào app
      // ngay. Banner đỏ chỉ còn cho lỗi local (SĐT trùng trên máy, MK
      // yếu…); server fail thì hiện note vàng, không chặn luồng.
      final pendingSync = res.source == AuthSource.local;
      if (mounted) {
        setState(() {
          _syncNote = pendingSync
              ? 'Đã tạo tài khoản trên máy — chưa đồng bộ lên máy chủ, '
                'sẽ thử lại khi có mạng.'
              : null;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(pendingSync
                ? 'Đăng ký thành công. Đã lưu trên máy, sẽ đồng bộ lên '
                    'máy chủ khi có mạng.'
                : 'Đăng ký thành công.'),
          ),
        );
      }
    } on AuthException catch (e) {
      setState(() => _banner = _friendly(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    _phone.dispose();
    _name.dispose();
    _pass.dispose();
    _confirm.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Đăng ký', style: AppText.appBar)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppGaps.s16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_banner != null)
              ErrorBanner(
                  message: _banner!, onRetry: () => setState(() {})),
            if (_syncNote != null) _PendingSyncNote(text: _syncNote!),
            TextField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              // K1 — tắt autocorrect/suggestions cho ô SĐT.
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(
                labelText: 'Số điện thoại (dùng để đăng nhập)',
                errorText: _phoneErr,
              ),
              onChanged: (_) =>
                  setState(() => _phoneErr = null),
            ),
            const SizedBox(height: AppGaps.s12),
            TextField(
              controller: _name,
              textInputAction: TextInputAction.next,
              // K1 — tắt autocorrect/suggestions cho ô họ tên đăng ký.
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(
                labelText: 'Họ và tên',
                errorText: _nameErr,
              ),
              onChanged: (_) =>
                  setState(() => _nameErr = null),
            ),
            const SizedBox(height: AppGaps.s12),
            TextField(
              controller: _pass,
              obscureText: true,
              decoration: InputDecoration(
                labelText: 'Mật khẩu (≥6 ký tự)',
                errorText: _passErr,
              ),
              onChanged: (_) =>
                  setState(() => _passErr = null),
            ),
            const SizedBox(height: AppGaps.s12),
            TextField(
              controller: _confirm,
              obscureText: true,
              onSubmitted: (_) => _submit(),
              decoration: InputDecoration(
                labelText: 'Xác nhận mật khẩu',
                errorText: _confirmErr,
              ),
              onChanged: (_) =>
                  setState(() => _confirmErr = null),
            ),
            const SizedBox(height: AppGaps.s24),
            PrimaryButton(
              label: _loading ? 'Đang đăng ký…' : 'Đăng ký',
              loading: _loading,
              onPressed: _submit,
            ),
          ],
        ),
      ),
    );
  }
}

class AdminBlockScreen extends ConsumerWidget {
  const AdminBlockScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Parking Mobile'),
        actions: [
          IconButton(
            tooltip: 'Máy chủ',
            onPressed: () => context.push('/settings'),
            icon: const Icon(Icons.dns_outlined),
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(AppGaps.s24),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Icon(Icons.admin_panel_settings,
                size: 64, color: AppColors.primary),
            const SizedBox(height: AppGaps.s16),
            const Text(
              'Quản trị dùng bản desktop',
              style: AppText.cardTitle,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: AppGaps.s8),
            const Text(
              'Mobile V1 chưa hỗ trợ quản trị (P2). '
              'Vui lòng dùng app desktop.',
              style: AppText.body,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: AppGaps.s24),
            PrimaryButton(
              label: 'Đăng xuất',
              danger: true,
              onPressed: () => signOut(ref),
            ),
          ],
        ),
      ),
    );
  }
}

/// Note vàng "chưa đồng bộ máy chủ" (MO-010) — KHÔNG phải lỗi chặn luồng:
/// không có nút "Thử lại", không màu đỏ, có text đầy đủ cho a11y.
class _PendingSyncNote extends StatelessWidget {
  const _PendingSyncNote({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: AppGaps.s12),
      padding: const EdgeInsets.all(AppGaps.s12),
      decoration: BoxDecoration(
        color: AppColors.warningTint,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.warning),
      ),
      child: Row(
        children: [
          const Icon(Icons.cloud_off,
              size: 20, color: AppColors.warningText),
          const SizedBox(width: AppGaps.s8),
          Expanded(
            child: Text(
              text,
              style: AppText.body.copyWith(color: AppColors.warningText),
            ),
          ),
        ],
      ),
    );
  }
}

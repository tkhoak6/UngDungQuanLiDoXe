import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/tokens.dart';
import '../state/providers.dart';

/// MO-026 MOB-1 + MO-027 P1/P3 — 1 dòng trạng thái sync (xám, không banner đỏ).
/// - Chưa sync lần nào / đang ngoại tuyến → "Ngoại tuyến — sẽ đồng bộ khi có mạng."
/// - Offline + có giờ cũ → "Ngoại tuyến (lần cuối lúc HH:MM)…" (không giả vờ mới).
/// - Pending > 0 → "Còn N thay đổi chưa gửi."
/// - Gate lite khóa payments → dòng vàng "Thanh toán tạm giữ đồng bộ — báo quầy."
/// Nút refresh chạy 1 vòng push + pull (best-effort, không chặn UI).
class SyncStatusLine extends ConsumerStatefulWidget {
  const SyncStatusLine({super.key, this.compact = false});

  final bool compact;

  @override
  ConsumerState<SyncStatusLine> createState() => _SyncStatusLineState();
}

class _SyncStatusLineState extends ConsumerState<SyncStatusLine> {
  bool _running = false;

  Future<void> _refresh() async {
    if (_running) return;
    setState(() => _running = true);
    try {
      final me = ref.read(sessionProvider);
      final r = await ref.read(syncRepoProvider).syncNow(user: me);
      final prev = ref.read(syncStatusProvider);
      // MO-027 P1: `r.at` null (pull không collection nào thành công) →
      // giữ `at` cũ, đánh offline để hiện "lần cuối lúc HH:MM".
      ref.read(syncStatusProvider.notifier).state = SyncStatus(
        at: r.at ?? prev?.at,
        offline: r.at == null ? true : r.offline,
        pending: r.pending,
        payBlocked: r.payBlocked,
      );
    } catch (_) {
      // Best-effort — giữ dòng trạng thái cũ.
    } finally {
      if (mounted) setState(() => _running = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = ref.watch(syncStatusProvider);
    final offline = ref.watch(offlineProvider).maybeWhen(
          data: (v) => v || (st?.offline ?? true),
          orElse: () => st?.offline ?? true,
        );
    final at = st?.at;
    final pending = st?.pending ?? 0;
    final payBlocked = st?.payBlocked ?? false;
    // MO-027 P3: gate khóa → vàng cảnh báo (thu ngân biết đang chặn đẩy tiền).
    if (payBlocked) {
      return _line(
        context,
        text: '${syncLineText(at: at, offline: offline, pending: pending)} '
            'Thanh toán tạm giữ đồng bộ — báo quầy.',
        warning: true,
      );
    }
    return _line(
      context,
      text: syncLineText(at: at, offline: offline, pending: pending),
      warning: false,
    );
  }

  Widget _line(BuildContext context, {required String text, required bool warning}) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: widget.compact
          ? EdgeInsets.zero
          : const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Row(
        children: [
          Expanded(
            child: Text(
              text,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: warning ? AppColors.warningText : scheme.outline,
                  ),
              semanticsLabel: text,
            ),
          ),
          SizedBox(
            width: 36,
            height: 36,
            child: IconButton(
              tooltip: 'Đồng bộ ngay',
              onPressed: _running ? null : _refresh,
              icon: _running
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.sync, size: 18),
            ),
          ),
        ],
      ),
    );
  }
}

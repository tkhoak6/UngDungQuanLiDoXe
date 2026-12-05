import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/providers.dart';

/// MO-026 MOB-1 — 1 dòng trạng thái sync (xám, không banner đỏ khi offline).
/// - Chưa sync lần nào / đang ngoại tuyến → "Ngoại tuyến — sẽ đồng bộ khi có mạng."
/// - Đã sync → "Đã đồng bộ HH:MM".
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
      ref.read(syncStatusProvider.notifier).state =
          SyncStatus(at: r.at ?? ref.read(syncStatusProvider)?.at, offline: r.offline && r.at == null);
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
          data: (v) => v,
          orElse: () => st?.offline ?? true,
        );
    final at = st?.at;
    final text = (at == null || (offline && st == null))
        ? 'Ngoại tuyến — sẽ đồng bộ khi có mạng.'
        : 'Đã đồng bộ ${_two(at.hour)}:${_two(at.minute)}';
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
                    color: Theme.of(context).colorScheme.outline,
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

  String _two(int v) => v.toString().padLeft(2, '0');
}

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/format.dart';
import '../core/retained_future.dart';
import '../core/tokens.dart';
import '../models/entities.dart';
import '../notifications/notifications.dart';
import '../state/providers.dart';
import '../state/session_actions.dart';
import '../widgets/sync_status.dart';
import '../widgets/ui.dart';

/// Sơ đồ chỗ trống — guest + customer dùng chung.
/// Grid 4 cột, poll 30s + manual refresh, pause khi backgrounded.
class MapScreen extends ConsumerStatefulWidget {
  const MapScreen({super.key});

  @override
  ConsumerState<MapScreen> createState() => _MapScreenState();
}

class _MapScreenState extends ConsumerState<MapScreen>
    with WidgetsBindingObserver {
  int? _zoneId;
  DateTime? _refreshedAt;
  Timer? _timer;
  String? _error;
  // L4 — giữ Future qua rebuild (pattern MO-013): timer tick 30s gọi
  // refresh() thay vì tạo future mới trong build → không nháy/mất focus.
  final _zonesRet = RetainedFuture<List<ParkingZone>>();
  final _spotsRet = RetainedFuture<List<SpotCell>>();
  final _availRet = RetainedFuture<List<ZoneAvailability>>();

  /// Tải lại tường minh (nút Làm mới, timer 30s, sau đổi khu).
  void _refresh() {
    if (!mounted) return;
    final repo = ref.read(parkingRepoProvider);
    final zoneId = _zoneId;
    setState(() {
      _zonesRet.refresh(() => repo.zones());
      if (zoneId != null) {
        _spotsRet.refresh(() => repo.spots(zoneId));
      }
      _availRet.refresh(() => repo.availability());
    });
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _timer = Timer.periodic(const Duration(seconds: 30), (_) {
      _refresh();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _timer?.cancel();
      _timer = null;
    } else if (state == AppLifecycleState.resumed && _timer == null) {
      _timer = Timer.periodic(const Duration(seconds: 30), (_) {
        _refresh();
      });
      _refresh();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final repo = ref.watch(parkingRepoProvider);
    final highContrast = ref.watch(highContrastProvider);
    final session = ref.watch(sessionProvider);

    return Scaffold(
      appBar: AppBar(
        toolbarHeight: 56,
        title: const Text('Sơ đồ trống', style: AppText.appBar),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: AppGaps.s16),
            child: Center(
              child: Text(fmtTime(DateTime.now()),
                  style: AppText.mono(12)),
            ),
          ),
          // MO-018: đăng xuất ngay từ màn chính (thu hồi remember token).
          if (session != null)
            IconButton(
              tooltip: 'Đăng xuất',
              onPressed: () {
                signOut(ref);
                context.go('/map');
              },
              icon: const Icon(Icons.logout),
            ),
        ],
      ),
      body: FutureBuilder<List<ParkingZone>>(
        // L4 — future giữ qua rebuild, nút refresh gọi _refresh() tường minh.
        future: _zonesRet.of('zones', () => repo.zones()),
        builder: (context, zSnap) {
          if (zSnap.connectionState == ConnectionState.waiting) {
            return const Padding(
              padding: EdgeInsets.all(AppGaps.s16),
              child: LoadingList(),
            );
          }
          if (zSnap.hasError || !zSnap.hasData || zSnap.data!.isEmpty) {
            return Padding(
              padding: const EdgeInsets.all(AppGaps.s16),
              child: ErrorBanner(
                message: 'Không tải được sơ đồ.',
                onRetry: _refresh,
              ),
            );
          }
          final zones = zSnap.data!;
          final current = zones.any((z) => z.id == _zoneId)
              ? _zoneId
              : zones.first.id;
          _zoneId = current;
          return FutureBuilder<List<SpotCell>>(
            // L4 — key theo khu: đổi khu mới fetch, rebuild thường tái dùng.
            future: _spotsRet.of('spots-$current', () {
              return repo.spots(current!).then((v) {
                _refreshedAt = DateTime.now();
                _error = null;
                return v;
              }).catchError((Object e) {
                _error = 'Không tải được ô đỗ.';
                return <SpotCell>[];
              });
            }),
            builder: (context, sSnap) {
              if (sSnap.connectionState == ConnectionState.waiting) {
                return const Padding(
                  padding: EdgeInsets.all(AppGaps.s16),
                  child: LoadingList(),
                );
              }
              final cells = sSnap.data ?? <SpotCell>[];
              final zone =
                  zones.firstWhere((z) => z.id == current);
              final free =
                  cells.where((c) => c.status == 'available').length;
              final full = cells.isNotEmpty && free == 0;
              return Column(
                children: [
                  // MO-026 MOB-1: dòng trạng thái sync + nút refresh tay.
                  const SyncStatusLine(compact: true),
                  SizedBox(
                    height: 40,
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.symmetric(
                          horizontal: AppGaps.s16),
                      itemCount: zones.length,
                      separatorBuilder: (_, __) =>
                          const SizedBox(width: AppGaps.s8),
                      itemBuilder: (context, i) {
                        final z = zones[i];
                        final selected = z.id == current;
                        return ChoiceChip(
                          label: Text('${z.code} · ${z.name}'),
                          selected: selected,
                          onSelected: (_) =>
                              setState(() => _zoneId = z.id),
                        );
                      },
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.all(AppGaps.s16),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            'Còn $free/${cells.length}'
                            '${_refreshedAt != null ? ' · ${elapsedLabel(DateTime.now().difference(_refreshedAt!))} trước' : ''}'
                            '${full ? ' · ĐÃ ĐẦY' : ''}',
                            style: AppText.body,
                          ),
                        ),
                        SizedBox(
                          width: 48,
                          height: 48,
                          child: IconButton(
                            tooltip: 'Làm mới',
                            // L4 — refresh tường minh qua RetainedFuture.
                            onPressed: _refresh,
                            icon: const Icon(Icons.refresh),
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.symmetric(
                          horizontal: AppGaps.s16),
                      child: ErrorBanner(
                        message: _error!,
                        onRetry: _refresh,
                      ),
                    ),
                  // MO-015 E3: banner Danger khi zone đầy + nút tìm khu còn chỗ.
                  if (full)
                    _FullZoneBanner(
                      // RV5-06: cộng ô đang giữ vào occupancy — banner
                      // "Đã đầy (0/20)" vô nghĩa khi chưa có xe nào đỗ.
                      occupied: cells
                              .where((c) => c.status == 'occupied')
                              .length +
                          cells
                              .where((c) => c.status == 'reserved')
                              .length,
                      total: cells.length,
                      zoneCode: zone.code,
                      onFindFree: () async {
                        // L4 — availability giữ qua RetainedFuture.
                        final av = await _availRet.of(
                            'avail', () => repo.availability());
                        ZoneAvailability? pick;
                        for (final a in av) {
                          if (a.zoneId != current &&
                              a.freeSpots > 0) {
                            pick = a;
                            break;
                          }
                        }
                        if (!context.mounted) return;
                        if (pick == null) {
                          ScaffoldMessenger.of(context)
                              .showSnackBar(
                            const SnackBar(
                                content: Text(
                                    'Các khu đều đã đầy — vui lòng quay lại sau.')),
                          );
                          return;
                        }
                        final target = pick.zoneId;
                        setState(() => _zoneId = target);
                      },
                    ),
                  Expanded(
                    child: cells.isEmpty
                        ? const Center(
                            child: Text(
                                'Chưa có ô đỗ trong khu này.'))
                        : GridView.builder(
                            padding: const EdgeInsets.symmetric(
                                horizontal: AppGaps.s16),
                            gridDelegate:
                                const SliverGridDelegateWithFixedCrossAxisCount(
                              crossAxisCount: 4,
                              mainAxisSpacing: 8,
                              crossAxisSpacing: 8,
                              childAspectRatio: 72 / 56,
                            ),
                            itemCount: cells.length,
                            itemBuilder: (context, i) =>
                                _cell(context, cells[i],
                                    highContrast, zone, session),
                          ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: AppGaps.s16, vertical: AppGaps.s8),
                    // MO-022 — legend đủ 6 mục chuẩn chữ FE-040: 4 trạng thái
                    // ô (Trống/Đang Đỗ/Đang Giữ/Bảo Trì) + 2 mức occupancy
                    // khu (Sắp Hết ≥85%/Đầy). Sắp Hết dùng warningText
                    // (nâu-amber đậm, phân biệt Đang Giữ warning) để
                    // không thêm màu ngoài tokens.
                    child: const Wrap(
                      alignment: WrapAlignment.center,
                      spacing: AppGaps.s16,
                      runSpacing: AppGaps.s4,
                      children: [
                        _Legend(
                            color: AppColors.success, label: 'Trống'),
                        _Legend(
                            color: AppColors.primary,
                            label: 'Đang Đỗ'),
                        _Legend(
                            color: AppColors.warning,
                            label: 'Đang Giữ'),
                        _Legend(
                            color: AppColors.warningText,
                            label: 'Sắp Hết (≥85%)'),
                        _Legend(
                            color: AppColors.danger, label: 'Đầy'),
                        _Legend(
                            color: AppColors.maintenance,
                            label: 'Bảo Trì'),
                      ],
                    ),
                  ),
                ],
              );
            },
          );
        },
      ),
      bottomNavigationBar: session == null
          ? SafeArea(
              child: Container(
                padding: const EdgeInsets.all(AppGaps.s16),
                child: PrimaryButton(
                  label: 'Đăng nhập để đặt chỗ',
                  onPressed: () => context.go('/login'),
                ),
              ),
            )
          : null,
    );
  }

  Widget _cell(BuildContext context, SpotCell c, bool highContrast,
      ParkingZone zone, AppUser? session) {
    final SpotUiState st;
    switch (c.status) {
      case 'occupied':
        st = SpotUiState.occupied;
        break;
      case 'reserved':
        // L1 — ô giữ chỗ render Warning (không rớt về free).
        st = SpotUiState.reserved;
        break;
      case 'maintenance':
        st = SpotUiState.maintenance;
        break;
      default:
        st = SpotUiState.free;
    }
    final plate = (c.occupyingPlate ?? '').isEmpty
        ? '••••'
        : _shortPlate(c.occupyingPlate!);
    final tappable = st == SpotUiState.free;
    return Semantics(
      label: SpotUi.semanticLabel(c.spotNumber, st),
      button: tappable,
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: tappable
            ? () => _detail(context, c, st, zone, session)
            : (st == SpotUiState.reserved
                ? () => _detail(context, c, st, zone, session)
                : null),
        child: Container(
          decoration: BoxDecoration(
            color: SpotUi.fill(st, highContrast: highContrast),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: SpotUi.border(st),
              // L3 — highContrast viền 2dp.
              width: highContrast ? 2 : 1,
            ),
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            // L2 — ô bảo trì phủ hatch xám (đồng nhất desktop).
            child: Stack(
              children: [
                if (st == SpotUiState.maintenance)
                  const Positioned.fill(
                    child: CustomPaint(painter: _HatchPainter()),
                  ),
                Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(c.spotNumber,
                          style: AppText.mono(10,
                              weight: FontWeight.w600)),
                      Text(
                        st == SpotUiState.maintenance
                            ? '🔧'
                            : st == SpotUiState.reserved
                                ? '⏳'
                                : plate,
                        style: AppText.mono(10),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  String _shortPlate(String plate) {
    final p = plate.replaceAll(RegExp(r'[\s.]'), '');
    if (p.length <= 5) return p;
    return '${p.substring(0, 3)}…${p.substring(p.length - 2)}';
  }

  void _detail(BuildContext context, SpotCell c, SpotUiState st,
      ParkingZone zone, AppUser? session) {    showAppSheet(
      context,
      Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PlateText(c.spotNumber, size: 24),
          const SizedBox(height: AppGaps.s8),
          // MO-027 P2a (DS-027 §2a): zone pull về giá local = 0 →
          // KHÔNG render "0₫/giờ" (hiểu lầm miễn phí) mà "Liên hệ quầy".
          Text(zonePriceLabel(code: zone.code, pricePerHour: zone.pricePerHour),
              style: AppText.body),
          const SizedBox(height: AppGaps.s16),
          if (st == SpotUiState.free && session != null)
            PrimaryButton(
              label: 'Giữ chỗ tại ${zone.code}',
              onPressed: () {
                Navigator.of(context).pop();
                context.go('/c/reservations?zone=${zone.id}');
              },
            )
          else if (st == SpotUiState.free)
            PrimaryButton(
              label: 'Đăng nhập để đặt chỗ',
              onPressed: () {
                Navigator.of(context).pop();
                context.go('/login');
              },
            )
          else if (st == SpotUiState.reserved)
            // L1 — ô giữ chỗ chỉ xem (không đặt chồng).
            const Text('Ô đang giữ chỗ — liên hệ quầy để nhận chỗ.',
                style: AppText.helper)
          else
            const Text('Ô đang có xe — chỉ xem.',
                style: AppText.helper),
        ],
      ),
    );
  }
}

class _Legend extends StatelessWidget {
  const _Legend({required this.color, required this.label});

  final Color color;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 12,
          height: 12,
          decoration: BoxDecoration(
            color: color,
            borderRadius: BorderRadius.circular(4),
          ),
        ),
        const SizedBox(width: AppGaps.s4),
        Text(label, style: AppText.helper),
      ],
    );
  }
}

/// L2 — họa tiết hatch chéo cho ô bảo trì (đồng nhất desktop):
/// vạch xám trên nền trong suốt, phủ lên fill xám nhạt của ô.
class _HatchPainter extends CustomPainter {
  const _HatchPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = const Color(0x559AA0AA)
      ..strokeWidth = 1.5;
    const gap = 7.0;
    final diag = size.width + size.height;
    for (double d = -size.height; d < diag; d += gap) {
      canvas.drawLine(
          Offset(d, 0), Offset(d + size.height, size.height), paint);
    }
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// MO-015 E3: strip Danger khi zone đầy (in-app, không push) + nút
/// preselect khu còn chỗ. role=status (không alert gây giật SR).
class _FullZoneBanner extends StatelessWidget {
  const _FullZoneBanner({
    required this.occupied,
    required this.total,
    required this.zoneCode,
    required this.onFindFree,
  });

  final int occupied;
  final int total;
  final String zoneCode;
  final Future<void> Function() onFindFree;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      label: 'Khu $zoneCode đã đầy',
      child: Container(
        width: double.infinity,
        margin: const EdgeInsets.symmetric(horizontal: AppGaps.s16),
        padding: const EdgeInsets.all(AppGaps.s12),
        decoration: BoxDecoration(
          color: AppColors.dangerTint,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppColors.danger),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              e3BannerText(occupied: occupied, total: total),
              style: AppText.helper.copyWith(
                color: AppColors.danger,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: AppGaps.s8),
            SizedBox(
              height: 44,
              child: OutlinedButton(
                onPressed: onFindFree,
                child: const Text(e3FindButton),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

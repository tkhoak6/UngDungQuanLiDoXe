import 'package:flutter/material.dart';

/// Design tokens — 1-1 với DESIGN.md §2–§9 + mapping §10.
/// Không thêm màu ngoài tokens.
class AppColors {
  AppColors._();

  static const primary = Color(0xFF1677FF);
  static const secondary = Color(0xFF8B5CF6);
  static const success = Color(0xFF16A34A);
  static const warning = Color(0xFFD97706);
  static const danger = Color(0xFFDC2626);
  static const surface = Color(0xFFFFFFFF);
  static const text = Color(0xFF111827);

  // Tint nền badge/card (không white-on-tint).
  static const primaryTint = Color(0x1A1677FF);
  static const successTint = Color(0x1416A34A);
  static const warningTint = Color(0x1AD97706);
  static const dangerTint = Color(0x14DC2626);

  // Text trên tint — đạt tương phản ≥4.5:1 (§10.1).
  static const successText = Color(0xFF15803D);
  static const warningText = Color(0xFF92400E);
  // O1 — dangerText #B91C1C (mirror desktop index.css danger-strong),
  // dùng cho chữ trên dangerTint (text #DC2626 trên tint chỉ ~4.0:1).
  static const dangerText = Color(0xFFB91C1C);

  // L2 — xám bảo trì (đỏ = đầy/lỗi, không dùng cho maintenance).
  static const maintenance = Color(0xFF9AA0AA);
}

/// Spacing scale 4/8/12/16/24/32 — không phát minh số khác.
class AppGaps {
  AppGaps._();

  static const double s4 = 4;
  static const double s8 = 8;
  static const double s12 = 12;
  static const double s16 = 16;
  static const double s24 = 24;
  static const double s32 = 32;
}

/// Type scale mobile: AppBar 18/semibold, card title 16, body 14, helper 12.
class AppText {
  AppText._();

  static const appBar = TextStyle(fontSize: 18, fontWeight: FontWeight.w600);
  static const cardTitle =
      TextStyle(fontSize: 16, fontWeight: FontWeight.w600);
  static const body = TextStyle(fontSize: 14);
  static const helper = TextStyle(fontSize: 12);
  static const tabLabel =
      TextStyle(fontSize: 12, fontWeight: FontWeight.w500);

  static TextStyle mono(double size, {FontWeight weight = FontWeight.w400}) {
    return TextStyle(
      fontFamily: 'JetBrains Mono',
      fontFamilyFallback: const ['monospace'],
      fontFeatures: const [FontFeature.tabularFigures()],
      fontSize: size,
      fontWeight: weight,
    );
  }
}

/// Mapping trạng thái chỗ → màu (DESIGN.md §10.1).
/// L1 — thêm `reserved` (ô giữ chỗ): fill warningTint + viền warning.
enum SpotUiState { free, occupied, reserved, maintenance }

class SpotUi {
  SpotUi._();

  static Color fill(SpotUiState s, {required bool highContrast}) {
    switch (s) {
      case SpotUiState.free:
        // L3 — highContrast trả fill đậm (không còn nhánh chết).
        return highContrast ? AppColors.success : AppColors.successTint;
      case SpotUiState.occupied:
        return AppColors.primary;
      case SpotUiState.reserved:
        return highContrast ? AppColors.warning : AppColors.warningTint;
      case SpotUiState.maintenance:
        return highContrast
            ? const Color(0x339AA0AA)
            : const Color(0x119AA0AA);
    }
  }

  static Color border(SpotUiState s) {
    switch (s) {
      case SpotUiState.free:
        return AppColors.success;
      case SpotUiState.occupied:
        return AppColors.primary;
      case SpotUiState.reserved:
        return AppColors.warning;
      case SpotUiState.maintenance:
        // L2 — xám thay đỏ (đỏ = đầy/lỗi), nền hatch vẽ ở map_screen.
        return AppColors.maintenance;
    }
  }

  static String semanticLabel(String spotNumber, SpotUiState s) {
    switch (s) {
      case SpotUiState.free:
        return '$spotNumber: trống';
      case SpotUiState.occupied:
        return '$spotNumber: đang đỗ';
      case SpotUiState.reserved:
        return '$spotNumber: đang giữ chỗ';
      case SpotUiState.maintenance:
        return '$spotNumber: bảo trì';
    }
  }
}

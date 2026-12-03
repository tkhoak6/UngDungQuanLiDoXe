import type { CSSProperties, JSX } from 'react';

/**
 * FE-040 (nối DS-015): legend 6 mục DÙNG CHUNG cho Dashboard + Sơ đồ (Guest).
 * CHUẨN CHỮ — giữ nguyên mọi chỗ:
 * "Trống" · "Đang Đỗ" · "Đang Giữ" · "Sắp Hết (≥85%)" · "Đầy" · "Bảo Trì".
 * Swatch bám token DESIGN.md §10.1 (không thêm màu mới).
 */
const SWATCH: Record<string, CSSProperties> = {
  free: { background: 'var(--color-success-tint)', border: '1px solid var(--color-success)' },
  occupied: { background: 'var(--color-primary)' },
  reserved: { background: 'var(--color-warning-tint)', border: '1px solid var(--color-warning)' },
  warning: { background: 'var(--color-warning-tint)', border: '1px solid var(--color-warning)' },
  full: { background: 'var(--color-danger-tint)', border: '1px solid var(--color-danger)' },
  maintenance: {
    background:
      'repeating-linear-gradient(45deg, var(--color-surface), var(--color-surface) 2px, var(--color-bg) 2px, var(--color-bg) 4px)',
    border: '1px solid var(--color-border-strong)',
  },
};

const ITEMS: Array<{ label: string; key: string }> = [
  { label: 'Trống', key: 'free' },
  { label: 'Đang Đỗ', key: 'occupied' },
  { label: 'Đang Giữ', key: 'reserved' },
  { label: 'Sắp Hết (≥85%)', key: 'warning' },
  { label: 'Đầy', key: 'full' },
  { label: 'Bảo Trì', key: 'maintenance' },
];

interface StatusLegendProps {
  /** Dashboard: "Chú thích trạng thái" · Guest: "Chú thích" (giữ aria-label cũ). */
  ariaLabel?: string;
}

export function StatusLegend({ ariaLabel = 'Chú thích trạng thái' }: StatusLegendProps): JSX.Element {
  return (
    <div className="legend" aria-label={ariaLabel}>
      {ITEMS.map((it) => (
        <span key={it.key}>
          <span className="swatch" style={SWATCH[it.key]} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

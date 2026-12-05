// FE-049 (nối BE-045 money-gate + DS-027 §3): banner đỏ khi engine tạm giữ
// đẩy nhóm payments. Đặt ở màn Thu phí (SessionsPage) + Đối soát ca
// (AttendancePage) — 2 điểm thu tiền duy nhất của quầy.
// Copy nguyên văn contract: "Đồng bộ thanh toán đang tạm giữ: {reason} —
// vẫn thu tiền bình thường, báo kỹ thuật đối soát." + nút "Đồng bộ ngay".
//
// States: loading (dòng chờ, role=status) · error (warning + Thử lại) ·
// offline (warning, không đỏ — mất mạng vẫn thu bình thường) ·
// blocked (danger, role=alert) · unblocked (ẩn hẳn — không banner xanh ồn).

import type { JSX } from 'react';
import { Alert, Button } from './ui';
import { useSyncStatus } from '../lib/useSyncStatus';

export function PaymentBlockedBanner(): JSX.Element | null {
  const { status, error, blocked, reason, online, syncing, syncMessage, reload, syncNow } =
    useSyncStatus();

  // Chưa tải xong — dòng chờ gọn, không đỏ (tránh báo oan lúc boot).
  if (status === 'loading') {
    return (
      <p role="status" className="field-hint" style={{ margin: '0 0 12px' }}>
        Đang kiểm tra trạng thái đồng bộ…
      </p>
    );
  }

  // Không đọc được IPC — warning + thử tay, không đỏ (không chắc gate mở).
  if (status === 'error') {
    return (
      <div style={{ marginBottom: 12 }}>
        <Alert tone="warning">
          Không đọc được trạng thái đồng bộ ({error || 'lỗi không rõ'}) — vẫn thu tiền bình thường, báo kỹ thuật kiểm tra.
          {' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>
            Thử lại
          </button>
        </Alert>
      </div>
    );
  }

  // Mất mạng nhưng gate chưa khóa — warning (không đỏ oan như MO-010 đã sửa).
  if (online === false && !blocked) {
    return (
      <div style={{ marginBottom: 12 }}>
        <Alert tone="warning">
          Mất kết nối máy chủ — vẫn thu tiền bình thường, số liệu sẽ đẩy khi có mạng.
        </Alert>
      </div>
    );
  }

  // Gate mở — ẩn hẳn (không banner xanh ồn).
  if (!blocked) return null;

  return (
    <div style={{ marginBottom: 12 }}>
      <Alert tone="danger">
        <span>
          Đồng bộ thanh toán đang tạm giữ{reason ? `: ${reason}` : ''} — vẫn thu tiền bình thường, báo kỹ thuật đối soát.
        </span>
        {' '}
        <button
          type="button"
          className="btn btn-danger btn-sm"
          onClick={() => void syncNow()}
          disabled={syncing}
          aria-busy={syncing}
          aria-label="Đồng bộ ngay"
        >
          {syncing ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}
        </button>
      </Alert>
      {syncMessage !== null && (
        <p
          role="status"
          className={syncMessage.ok ? 'field-hint' : 'field-error'}
          style={{ margin: '8px 0 0' }}
        >
          {syncMessage.text}
        </p>
      )}
      {/* Nút Thử lại trạng thái sau khi bấm Đồng bộ ngay (không auto-poll nhanh). */}
      {syncMessage !== null && !syncing && (
        <div style={{ marginTop: 4 }}>
          <Button variant="ghost" onClick={() => void reload()}>
            Kiểm tra lại trạng thái
          </Button>
        </div>
      )}
    </div>
  );
}

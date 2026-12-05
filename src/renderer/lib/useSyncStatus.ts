// FE-049 (nối BE-043/BE-045 money-gate): hook đọc `sync:status` cho banner đỏ
// màn Thu phí/Đối soát. Poll nhẹ 30s cùng nhịp các poll có sẵn của app
// (fee tick 30s, giữ chỗ 60s) + bỏ qua khi tab ẩn — KHÔNG spam IPC.
// `sync:now` (nút "Đồng bộ ngay") gọi theo nhu cầu + refresh ngay sau đó.

import { useCallback, useEffect, useRef, useState } from 'react';
import { callApi } from './api';
import { mockApi } from './mockApi';
import type { SyncStatusOutput } from '../types';

export type SyncLoadStatus = 'loading' | 'error' | 'ready';

/** Nhịp poll mặc định 30s (khớp fee tick SessionsPage, giữ chỗ 60s). */
export const SYNC_STATUS_POLL_MS = 30000;

export function useSyncStatus(pollMs: number = SYNC_STATUS_POLL_MS): {
  status: SyncLoadStatus;
  data: SyncStatusOutput | null;
  error: string;
  blocked: boolean;
  reason: string | null;
  online: boolean | null;
  syncing: boolean;
  syncMessage: { ok: boolean; text: string } | null;
  reload: () => Promise<void>;
  syncNow: () => Promise<void>;
} {
  const [status, setStatus] = useState<SyncLoadStatus>('loading');
  const [data, setData] = useState<SyncStatusOutput | null>(null);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const cancelled = useRef(false);

  const load = useCallback(async () => {
    const res = await callApi((a) => a.syncStatus(), () => mockApi.syncStatus());
    if (cancelled.current) return;
    if (!res.ok || !res.data) {
      setError(res.error ?? 'Không đọc được trạng thái đồng bộ');
      setStatus('error');
      return;
    }
    setData(res.data);
    setStatus('ready');
  }, []);

  useEffect(() => {
    cancelled.current = false;
    void load();
    const t = window.setInterval(() => {
      // Tab ẩn → bỏ qua vòng poll (đỡ IPC nền vô ích, khớp fee tick).
      if (!document.hidden) void load();
    }, pollMs);
    return () => {
      cancelled.current = true;
      window.clearInterval(t);
    };
  }, [load, pollMs]);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    setSyncMessage(null);
    const res = await callApi((a) => a.syncNow(), () => mockApi.syncNow());
    if (cancelled.current) return;
    setSyncing(false);
    if (res.ok && res.data) {
      setSyncMessage({ ok: true, text: res.data.message ?? 'Đã đồng bộ.' });
    } else {
      setSyncMessage({ ok: false, text: res.error ?? 'Đồng bộ thất bại — vui lòng thử lại' });
    }
    // Refresh cờ blocked cùng nhịp — gate mở/lại khóa đều hiện ngay.
    void load();
  }, [load]);

  return {
    status,
    data,
    error,
    blocked: data?.payment_blocked === true,
    reason: data?.payment_block_reason ?? null,
    online: data?.online ?? null,
    syncing,
    syncMessage,
    reload: load,
    syncNow,
  };
}

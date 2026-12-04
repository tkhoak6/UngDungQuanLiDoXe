// FE-038 NEW-QA-D1 — dialog "QR vé" dùng chung cho Vé của tôi + Lịch sử.
// Gọi `customer:ticket-qr` mine-only (BE-029/BE-030) + mock y hệt, gửi đúng
// field backend: `{pass_code}` khi mở từ Vé của tôi, `{ticket_code}` khi mở
// từ Lịch sử. Không thêm lib QR — render qr_text mono + nút Copy để quầy quét.

import { useCallback, useEffect, useState, type JSX } from 'react';
import { Alert, Button, Dialog, SkeletonRows } from './ui';
import { callApi } from '../lib/api';
import { mockApi } from '../lib/mockApi';

interface TicketQrDialogProps {
  ticketCode?: string;
  passCode?: string;
  onClose: () => void;
}

type Status = 'loading' | 'error' | 'ready';

export function TicketQrDialog({ ticketCode, passCode, onClose }: TicketQrDialogProps): JSX.Element {
  const displayCode = passCode ?? ticketCode ?? '';
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [qrText, setQrText] = useState('');
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setStatus('loading');
    setCopied(false);
    const input = passCode ? { pass_code: passCode } : { ticket_code: ticketCode ?? '' };
    const res = await callApi(
      (a) => a.ticketQr(input),
      () => mockApi.ticketQr(input),
    );
    if (!res.ok) {
      setError(res.error ?? 'Không lấy được QR vé');
      setStatus('error');
      return;
    }
    setQrText(res.data?.qr_text ?? '');
    setStatus('ready');
  }, [passCode, ticketCode]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copyQr(): Promise<void> {
    try {
      await navigator.clipboard.writeText(qrText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = qrText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
  }

  return (
    <Dialog title={`QR vé ${displayCode}`} onClose={onClose} label={`Mã QR của vé ${displayCode}`}>
      {status === 'loading' && (
        <div aria-busy="true" aria-label="Đang lấy mã QR vé">
          <SkeletonRows rows={3} height={40} />
        </div>
      )}
      {status === 'error' && (
        <Alert tone="danger">{error}</Alert>
      )}
      {status === 'ready' && (
        <>
          <p style={{ fontSize: 14, color: 'var(--color-text-60)', margin: '0 0 12px' }}>
            Đưa mã này cho quầy quét lúc ra/vào — mỗi vé chỉ dùng cho xe đã đăng ký.
          </p>
          <div
            className="mono"
            role="status"
            aria-label={`Mã QR của vé ${displayCode}`}
            style={{
              fontSize: 13,
              wordBreak: 'break-all',
              overflowWrap: 'anywhere',
              maxWidth: '100%',
              boxSizing: 'border-box',
              overflowX: 'hidden',
              background: 'var(--color-bg)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              padding: '12px',
              marginBottom: 12,
            }}
          >
            {qrText}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button variant="neutral" onClick={onClose}>Đóng</Button>
            <Button onClick={() => void copyQr()}>{copied ? 'Đã sao chép' : 'Sao chép mã'}</Button>
          </div>
        </>
      )}
      {status === 'error' && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
          <Button variant="neutral" onClick={() => void load()}>Thử lại</Button>
          <Button variant="neutral" onClick={onClose}>Đóng</Button>
        </div>
      )}
    </Dialog>
  );
}

// FE-042 P1 — vẽ ảnh QR VietQR quét được (nối FE-041 + BE-038 option B).
// `sessions:preview-fee` trả `qr_payload` build sẵn → render ảnh QR bằng lib
// `qrcode` (pure-JS, offline, không CDN) qua `toDataURL` → `<img>` 220×220.
// Fallback: payload null / lib lỗi → giữ text mono + nút copy (PASS V1 FE-041).

import { useEffect, useState, type JSX } from 'react';
import QRCode from 'qrcode';
import { Alert, Button, Dialog } from './ui';
import { formatVND } from '../lib/format';

interface VietQrDialogProps {
  total: number;
  ticketCode: string;
  /** Payload EMVCo từ `preview-fee` (null = BE không build được). */
  qrPayload: string | null;
  bankName: string | null;
  bankAccount: string | null;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onDone: () => void;
}

export function VietQrDialog(props: VietQrDialogProps): JSX.Element {
  const { total, ticketCode, qrPayload, bankName, bankAccount, busy, error, onBack, onDone } = props;
  const [copied, setCopied] = useState(false);
  const [qrImg, setQrImg] = useState<string | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  // Render payload EMVCo thành ảnh QR local (offline, không mạng).
  // qrPayload null = BE không build được → bỏ qua, hiện text fallback.
  useEffect(() => {
    let cancelled = false;
    setQrImg(null);
    setCopied(false);
    if (!qrPayload) return;
    setQrBusy(true);
    QRCode.toDataURL(qrPayload, { width: 220, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!cancelled) setQrImg(url);
      })
      .catch(() => {
        if (!cancelled) setQrImg(null);
      })
      .finally(() => {
        if (!cancelled) setQrBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [qrPayload]);

  async function copyPayload(): Promise<void> {
    if (!qrPayload) return;
    try {
      await navigator.clipboard.writeText(qrPayload);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = qrPayload;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
  }

  return (
    <Dialog title={`QR chuyển khoản — ${formatVND(total)}`} onClose={onBack} label={`QR chuyển khoản ${ticketCode}`}>
      <p style={{ fontSize: 14, color: 'var(--color-text-60)', margin: '0 0 12px' }}>
        Khách quét mã bằng app ngân hàng — số tiền và nội dung đã điền sẵn.
      </p>
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          marginBottom: 12,
          minHeight: 220,
        }}
      >
        {qrBusy && (
          <div role="status" aria-busy="true" aria-label="Đang tạo mã QR" style={{ alignSelf: 'center', fontSize: 14, color: 'var(--color-text-60)' }}>
            Đang tạo mã QR…
          </div>
        )}
        {!qrBusy && qrImg !== null && (
          <img
            src={qrImg}
            alt={`Mã QR chuyển ${formatVND(total)} nội dung ${ticketCode}`}
            width={220}
            height={220}
            style={{ width: 220, height: 220, borderRadius: 8, background: '#fff', padding: 8 }}
          />
        )}
        {!qrBusy && qrImg === null && (
          <div
            className="mono qr-box"
            role="status"
            aria-live="polite"
            aria-label={`Mã QR chuyển ${formatVND(total)} nội dung ${ticketCode}`}
            style={{
              fontSize: 13,
              wordBreak: 'break-all',
              overflowWrap: 'anywhere',
              maxWidth: '100%',
              minWidth: 0,
              boxSizing: 'border-box',
              overflowX: 'hidden',
              background: 'var(--color-bg)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              padding: '12px',
              maxHeight: 160,
              overflowY: 'auto',
              width: '100%',
            }}
          >
            {qrPayload ?? '—'}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <Button variant="neutral" onClick={() => void copyPayload()} disabled={!qrPayload}>
          {copied ? 'Đã sao chép' : 'Sao chép nội dung'}
        </Button>
      </div>
      <div style={{ fontSize: 14, display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }}>
        <div className="row" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Người nhận</span>
          <span className="mono">{bankName ?? '—'} — {bankAccount ?? '—'}</span>
        </div>
        <div className="row" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Số tiền</span>
          <span className="mono" style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-success-strong)' }}>{formatVND(total)}</span>
        </div>
        <div className="row" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Nội dung</span>
          <span className="mono">{ticketCode}</span>
        </div>
      </div>
      <div style={{ marginBottom: 12 }}>
        <Alert tone="warning">Chưa tự kiểm tra tiền về — chỉ bấm “Đã nhận tiền” khi đã thấy tiền về tài khoản.</Alert>
      </div>
      {error !== null && error !== '' && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      <div className="dialog-foot">
        <button type="button" className="btn btn-neutral" onClick={onBack} disabled={busy}>Chưa nhận — quay lại</button>
        <Button onClick={onDone} disabled={busy} aria-busy={busy}>
          {busy ? 'Đang hoàn tất…' : 'Đã nhận tiền — hoàn tất'}
        </Button>
      </div>
    </Dialog>
  );
}

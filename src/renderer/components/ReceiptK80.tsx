// FE-041 P2 — hóa đơn K80 dùng chung (spec payment-upgrade.md §P2.2).
// 1 nguồn sự thật: render sau `checkOut` + nút "In lại" ở Lịch sử (P2.4).
// Khổ in hẹp 72mm xử lý ở `@media print` trong index.css (P2.5); trên màn hình
// giữ style `.receipt` hiện tại. QR xác thực = ticket_code (text mono,
// fallback khi render ảnh fail — P2.6). Không in STK lên giấy (P2.1).

import type { JSX } from 'react';
import { formatDateTime, formatVND } from '../lib/format';
import type { PaymentMethod } from '../types';

export const METHOD_LABEL_K80: Record<PaymentMethod, string> = {
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản',
  card: 'Thẻ',
  e_wallet: 'Ví điện tử',
};

export interface ReceiptK80Data {
  lotName: string;
  address: string | null;
  phone: string | null;
  logoUrl: string | null;
  ticketCode: string;
  plate: string;
  checkInAt: string;
  checkOutAt: string | null;
  durationLabel: string;
  /** Dòng chi tiết phí (giờ×đơn giá / áp giá ngày / vé tháng 0đ). */
  feeLines: Array<{ label: string; amount: number }>;
  discountAmount: number;
  discountReason: string | null;
  total: number;
  paymentMethod: PaymentMethod;
  /** Chỉ cash mới có số; hóa đơn cũ = null → in "—". */
  tendered: number | null;
  change: number | null;
  cashier: string;
  paidAt: string | null;
  usesMonthlyPass: boolean;
}

export function ReceiptK80({ data }: { data: ReceiptK80Data }): JSX.Element {
  const d = data;
  return (
    <div className="receipt print-area" role="region" aria-label={`Hóa đơn giữ xe ${d.ticketCode}`}>
      {d.logoUrl && (
        <img src={d.logoUrl} alt="" aria-hidden="true" style={{ width: 96, height: 96, objectFit: 'contain', display: 'block', margin: '0 auto 8px' }} />
      )}
      <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 700, textAlign: 'center' }}>BÃI GIỮ XE {d.lotName}</h3>
      {(d.address || d.phone) && (
        <p style={{ margin: '0 0 8px', fontSize: 11, textAlign: 'center' }}>
          {[d.address, d.phone].filter(Boolean).join(' — ')}
        </p>
      )}
      <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, textAlign: 'center' }}>PHIẾU THU GIỮ XE</p>
      <div className="row"><span>Mã vé:</span><span className="mono">{d.ticketCode}</span></div>
      <div className="row"><span>Biển số:</span><span className="mono"><strong>{d.plate}</strong></span></div>
      <div className="row"><span>Vào:</span><span className="mono">{formatDateTime(d.checkInAt)}</span></div>
      <div className="row"><span>Ra:</span><span className="mono">{d.checkOutAt ? formatDateTime(d.checkOutAt) : '—'}</span></div>
      <div className="row"><span>Thời gian đỗ:</span><span>{d.durationLabel}</span></div>
      {d.feeLines.map((l, i) => (
        <div className="row" key={i}><span>{l.label}</span><span className="mono">{formatVND(l.amount)}</span></div>
      ))}
      {d.usesMonthlyPass && (
        <div className="row"><span>Vé tháng (miễn phí)</span><span className="mono">{formatVND(0)}</span></div>
      )}
      {d.discountAmount > 0 && (
        <>
          <div className="row"><span>Giảm giá:</span><span className="mono">−{formatVND(d.discountAmount)}</span></div>
          {d.discountReason && (
            <div className="row"><span>Lý do:</span><span style={{ fontSize: 11, fontStyle: 'italic' }}>{d.discountReason}</span></div>
          )}
        </>
      )}
      <div className="row" style={{ borderTop: '1px dashed var(--color-border-strong)', marginTop: 8, paddingTop: 12 }}>
        <span><strong>TỔNG THU:</strong></span>
        <span className="total">{formatVND(d.total)}</span>
      </div>
      <div className="row"><span>Phương thức:</span><span>{METHOD_LABEL_K80[d.paymentMethod]}</span></div>
      {d.paymentMethod === 'cash' && (
        <>
          <div className="row"><span>Tiền khách đưa:</span><span className="mono">{d.tendered !== null ? formatVND(d.tendered) : '—'}</span></div>
          <div className="row"><span>Tiền thối:</span><span className="mono">{d.change !== null ? formatVND(d.change) : '—'}</span></div>
        </>
      )}
      <div
        className="mono"
        role="img"
        aria-label={`Mã xác thực ${d.ticketCode}`}
        style={{ textAlign: 'center', fontSize: 11, margin: '8px 0', wordBreak: 'break-all' }}
      >
        Mã xác thực: {d.ticketCode}
      </div>
      <div className="row"><span>Thu ngân:</span><span>{d.cashier}</span></div>
      {d.paidAt && <div className="row"><span /><span className="mono">{formatDateTime(d.paidAt)}</span></div>}
      <p style={{ margin: '8px 0 0', fontSize: 12, textAlign: 'center' }}>Cảm ơn quý khách!</p>
      <p style={{ margin: '4px 0 0', fontSize: 11, textAlign: 'center', color: 'var(--color-text-60)' }}>Giữ phiếu để đối chiếu khi cần.</p>
    </div>
  );
}

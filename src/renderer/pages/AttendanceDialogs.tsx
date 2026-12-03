import type { JSX } from 'react';
import { Alert, Button, Dialog } from '../components/ui';
import { fmtSigned } from '../lib/attendance';
import { formatDateShort, formatVND } from '../lib/format';

interface CheckInProps {
  inCash: string;
  onInCash: (v: string) => void;
  lastClosing: number | null;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSubmit: () => void;
}

// FE-019 S3 dialog "Vào ca": nhập tiền đầu ca (trống = két rỗng 0₫),
// prefill note két bàn giao từ ca trước gần nhất đã chốt.
export function CheckInDialog(props: CheckInProps): JSX.Element {
  const { inCash, onInCash, lastClosing, saving, error, onClose, onSubmit } = props;
  const trim = inCash.trim();
  const bad = trim !== '' && (!/^\d+$/.test(trim) || Number(trim) > 9007199254740991);
  return (
    <Dialog title="Vào ca" onClose={onClose}>
      <div className="field">
        <label htmlFor="att-opening">Tiền đầu ca (₫)</label>
        <input
          id="att-opening"
          className="input mono"
          inputMode="numeric"
          placeholder="Trống = két rỗng (0₫)"
          value={inCash}
          aria-invalid={bad}
          onChange={(e) => onInCash(e.target.value)}
        />
        {bad
          ? <span className="field-error">Tiền đầu ca phải là số nguyên ≥ 0.</span>
          : <span className="field-hint">{lastClosing === null ? 'Két rỗng = 0₫.' : `Két bàn giao: ${formatVND(lastClosing)}.`}</span>}
      </div>
      {error !== '' && (
        <div style={{ marginTop: 8 }}>
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
        <Button variant="neutral" onClick={onClose}>Hủy</Button>
        <Button variant="primary" disabled={bad || saving} onClick={onSubmit}>
          {saving ? 'Đang ghi nhận…' : 'Xác nhận vào ca'}
        </Button>
      </div>
    </Dialog>
  );
}

interface ShiftRevenueView {
  cash: number;
  transfer: number;
  card: number;
  e_wallet: number;
  total: number;
  from: string;
  to: string;
}

interface CheckOutProps {
  outCash: string;
  onOutCash: (v: string) => void;
  outNote: string;
  onOutNote: (v: string) => void;
  openingCash: number; // tiền đầu ca của row sắp chốt (ca hiện tại hoặc ca treo)
  isBackfill: boolean; // true = đang "chốt bù" ca treo hôm qua
  pendingWorkDate: string;
  // FE-041 P3.2 (nối BE-038 `attendance:shift-revenue`): breakdown thu theo kỳ
  // thực tế — nguồn bảng đối soát. null + loading = đang tải; null + !loading = lỗi.
  revenue: ShiftRevenueView | null;
  revenueLoading: boolean;
  revenueError: string | null;
  varianceNote: string;
  onVarianceNote: (v: string) => void;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSubmit: () => void;
}

// FE-041 P3 dialog "Ra ca — đối soát" (640px): bảng thu theo phương thức +
// tiền cuối két bắt buộc + live lệch + ghi chú chênh lệch bắt buộc khi lệch
// + cảnh báo 2 cấp. Sau chốt: row KHÓA (ALREADY_CLOSED), không sửa được.
export function CheckOutDialog(props: CheckOutProps): JSX.Element {
  const {
    outCash, onOutCash, outNote, onOutNote, openingCash,
    isBackfill, pendingWorkDate, revenue, revenueLoading, revenueError,
    varianceNote, onVarianceNote, saving, error, onClose, onSubmit,
  } = props;
  const trim = outCash.trim();
  const cashBad = trim !== '' && !/^\d+$/.test(trim);
  const closingMissing = trim === '';
  const closingN = !cashBad && !closingMissing ? Number(trim) : null;
  const noteLong = outNote.trim().length > 500;
  const revTotal = revenue?.total ?? null;
  const variance = closingN !== null && revTotal !== null ? closingN - openingCash - revTotal : null;
  const vNoteLen = varianceNote.trim().length;
  const varianceNoteBad = variance !== null && variance !== 0 && vNoteLen < 10;
  const largeVariance = variance !== null && variance !== 0 && revTotal !== null
    && (Math.abs(variance) > 500000 || (revTotal > 0 && Math.abs(variance) / revTotal > 0.2));
  const invalid = cashBad || closingMissing || noteLong || varianceNoteBad || saving;
  return (
    <Dialog title={isBackfill ? 'Ra ca — đối soát (chốt bù)' : 'Ra ca — đối soát'} onClose={onClose} wide label="Đối soát cuối ca">
      {isBackfill && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="warning">Ca treo ngày {formatDateShort(pendingWorkDate)} — số thu tính đến lúc chốt.</Alert>
        </div>
      )}
      <table className="grid" aria-label="Bảng đối soát thu trong ca">
        <tbody>
          <tr><th scope="row" style={{ textAlign: 'left' }}>Tiền đầu ca</th><td className="mono" style={{ textAlign: 'right' }}>{formatVND(openingCash)}</td></tr>
          <tr><th scope="row" style={{ textAlign: 'left' }}>Thu tiền mặt</th><td className="mono" style={{ textAlign: 'right' }}>{revenueLoading ? '…' : revenue ? formatVND(revenue.cash) : '—'}</td></tr>
          <tr><th scope="row" style={{ textAlign: 'left' }}>Thu chuyển khoản <span className="field-hint">(đã gồm VietQR)</span></th><td className="mono" style={{ textAlign: 'right' }}>{revenueLoading ? '…' : revenue ? formatVND(revenue.transfer) : '—'}</td></tr>
          <tr><th scope="row" style={{ textAlign: 'left' }}>Thu thẻ / ví</th><td className="mono" style={{ textAlign: 'right' }} title={revenue ? `Thẻ: ${formatVND(revenue.card)} · Ví: ${formatVND(revenue.e_wallet)}` : undefined}>{revenueLoading ? '…' : revenue ? formatVND(revenue.card + revenue.e_wallet) : '—'}</td></tr>
          <tr><th scope="row" style={{ textAlign: 'left' }}><strong>Tổng thu trong ca</strong></th><td className="mono" style={{ textAlign: 'right' }}><strong>{revenueLoading ? '…' : revenue ? formatVND(revenue.total) : '—'}</strong></td></tr>
        </tbody>
      </table>
      {revenueError && (
        <div style={{ marginTop: 8 }}>
          <Alert tone="warning">{revenueError} — vẫn chốt được, admin đối soát sau.</Alert>
        </div>
      )}
      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="att-closing">Tiền cuối két — đếm thực tế (VND) *</label>
        <input
          id="att-closing"
          className="input mono"
          inputMode="numeric"
          placeholder="Nhập số tiền đếm được"
          value={outCash}
          aria-invalid={cashBad || closingMissing}
          onChange={(e) => onOutCash(e.target.value)}
        />
        {cashBad
          ? <span className="field-error">Tiền cuối ca phải là số nguyên ≥ 0.</span>
          : closingMissing
            ? <span className="field-hint">Nhập tiền cuối két để đối soát.</span>
            : null}
      </div>
      <div aria-live="polite" style={{ marginBottom: 12 }}>
        {variance === null ? (
          <span className="field-hint">{revenueLoading ? 'Đang tải số thu trong ca…' : 'Nhập tiền cuối két để đối soát.'}</span>
        ) : variance === 0 ? (
          <Alert tone="success">Đối soát khớp — {formatVND(revTotal ?? 0)}.</Alert>
        ) : (
          <Alert tone="warning">Lệch {fmtSigned(variance)}₫ (cuối két − đầu ca − thu trong ca).</Alert>
        )}
        {largeVariance && (
          <div style={{ marginTop: 8 }}>
            <Alert tone="danger">Lệch lớn — kiểm tra lại tiền đếm trước khi chốt.</Alert>
          </div>
        )}
      </div>
      {variance !== null && variance !== 0 && (
        <div className="field">
          <label htmlFor="att-variance">Ghi chú chênh lệch * (tối thiểu 10 ký tự)</label>
          <textarea
            id="att-variance"
            className="textarea mono"
            rows={2}
            placeholder="VD: thối thừa khách 20k"
            value={varianceNote}
            aria-describedby="att-variance-count"
            onChange={(e) => onVarianceNote(e.target.value)}
          />
          <span id="att-variance-count" className={varianceNoteBad ? 'field-error' : 'field-hint'}>
            {vNoteLen}/10{varianceNoteBad ? ' — Ghi rõ lý do lệch (tối thiểu 10 ký tự) — VD: thối thừa khách 20k.' : ''}
          </span>
        </div>
      )}
      <div className="field">
        <label htmlFor="att-note">Ghi chú bàn giao</label>
        <textarea
          id="att-note"
          className="textarea"
          rows={3}
          placeholder="Bàn giao cho ca sau… (trống = không có)"
          value={outNote}
          aria-describedby="att-note-count"
          onChange={(e) => onOutNote(e.target.value)}
        />
        <span id="att-note-count" className={noteLong ? 'field-error' : 'field-hint'} aria-live="off">
          {outNote.trim().length}/500{noteLong ? ' — Ghi chú tối đa 500 ký tự.' : ''}
        </span>
      </div>
      {error !== '' && (
        <div style={{ marginTop: 8 }}>
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
        <Button variant="neutral" onClick={onClose}>Hủy</Button>
        <Button variant="primary" disabled={invalid} onClick={onSubmit} aria-busy={saving}>
          {saving ? 'Đang chốt…' : 'Xác nhận chốt ca'}
        </Button>
      </div>
    </Dialog>
  );
}

// FE-030 B8 (audit DS-015, spec customer-area.md P3) — tab "Vé tháng" thứ 6
// của customer: Section A "Vé của tôi" (table mine-only qua `customer:passes`
// đã có sẵn) + Section B "Đăng ký vé mới" (tái dùng BuyPassDialog — tạo vé
// `pending`, trả tiền tại quầy). E1 deep-link scroll + highlight row vé.

import { useCallback, useEffect, useState, type JSX } from 'react';
import { Alert, Badge, Button, Dialog, EmptyState, RetryPanel, SkeletonRows, Toasts, type ToastItem } from '../components/ui';
import { callApi } from '../lib/api';
import { mockApi } from '../lib/mockApi';
import { formatDateShort, formatVND, todayLocal } from '../lib/format';
import { BuyPassDialog } from './BuyPassDialog';
import { TicketQrDialog } from '../components/TicketQrDialog';
import { NotifyFallbackBanner, NotifyRationaleDialog } from '../components/NotifyBanner';
import { shouldShowNotifyRationale } from '../lib/notify';
import type { CustomerVehicle, MonthlyPass, ParkingZone } from '../types';

type Status = 'loading' | 'error' | 'ready';

let toastSeq = 700;

function daysUntil(endDate: string): number {
  const diff = new Date(endDate).getTime() - new Date(`${todayLocal()}T00:00:00`).getTime();
  return Math.round(diff / 86400000);
}

function passTone(p: MonthlyPass, daysLeft: number): 'success' | 'warning' | 'danger' | 'muted' {
  if (p.status === 'pending') return 'warning';
  if (p.status === 'cancelled') return 'muted';
  if (p.status === 'expired' || daysLeft < 0) return 'danger';
  if (daysLeft <= 7) return 'warning';
  return 'success';
}

function passLabel(p: MonthlyPass, daysLeft: number): string {
  if (p.status === 'pending') return 'Chờ xác nhận';
  if (p.status === 'cancelled') return 'Đã hủy';
  if (p.status === 'expired' || daysLeft < 0) return 'Hết hạn';
  if (daysLeft <= 7) return `Sắp hết (${daysLeft} ngày)`;
  return 'Còn hạn';
}

export function MyPassesPage({ highlightPassCode = null }: { highlightPassCode?: string | null } = {}): JSX.Element {
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [passes, setPasses] = useState<MonthlyPass[]>([]);
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>([]);
  const [zones, setZones] = useState<ParkingZone[]>([]);
  const [buyTarget, setBuyTarget] = useState<CustomerVehicle | null>(null);
  const [cancelTarget, setCancelTarget] = useState<MonthlyPass | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  // FE-037 RV04-07-view: mã vé đang mở dialog QR (null = đóng).
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [rationale, setRationale] = useState(false);

  const pushToast = useCallback((tone: ToastItem['tone'], text: string): void => {
    const id = toastSeq++;
    setToasts((t) => [...t.slice(-2), { id, tone, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    const [pRes, vRes, zRes] = await Promise.all([
      callApi((a) => a.myPasses(), () => mockApi.myPasses()),
      callApi((a) => a.customerVehicles(), () => mockApi.customerVehicles()),
      callApi((a) => a.listZones(), () => mockApi.listZones()),
    ]);
    if (!pRes.ok) {
      setError(pRes.error ?? 'Không tải được vé tháng');
      setStatus('error');
      return;
    }
    setPasses(pRes.data ?? []);
    if (vRes.ok) setVehicles(vRes.data?.vehicles ?? []);
    if (zRes.ok) setZones((zRes.data ?? []).filter((z) => z.is_active === 1));
    setStatus('ready');
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // E1 deep-link: scroll tới row vé sau khi rows render.
  useEffect(() => {
    if (!highlightPassCode) return;
    const el = document.querySelector(`[data-pass-code="${highlightPassCode}"]`);
    el?.scrollIntoView({ block: 'center' });
  }, [highlightPassCode, passes]);

  const plateOf = useCallback(
    (vehicleId: number): string => vehicles.find((v) => v.id === vehicleId)?.license_plate ?? '—',
    [vehicles],
  );
  const zoneOf = useCallback(
    (zoneId: number | null): string =>
      zoneId === null ? 'Mọi khu' : (zones.find((z) => z.id === zoneId)?.code ?? `Khu ${zoneId}`),
    [zones],
  );

  async function handleCancelPending(): Promise<void> {
    if (!cancelTarget) return;
    setCancelBusy(true);
    const res = await callApi(
      (a) => a.cancelPass(cancelTarget.pass_code, 'Khách hủy đăng ký'),
      () => mockApi.cancelPass(cancelTarget.pass_code),
    );
    setCancelBusy(false);
    if (!res.ok) {
      pushToast('danger', res.error ?? 'Hủy đăng ký thất bại');
      return;
    }
    setCancelTarget(null);
    pushToast('success', `Đã hủy đăng ký vé ${cancelTarget.pass_code}.`);
    void load();
  }

  if (status === 'loading') {
    return (
      <div aria-busy="true" aria-label="Đang tải vé tháng của tôi">
        <div className="card"><SkeletonRows rows={4} /></div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="card"><RetryPanel message={error} onRetry={() => void load()} /></div>
    );
  }

  return (
    <div>
      <NotifyFallbackBanner surface="passes" />
      <div className="page-head">
        <div>
          <h1>Vé tháng</h1>
          <p>Vé của bạn và đăng ký vé mới — trả tiền tại quầy khi nhận vé.</p>
        </div>
      </div>

      <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>Vé của tôi</h2>
      {passes.length === 0 ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <EmptyState
            title="Chưa có vé tháng nào"
            hint="Đăng ký vé mới bên dưới — mang tiền ra quầy để kích hoạt."
          />
        </div>
      ) : (
        <div className="table-wrap" style={{ marginBottom: 16 }}>
          <table className="grid">
            <caption className="sr-only">Vé tháng của tôi — {passes.length} vé</caption>
            <thead>
              <tr>
                <th scope="col">Mã vé</th>
                <th scope="col">Biển số</th>
                <th scope="col">Khu</th>
                <th scope="col">Hiệu lực</th>
                <th scope="col">Trạng thái</th>
                <th scope="col"><span className="sr-only">Hành động</span></th>
              </tr>
            </thead>
            <tbody>
              {passes.map((p) => {
                const d = daysUntil(p.end_date);
                const flashed = highlightPassCode !== null && p.pass_code === highlightPassCode;
                return (
                  <tr
                    key={p.pass_code}
                    data-pass-code={p.pass_code}
                    className={flashed ? 'row-flash' : undefined}
                  >
                    <td className="mono">{p.pass_code}</td>
                    <td className="mono">{plateOf(p.vehicle_id)}</td>
                    <td>{zoneOf(p.zone_id)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{formatDateShort(p.start_date)} → {formatDateShort(p.end_date)}</td>
                    <td><Badge tone={passTone(p, d)}>{passLabel(p, d)}</Badge>
                      {/* FE-037 RV04-06: vé cancelled hiện lý do staff từ chối
                          (backend persist cancel_reason; thiếu field → ẩn). */}
                      {p.status === 'cancelled' && p.cancel_reason && (
                        <div
                          title={p.cancel_reason}
                          style={{ fontSize: 12, color: 'var(--color-text-60)', marginTop: 4, maxWidth: 220 }}
                        >
                          Lý do: {p.cancel_reason}
                        </div>
                      )}
                    </td>
                    <td>
                      {/* FE-037 RV04-07-view: QR vé của chính mình (mine-only). */}
                      <span className="row-actions">
                        <button
                          type="button"
                          className="btn btn-neutral btn-sm"
                          onClick={() => setQrCode(p.pass_code)}
                          aria-label={`Hiện QR vé ${p.pass_code}`}
                        >
                          QR vé
                        </button>
                      {p.status === 'pending' && (
                        <span className="row-actions">
                          <button
                            type="button"
                            className="btn btn-neutral btn-sm"
                            onClick={() => setCancelTarget(p)}
                            aria-label={`Hủy đăng ký vé ${p.pass_code}`}
                          >
                            Hủy đăng ký
                          </button>
                        </span>
                      )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>Đăng ký vé mới</h2>
      <div className="card" style={{ marginBottom: 16 }}>
        {vehicles.length === 0 ? (
          <EmptyState
            title="Chưa có xe để đăng ký vé"
            hint="Xe do quầy nhập với đúng SĐT của bạn sẽ tự hiện ở tab Xe của tôi."
          />
        ) : (
          <>
            <p style={{ fontSize: 14, color: 'var(--color-text-60)', margin: '0 0 12px' }}>
              Chọn xe, khu vực và gói — vé mới ở trạng thái Chờ xác nhận, không thanh toán online.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {vehicles.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="btn btn-neutral"
                  onClick={() => setBuyTarget(v)}
                  aria-label={`Đăng ký vé tháng cho xe ${v.license_plate}`}
                >
                  <span className="mono">{v.license_plate}</span> — Đăng ký vé
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {buyTarget && (
        <BuyPassDialog
          vehicle={buyTarget}
          zones={zones}
          onClose={() => setBuyTarget(null)}
          onSuccess={(pass) => {
            setBuyTarget(null);
            pushToast('success', `Đã gửi đăng ký ${pass.pass_code} — mang ${formatVND(pass.price)} ra quầy để kích hoạt.`);
            if (shouldShowNotifyRationale()) setRationale(true);
            void load();
          }}
        />
      )}

      {cancelTarget && (
        <Dialog title={`Hủy đăng ký vé ${cancelTarget.pass_code}?`} onClose={() => setCancelTarget(null)} label="Xác nhận hủy đăng ký vé tháng">
          <p style={{ fontSize: 14, color: 'var(--color-text-60)', margin: '0 0 16px' }}>
            Đăng ký đang chờ xác nhận sẽ bị hủy. Bạn có thể đăng ký lại bất cứ lúc nào.
          </p>
          <Alert tone="warning">Chỉ hủy được vé đang Chờ xác nhận.</Alert>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setCancelTarget(null)}>Giữ đăng ký</button>
            <button className="btn btn-danger" onClick={() => void handleCancelPending()} disabled={cancelBusy} aria-busy={cancelBusy}>
              {cancelBusy ? 'Đang hủy…' : 'Xác nhận hủy'}
            </button>
          </div>
        </Dialog>
      )}

      <Toasts items={toasts} />
      {/* FE-038 NEW-QA-D1: Vé của tôi gửi `{pass_code}` (vé tháng) —
          đúng nhánh pass BE-030, không nhét vào `ticket_code` nữa. */}
      {qrCode !== null && (
        <TicketQrDialog passCode={qrCode} onClose={() => setQrCode(null)} />
      )}
      {rationale && (
        <NotifyRationaleDialog
          trigger="pass"
          onDone={(granted) => {
            setRationale(false);
            if (granted) pushToast('success', 'Đã bật thông báo.');
          }}
        />
      )}
    </div>
  );
}

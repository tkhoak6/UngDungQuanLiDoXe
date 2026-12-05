import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Dialog, EmptyState, Field, RetryPanel, SkeletonRows, Toasts, type ToastItem } from '../components/ui';
import { callApi } from '../lib/api';
import { allPassPlates, lookupPassPlate, rememberPassPlate } from '../lib/api';
import { mockApi, mockPassPlates } from '../lib/mockApi';
import { formatDateShort, formatVND, isValidVNPhone, todayLocal } from '../lib/format';
import type { MonthlyPass, ParkingZone, PassStatus, PaymentMethod, RemotePendingPass, VehicleType } from '../types';
import { NotifyFallbackBanner } from '../components/NotifyBanner';

type Status = 'loading' | 'error' | 'ready';

const PACKS = [1, 3, 6, 12] as const;
type PackMonths = (typeof PACKS)[number];
// FE-030 D1: bỏ BASE_MONTHLY hard-code — giá preview lấy từ zone đang chọn
// (công thức staff: price_per_day × 30, gói 12T −10%, mirror backend
// calculatePassPrice); chưa chọn khu → fallback 300k như server.

function passTone(p: MonthlyPass, daysLeft: number): 'success' | 'warning' | 'danger' | 'muted' {
  if (p.status === 'pending') return 'warning';
  if (p.status === 'cancelled' || p.status === 'suspended') return 'muted';
  if (p.status === 'expired' || daysLeft < 0) return 'danger';
  if (daysLeft <= 7) return 'warning';
  return 'success';
}

function passLabel(p: MonthlyPass, daysLeft: number): string {
  if (p.status === 'pending') return 'Chờ xác nhận';
  if (p.status === 'cancelled') return 'Đã hủy';
  if (p.status === 'suspended') return 'Tạm khóa';
  if (p.status === 'expired' || daysLeft < 0) return 'Hết hạn';
  if (daysLeft <= 7) return `Sắp hết (${daysLeft} ngày)`;
  return 'Còn hạn';
}

function daysUntil(endDate: string): number {
  const diff = new Date(endDate).getTime() - new Date(todayLocal()).getTime();
  return Math.round(diff / 86400000);
}

function addDays(yyyyMmDd: string, n: number): string {
  const d = new Date(`${yyyyMmDd}T00:00:00`);
  d.setDate(d.getDate() + n);
  const p = (v: number): string => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Spec §e: renew starts at max(today, expiry + 1 day) — never in the past.
function renewStart(expiry: string): string {
  const today = todayLocal();
  return expiry <= today ? addDays(today, 1) : addDays(expiry, 1);
}

let toastSeq = 200;

export function PassesPage({ highlightPassCode = null }: { highlightPassCode?: string | null } = {}): JSX.Element {
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [passes, setPasses] = useState<MonthlyPass[]>([]);
  const [plates, setPlates] = useState<Record<string, string>>(mockPassPlates());
  const [query, setQuery] = useState('');
  const [expiringOnly, setExpiringOnly] = useState(false);
  // FE-014 (staff P3): lọc theo trạng thái — tab "Chờ xác nhận" duyệt vé
  // customer đăng ký (passes:confirm: pending → active/cancelled).
  const [statusFilter, setStatusFilter] = useState<'all' | PassStatus>('all');
  const [approveTarget, setApproveTarget] = useState<MonthlyPass | null>(null);
  const [rejectTarget, setRejectTarget] = useState<MonthlyPass | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [rejectReason, setRejectReason] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [detail, setDetail] = useState<MonthlyPass | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [renewTarget, setRenewTarget] = useState<MonthlyPass | null>(null);
  const [cancelTarget, setCancelTarget] = useState<MonthlyPass | null>(null);
  // FE-034 H7/M4: lý do hủy bắt buộc (text, BE-027 persist `cancel_reason`);
  // vé active đã thu → bắt chọn hoàn tiền (số tiền + hình thức → `pass_refunds`).
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [refundNeeded, setRefundNeeded] = useState(true);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');

  function openCancel(p: MonthlyPass): void {
    setCancelTarget(p);
    setCancelReason('');
    setCancelError(null);
    // Vé active (đã thu tiền) → mặc định hoàn đủ giá vé; đổi ý được.
    setRefundNeeded(p.status === 'active');
    setRefundAmount(String(p.price));
    setRefundMethod('cash');
  }

  // form fields
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [plate, setPlate] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('motorbike');
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [zones, setZones] = useState<ParkingZone[]>([]);
  const [months, setMonths] = useState<PackMonths>(1);
  const [startDate, setStartDate] = useState(todayLocal());
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((tone: ToastItem['tone'], text: string) => {
    const id = toastSeq++;
    setToasts((t) => [...t, { id, tone, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  // FE-046 (nối BE-040): tab "Vé từ mobile" — hàng chờ đăng ký trên app
  // mobile (server PB). Nhập 1 vé về local thành `pending` rồi duyệt/thu
  // tiền bằng `handleConfirm` như vé đăng ký tại chỗ (luồng cũ, không đổi).
  const [remoteView, setRemoteView] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<Status>('loading');
  const [remoteError, setRemoteError] = useState('');
  const [remoteRows, setRemoteRows] = useState<RemotePendingPass[]>([]);
  const [lotFiltered, setLotFiltered] = useState(true);
  const [importingId, setImportingId] = useState<string | null>(null);

  const loadRemote = useCallback(async () => {
    setRemoteStatus('loading');
    const res = await callApi((a) => a.pendingRemotePasses(), () => mockApi.pendingRemotePasses());
    if (!res.ok) {
      setRemoteError(res.error ?? 'Không tải được vé từ mobile');
      setRemoteStatus('error');
      return;
    }
    setRemoteRows(res.data?.rows ?? []);
    setLotFiltered(res.data?.lot_filter_applied ?? true);
    setRemoteStatus('ready');
  }, []);

  // Tải lười lần đầu mở tab mobile (lỗi → RetryPanel trong tab tự tải lại).
  useEffect(() => {
    if (remoteView && remoteStatus === 'loading' && remoteRows.length === 0 && remoteError === '') {
      void loadRemote();
    }
  }, [remoteView, remoteStatus, remoteRows.length, remoteError, loadRemote]);

  // FE-047 (nối DS-024 QA-1/QA-2): xác nhận nhập khi thiếu danh tính mobile.
  // BE cố ý KHÔNG chặn import thiếu name/phone/code (block chỉ xét
  // plate/type/ngày/giá) nên FE bù cue "cần đối soát" + confirm trước nhập.
  const [importConfirm, setImportConfirm] = useState<RemotePendingPass | null>(null);

  // QA-1: thiếu bất kỳ field danh tính nào từ mobile (BE parse từ note,
  // server không có cột riêng → null khi khách bỏ trống).
  function isMissingIdentity(r: RemotePendingPass): boolean {
    return !r.customer_name?.trim() || !r.customer_phone?.trim() || !r.mobile_code?.trim();
  }

  // QA-2 should-fix 2: BE gộp clash-plate-local vào `already_imported`
  // (ipc-handlers H6) nên FE tự đối chiếu local (biển + kỳ giao nhau +
  // pending/active) để gắn nhãn đúng "Trùng vé local" thay vì "Đã nhập".
  function isLocalClash(r: RemotePendingPass): boolean {
    if (!r.license_plate || !r.start_date || !r.end_date) return false;
    const plateU = r.license_plate.toUpperCase();
    return passes.some((p) => {
      if (p.status !== 'pending' && p.status !== 'active') return false;
      const pp = plates[p.pass_code] ?? lookupPassPlate(p.pass_code) ?? '';
      if (pp.toUpperCase() !== plateU) return false;
      return !(p.end_date < r.start_date! || p.start_date > r.end_date!);
    });
  }

  async function handleImportRemote(row: RemotePendingPass): Promise<void> {
    if (!row.importable || row.already_imported || importingId !== null) return;
    setImportingId(row.server_id);
    const res = await callApi((a) => a.importRemotePass(row.server_id), () => mockApi.importRemotePass(row.server_id));
    setImportingId(null);
    if (!res.ok) {
      // Trùng vé / đã nhập / sai trạng thái server → hiện thẳng message BE.
      pushToast('danger', res.error ?? 'Nhập vé thất bại');
      return;
    }
    // Backend chỉ trả MonthlyPass theo vehicle_id — nhớ biển số vào cache để
    // vé mới hiện biển số ngay ở tab "Chờ xác nhận".
    if (row.license_plate && res.data) rememberPassPlate(res.data.pass_code, row.license_plate);
    // QA-1: import thiếu danh tính persist `Khách mobile` chìm vào DB local —
    // quầy phải được báo ngay để đối soát trước khi duyệt.
    const missing = isMissingIdentity(row);
    pushToast('success', `Đã nhập vé ${row.license_plate ?? row.mobile_code ?? ''} về quầy — xem ở tab Chờ xác nhận.`);
    if (missing) {
      pushToast('warning', 'Thiếu tên/SĐT từ mobile (lưu tạm "Khách mobile") — đối soát với khách trước khi duyệt.');
    }
    setStatusFilter('pending'); // vé mới về luôn `pending`
    void load();
    void loadRemote();
  }

  // QA-1: thiếu danh tính → mở dialog xác nhận trước khi nhập (quầy cam kết
  // đối soát tay), đủ danh tính → nhập thẳng như cũ.
  function handleImportClick(row: RemotePendingPass): void {
    if (!row.importable || row.already_imported || importingId !== null) return;
    if (isMissingIdentity(row)) {
      setImportConfirm(row);
      return;
    }
    void handleImportRemote(row);
  }

  // Drawer a11y (spec §e): Esc closes + focus returns to the row trigger.
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerTrigger = useRef<Element | null>(null);
  const drawerOpen = detail !== null;
  useEffect(() => {
    if (!drawerOpen) return;
    drawerTrigger.current = document.activeElement;
    drawerCloseRef.current?.focus();
    // Scroll-lock nền khi drawer mở (spec ui-fixes-001 §C2.5).
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDetail(null);
    };
    document.addEventListener('keydown', onKey);
    return (): void => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (drawerTrigger.current instanceof HTMLElement) drawerTrigger.current.focus();
    };
  }, [drawerOpen]);

  const load = useCallback(async () => {
    setStatus('loading');
    const [pRes, zRes] = await Promise.all([
      callApi((a) => a.listPasses(), () => mockApi.listPasses()),
      callApi((a) => a.listZones(), () => mockApi.listZones()),
    ]);
    if (!pRes.ok) {
      setError(pRes.error ?? 'Lỗi tải vé tháng');
      setStatus('error');
      return;
    }
    setPasses(pRes.data ?? []);
    if (zRes.ok) setZones((zRes.data ?? []).filter((z) => z.is_active === 1));
    // Merge plates learned via backend (localStorage cache) over mock seeds.
    setPlates({ ...mockPassPlates(), ...allPassPlates() });
    setStatus('ready');
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return passes.filter((p) => {
      const plate = plates[p.pass_code] ?? lookupPassPlate(p.pass_code) ?? '';
      if (q && !`${p.pass_code} ${p.customer_name} ${plate.toLowerCase()}`.includes(q)) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (expiringOnly) {
        const d = daysUntil(p.end_date);
        if (!(p.status === 'active' && d >= 0 && d <= 7)) return false;
      }
      return true;
    });
  }, [passes, query, expiringOnly, statusFilter, plates]);

  const pendingCount = useMemo(() => passes.filter((p) => p.status === 'pending').length, [passes]);

  // FE-046: tìm trong hàng chờ mobile theo mã/tên/SĐT/biển số (chung ô search).
  const remoteFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return remoteRows;
    return remoteRows.filter((r) =>
      `${r.mobile_code ?? ''} ${r.customer_name ?? ''} ${r.customer_phone ?? ''} ${(r.license_plate ?? '').toLowerCase()}`.includes(q),
    );
  }, [remoteRows, query]);

  // FE-046: panel "Vé từ mobile" — đủ 4 states (loading/error/empty/success)
  // như bảng local. Import xong → vé hiện ở tab "Chờ xác nhận".
  const remotePanel = remoteStatus === 'loading'
    ? (
      <div className="card" aria-busy="true" aria-label="Đang tải vé từ mobile"><SkeletonRows rows={4} /></div>
    )
    : remoteStatus === 'error'
      ? (
        <div className="card"><RetryPanel message={remoteError} onRetry={() => void loadRemote()} /></div>
      )
      : remoteFiltered.length === 0
        ? (
          <div className="card">
            <EmptyState
              title="Chưa có vé chờ từ mobile"
              hint="Khách đăng ký trên app mobile sẽ hiện ở đây — quầy nhập về rồi duyệt như vé tại chỗ."
            />
          </div>
        )
        : (
          <>
            {!lotFiltered && (
              <div style={{ marginBottom: 8 }}>
                <Alert tone="warning">Đang hiện vé mọi bãi (quầy chưa cấu hình mã bãi trên máy chủ).</Alert>
              </div>
            )}
            <div className="table-wrap">
              <table className="grid">
                <thead>
                  <tr>
                    <th scope="col">Mã mobile</th>
                    <th scope="col">Khách</th>
                    <th scope="col">Biển số</th>
                    <th scope="col">Gói</th>
                    <th scope="col">Hiệu lực</th>
                    <th scope="col">Giá mobile</th>
                    <th scope="col">Trạng thái</th>
                    <th scope="col"><span className="sr-only">Hành động</span></th>
                  </tr>
                </thead>
                <tbody>
                  {remoteFiltered.map((r) => (
                    <tr key={r.server_id}>
                      <td className="mono">{r.mobile_code ?? '—'}</td>
                      <td style={{ fontSize: 16 }}>
                        {r.customer_name?.trim() ? r.customer_name : '—'}
                        <div style={{ fontSize: 12, color: 'var(--color-text-60)' }}>{r.customer_phone?.trim() ? r.customer_phone : ''}</div>
                        {isMissingIdentity(r) && (
                          <div style={{ marginTop: 4 }}>
                            <Badge tone="warning">Thiếu thông tin từ mobile — đối soát với khách trước khi duyệt</Badge>
                          </div>
                        )}
                      </td>
                      <td className="mono">{r.license_plate ?? '—'}</td>
                      <td>{r.package_months !== null && r.package_months !== undefined ? `${r.package_months} tháng` : (r.pass_type ?? '—')}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {r.start_date && r.end_date ? `${formatDateShort(r.start_date)} → ${formatDateShort(r.end_date)}` : '—'}
                      </td>
                      <td className="mono">{r.price !== null && r.price !== undefined ? formatVND(r.price) : '—'}</td>
                      <td>
                        {r.already_imported ? (
                          isLocalClash(r) ? (
                            <>
                              <Badge tone="warning">Trùng vé local</Badge>
                              <div style={{ fontSize: 12, color: 'var(--color-text-60)', marginTop: 4 }}>Biển số đã có vé chờ xác nhận/còn hiệu lực — duyệt vé sẵn có.</div>
                            </>
                          ) : (
                            <Badge tone="muted">Đã nhập</Badge>
                          )
                        ) : !r.importable ? (
                          <>
                            <Badge tone="danger">Chưa nhập được</Badge>
                            {r.import_block_reason && (
                              <div style={{ fontSize: 12, color: 'var(--color-text-60)', marginTop: 4 }}>{r.import_block_reason}</div>
                            )}
                          </>
                        ) : (
                          <Badge tone="warning">Chờ nhập</Badge>
                        )}
                      </td>
                      <td className="row-actions">
                        <button
                          className="btn btn-primary btn-sm"
                          disabled={!r.importable || r.already_imported || importingId !== null}
                          aria-busy={importingId === r.server_id}
                          aria-disabled={!r.importable || r.already_imported || importingId !== null}
                          title={
                            r.already_imported
                              ? (isLocalClash(r)
                                ? 'Biển số đã có vé local — duyệt vé sẵn có, không nhập thêm'
                                : 'Vé này đã nhập về quầy — xem ở tab Chờ xác nhận')
                              : !r.importable
                                ? (r.import_block_reason ?? 'Vé này chưa nhập được')
                                : isMissingIdentity(r)
                                  ? 'Nhập vé về quầy (thiếu tên/SĐT từ mobile — cần đối soát khi duyệt)'
                                  : 'Nhập vé về quầy thành vé chờ xác nhận'
                          }
                          onClick={() => handleImportClick(r)}
                          aria-label={
                            r.already_imported
                              ? `Vé ${r.license_plate ?? r.mobile_code ?? ''} đã nhập — xem ở tab Chờ xác nhận`
                              : `Nhập vé ${r.license_plate ?? r.mobile_code ?? ''} về quầy`
                          }
                        >
                          {importingId === r.server_id ? 'Đang nhập…' : r.already_imported ? 'Đã nhập' : 'Nhập về quầy'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ fontSize: 12, color: 'var(--color-text-60)', marginTop: 8 }}>
              Giá giữ nguyên theo mobile, không tính lại. Vé sau khi nhập hiện ở tab Chờ xác nhận — duyệt/thu tiền như vé đăng ký tại chỗ.
            </p>
          </>
        );

  // FE-025: deep-link E1 — scroll tới row vé sau khi rows render (filter có thể
  // ẩn vé; row-flash chỉ áp khi row hiển thị — user bỏ filter để thấy).
  useEffect(() => {
    if (!highlightPassCode) return;
    const el = document.querySelector(`[data-pass-code="${highlightPassCode}"]`);
    el?.scrollIntoView({ block: 'center' });
  }, [highlightPassCode, rows]);

  const selectedZoneForPrice = zoneId === null ? undefined : zones.find((z) => z.id === zoneId);
  const priceBase = selectedZoneForPrice ? selectedZoneForPrice.price_per_day * 30 : 300000;
  const total = months === 12 ? Math.round(priceBase * months * 0.9) : priceBase * months;

  function openCreate(): void {
    setRenewTarget(null);
    setCustomerName('');
    setCustomerPhone('');
    setPlate('');
    setVehicleType('motorbike');
    setZoneId(null);
    setMonths(1);
    setStartDate(todayLocal());
    setFormError(null);
    setFormOpen(true);
  }

  function openRenew(p: MonthlyPass): void {
    setRenewTarget(p);
    setCustomerName(p.customer_name);
    setCustomerPhone(p.customer_phone);
    setPlate(plates[p.pass_code] ?? lookupPassPlate(p.pass_code) ?? '');
    setZoneId(p.zone_id);
    setMonths(1);
    setStartDate(renewStart(p.end_date));
    setFormError(null);
    setFormOpen(true);
  }

  async function handleSubmit(): Promise<void> {
    setFormError(null);
    if (!customerName.trim()) {
      setFormError('Chủ xe là bắt buộc');
      return;
    }
    if (!isValidVNPhone(customerPhone)) {
      setFormError('SĐT chưa đúng — VD 0901234567 (10 số, bắt đầu bằng 0)');
      return;
    }
    if (plate.trim().length < 4) {
      setFormError('Biển số tối thiểu 4 ký tự');
      return;
    }
    setBusy(true);
    const res = renewTarget
      ? await callApi((a) => a.renewPass(renewTarget.pass_code, months), () => mockApi.renewPass(renewTarget.pass_code, months))
      : await callApi(
          (a) => a.createPass({ customer_name: customerName.trim(), customer_phone: customerPhone.trim(), license_plate: plate.trim().toUpperCase(), vehicle_type: vehicleType, zone_id: zoneId, months, start_date: startDate }),
          () => mockApi.createPass({ customer_name: customerName.trim(), customer_phone: customerPhone.trim(), license_plate: plate.trim().toUpperCase(), vehicle_type: vehicleType, zone_id: zoneId, months, start_date: startDate }),
        );
    setBusy(false);
    if (!res.ok) {
      setFormError(res.error ?? 'Lưu vé thất bại');
      return;
    }
    setFormOpen(false);
    pushToast('success', renewTarget ? `Đã gia hạn vé ${renewTarget.pass_code}` : `Đã bán vé mới ${typeof res.data !== 'undefined' && res.data && 'pass_code' in res.data ? (res.data as MonthlyPass).pass_code : ''}`);
    void load();
  }

  async function handleCancel(): Promise<void> {
    if (!cancelTarget) return;
    // FE-034 H7/M4: lý do bắt buộc (đối soát ca sau); vé active đã thu thì
    // số tiền hoàn bắt buộc (0 = bút toán điều chỉnh không hoàn tiền mặt).
    const reason = cancelReason.trim();
    if (!reason) {
      setCancelError('Vui lòng nhập lý do hủy để ca sau đối soát được.');
      return;
    }
    if (reason.length > 200) {
      setCancelError('Lý do tối đa 200 ký tự.');
      return;
    }
    const isPaidActive = cancelTarget.status === 'active';
    let refund: { amount: number; method: PaymentMethod } | null = null;
    if (isPaidActive && refundNeeded) {
      const amt = Number(refundAmount);
      if (!Number.isInteger(amt) || amt < 0 || amt > cancelTarget.price) {
        setCancelError(`Số tiền hoàn phải là số nguyên 0–${formatVND(cancelTarget.price)}.`);
        return;
      }
      refund = { amount: amt, method: refundMethod };
    }
    setCancelError(null);
    const res = await callApi(
      (a) => a.cancelPass(cancelTarget.pass_code, reason, refund),
      () => mockApi.cancelPass(cancelTarget.pass_code, reason, refund),
    );
    if (!res.ok) {
      pushToast('danger', res.error ?? 'Hủy vé thất bại');
      return;
    }
    setCancelTarget(null);
    pushToast('success', isPaidActive && refund
      ? `Đã hủy vé ${cancelTarget.pass_code} — hoàn ${formatVND(refund.amount)} (${refund.method}). Lý do: ${reason}`
      : `Đã hủy vé ${cancelTarget.pass_code} — lý do: ${reason}`);
    void load();
  }

  // FE-014 + FE-034 M4: staff duyệt/từ chối vé pending (passes:confirm).
  // Approve thu tiền tại quầy (payment_method) trong cùng transaction backend;
  // reject bắt buộc lý do — BE-027 persist vào `cancel_reason` để ca sau tra lại.
  async function handleConfirm(action: 'approve' | 'reject'): Promise<void> {
    const target = action === 'approve' ? approveTarget : rejectTarget;
    if (!target) return;
    if (action === 'reject' && !rejectReason.trim()) {
      pushToast('danger', 'Vui lòng nhập lý do từ chối.');
      return;
    }
    setConfirmBusy(true);
    const res = await callApi(
      (a) => a.confirmPass({
        pass_code: target.pass_code,
        action,
        payment_method: payMethod,
        reason: action === 'reject' ? rejectReason.trim() : undefined,
      }),
      () => mockApi.confirmPass({
        pass_code: target.pass_code,
        action,
        payment_method: payMethod,
        reason: action === 'reject' ? rejectReason.trim() : undefined,
      }),
    );
    setConfirmBusy(false);
    if (!res.ok) {
      pushToast('danger', res.error ?? 'Xác nhận vé thất bại');
      return;
    }
    setApproveTarget(null);
    setRejectTarget(null);
    pushToast(
      'success',
      action === 'approve'
        ? `Đã duyệt vé ${target.pass_code} — đã thu ${formatVND(target.price)} tại quầy.`
        : `Đã từ chối vé ${target.pass_code}.`,
    );
    void load();
  }

  if (status === 'loading') return <div className="card" aria-busy="true" aria-label="Đang tải vé tháng"><SkeletonRows rows={8} /></div>;
  if (status === 'error') return <div className="card"><RetryPanel message={error} onRetry={() => void load()} /></div>;

  return (
    <div>
      {/* FE-025 (spec §5.2): banner fallback khi toast bị chặn/tắt (E1 vé sắp hết). */}
      <NotifyFallbackBanner surface="passes" />
      {/* FE-046 (nối BE-040): nguồn vé — tại quầy (local) hoặc chờ từ mobile (server). */}
      <div className="seg" role="group" aria-label="Nguồn vé" style={{ marginBottom: 12, alignSelf: 'flex-start' }}>
        <button type="button" aria-pressed={!remoteView} onClick={() => setRemoteView(false)}>Vé tại quầy</button>
        <button type="button" aria-pressed={remoteView} onClick={() => setRemoteView(true)}>
          Vé từ mobile{remoteStatus === 'ready' && remoteRows.length > 0 ? ` (${remoteRows.length})` : ''}
        </button>
      </div>
      <div className="toolbar" role="search">
        <input id="global-search" className="input search-input" aria-label="Tìm vé tháng" placeholder="Tìm biển số / tên / mã vé…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {!remoteView && (
          <>
            <select
              className="select"
              style={{ width: 170 }}
              aria-label="Lọc theo trạng thái"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | PassStatus)}
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="pending">Chờ xác nhận{pendingCount > 0 ? ` (${pendingCount})` : ''}</option>
              <option value="active">Còn hạn</option>
              <option value="expired">Hết hạn</option>
              <option value="cancelled">Đã hủy</option>
              <option value="suspended">Tạm khóa</option>
            </select>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
              <input type="checkbox" checked={expiringOnly} onChange={(e) => setExpiringOnly(e.target.checked)} />
              Hết hạn ≤ 7 ngày
            </label>
          </>
        )}
        <span className="spacer" />
        <button className="btn btn-primary" onClick={openCreate}><Plus size={16} strokeWidth={2} aria-hidden="true" /> Đăng ký vé mới</button>
      </div>

      {remoteView ? remotePanel : rows.length === 0 ? (
        <div className="card">
          <EmptyState
            title={passes.length === 0 ? 'Chưa có vé tháng nào' : 'Không tìm thấy vé'}
            hint={passes.length === 0 ? 'Bán vé tháng đầu tiên để giữ chân khách quen.' : 'Thử từ khóa khác hoặc bỏ lọc hết hạn.'}
            action={passes.length === 0 ? <button className="btn btn-primary" onClick={openCreate}>Đăng ký vé mới</button> : undefined}
          />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th scope="col">Mã vé</th>
                <th scope="col">Chủ xe</th>
                <th scope="col">Biển số</th>
                <th scope="col">Khu vực</th>
                <th scope="col">Hiệu lực</th>
                <th scope="col">Trạng thái</th>
                <th scope="col"><span className="sr-only">Hành động</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const d = daysUntil(p.end_date);
                const tone = passTone(p, d);
                // FE-025: highlight row từ deep-link E1 (scroll tới + pulse 1 lần).
                const flashed = highlightPassCode !== null && p.pass_code === highlightPassCode;
                return (
                  <tr
                    key={p.id}
                    data-pass-code={p.pass_code}
                    className={flashed ? 'row-flash' : undefined}
                    onClick={() => setDetail(p)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDetail(p);
                      }
                    }}
                    tabIndex={0}
                    aria-label={`Xem chi tiết vé ${p.pass_code}`}
                    style={{ cursor: 'pointer' }}
                  >
                    <td className="mono">{p.pass_code}</td>
                    <td style={{ fontSize: 16 }}>{p.customer_name}</td>
                    <td className="mono">{plates[p.pass_code] ?? lookupPassPlate(p.pass_code) ?? '—'}</td>
                    <td>{p.zone_id === null ? 'Mọi khu' : (zones.find((z) => z.id === p.zone_id)?.code ?? `Khu ${p.zone_id}`)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{formatDateShort(p.start_date)} → {formatDateShort(p.end_date)}</td>
                    <td>
                      <Badge tone={tone}>{passLabel(p, d)}</Badge>
                      {/* FE-034 M4: lịch sử hiện lý do hủy/từ chối để ca sau tra lại. */}
                      {(p.status === 'cancelled' && p.cancel_reason) && (
                        <div style={{ fontSize: 12, color: 'var(--color-text-60)', marginTop: 4 }}>Lý do: {p.cancel_reason}</div>
                      )}
                    </td>
                    <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                      {p.status === 'pending' ? (
                        <>
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setPayMethod('cash');
                              setApproveTarget(p);
                            }}
                            aria-label={`Duyệt vé ${p.pass_code}`}
                          >
                            Duyệt
                          </button>{' '}
                          <button
                            className="btn btn-neutral btn-sm"
                            onClick={() => {
                              setRejectReason('');
                              setRejectTarget(p);
                            }}
                            aria-label={`Từ chối vé ${p.pass_code}`}
                          >
                            Từ chối
                          </button>
                        </>
                      ) : (
                        <>
                          <button className="btn btn-neutral btn-sm" onClick={() => openRenew(p)}>Gia hạn</button>{' '}
                          {/* FE-034 H7: chỉ vé active (đã thu) mới được hủy
                              kiểu hoàn tiền; expired/suspended/cancelled ẩn
                              nút Hủy (backend cũng từ chối). */}
                          {p.status === 'active' && (
                            <button className="icon-btn" title="Hủy vé" aria-label={`Hủy vé ${p.pass_code}`} onClick={() => openCancel(p)}><Trash2 size={16} strokeWidth={2} aria-hidden="true" /></button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {detail && (
        <div className="drawer" role="complementary" aria-label={`Chi tiết vé ${detail.pass_code}`}>
          <h2 className="mono" style={{ margin: '0 0 12px' }} tabIndex={-1}>{detail.pass_code}</h2>
          <p style={{ fontSize: 16, margin: '0 0 4px' }}><strong>{detail.customer_name}</strong> · {detail.customer_phone}</p>
          <p className="mono" style={{ fontSize: 14 }}>Hiệu lực: {formatDateShort(detail.start_date)} → {formatDateShort(detail.end_date)}</p>
          <p className="mono" style={{ fontSize: 14 }}>Giá: {formatVND(detail.price)}</p>
          {/* FE-034 M4: lý do hủy/từ chối (persist BE-027) — ca sau tra lại được. */}
          {detail.cancel_reason && (
            <p style={{ fontSize: 14, margin: '4px 0 0' }}>Lý do hủy/từ chối: <strong>{detail.cancel_reason}</strong></p>
          )}
          <div style={{ margin: '8px 0' }}><Badge tone={passTone(detail, daysUntil(detail.end_date))}>{passLabel(detail, daysUntil(detail.end_date))}</Badge></div>
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <Button onClick={() => { const p = detail; setDetail(null); openRenew(p); }}>Gia hạn</Button>
            <button ref={drawerCloseRef} className="btn btn-neutral" onClick={() => setDetail(null)}>Đóng (Esc)</button>
          </div>
        </div>
      )}

      {formOpen && (
        <Dialog title={renewTarget ? `Gia hạn vé ${renewTarget.pass_code}` : 'Đăng ký vé mới'} onClose={() => setFormOpen(false)}>
          {renewTarget && <Alert tone="warning">Nối tiếp từ {formatDateShort(renewTarget.end_date)}</Alert>}
          {formError && <div style={{ margin: '12px 0' }}><Alert tone="danger">{formError}</Alert></div>}
          <Field label="Chủ xe *" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          <Field label="SĐT *" inputMode="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} hint="VD 0901234567" />
          <Field label="Biển số *" mono value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field">
              <label htmlFor="pass-zone">Khu vực áp dụng</label>
              <select
                id="pass-zone"
                className="select"
                value={zoneId ?? ''}
                onChange={(e) => {
                  const v = e.target.value === '' ? null : Number(e.target.value);
                  setZoneId(v);
                  const z = zones.find((zz) => zz.id === v);
                  if (z?.vehicle_type_allowed === 'car') setVehicleType('car');
                  else if (z?.vehicle_type_allowed === 'motorbike') setVehicleType('motorbike');
                }}
              >
                <option value="">Mọi khu vực</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label id="pass-vt">Loại xe *</label>
              <div className="seg" role="group" aria-labelledby="pass-vt">
                <button type="button" aria-pressed={vehicleType === 'car'} onClick={() => setVehicleType('car')}>Ô tô</button>
                <button type="button" aria-pressed={vehicleType === 'motorbike'} onClick={() => setVehicleType('motorbike')}>Xe máy</button>
              </div>
            </div>
          </div>
          <div className="field">
            <label id="pack-label">Gói</label>
            <div className="seg" role="group" aria-labelledby="pack-label">
              {PACKS.map((m) => (
                <button key={m} type="button" aria-pressed={months === m} onClick={() => setMonths(m)}>{m}T</button>
              ))}
            </div>
            {months === 12 && <span className="field-hint">Gói 12 tháng −10%</span>}
          </div>
          <div className="field">
            <label htmlFor="pass-start">Ngày bắt đầu * (dd/mm/yyyy)</label>
            <input id="pass-start" className="input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} aria-describedby="pass-start-hint" />
            <span id="pass-start-hint" className="field-hint">Mặc định hôm nay; gia hạn tự nối tiếp ngày hết hạn cũ (nếu đã quá hạn thì từ ngày mai).</span>
          </div>
          <div className="receipt" style={{ marginTop: 8 }}>
            <div className="row"><span>Tạm tính</span><span className="mono" style={{ fontSize: 20, fontWeight: 700 }} aria-live="polite">{formatVND(total)}</span></div>
            <div className="row"><span style={{ fontSize: 12, color: 'var(--color-text-60)' }}>{selectedZoneForPrice ? `Theo giá Khu ${selectedZoneForPrice.code} (${formatVND(selectedZoneForPrice.price_per_day)}/ngày × 30)` : 'Giá chung (chưa chọn khu)'}</span></div>
          </div>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setFormOpen(false)}>Hủy</button>
            <Button onClick={() => void handleSubmit()} disabled={busy} aria-busy={busy}>{renewTarget ? 'Xác nhận gia hạn' : 'Bán vé'}</Button>
          </div>
        </Dialog>
      )}

      {cancelTarget && (
        <Dialog title={`Hủy vé ${cancelTarget.pass_code}?`} onClose={() => setCancelTarget(null)} label="Xác nhận hủy vé tháng">
          {cancelTarget.status === 'active' && (
            <div style={{ marginBottom: 12 }}>
              <Alert tone="warning">
                Vé đang hiệu lực, đã thu {formatVND(cancelTarget.price)} — hủy sẽ ghi bút toán hoàn tiền để ca sau đối soát.
              </Alert>
            </div>
          )}
          {cancelError && <div style={{ marginBottom: 12 }}><Alert tone="danger">{cancelError}</Alert></div>}
          <Field
            label="Lý do hủy *"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="VD: Xe bán / đổi chủ, khách yêu cầu hoàn tiền"
            hint="Bắt buộc — được lưu vào vé để ca sau đối soát."
          />
          {cancelTarget.status === 'active' && (
            <>
              <div className="field">
                <label id="cancel-refund">Hoàn tiền *</label>
                <div className="seg" role="group" aria-labelledby="cancel-refund">
                  <button type="button" aria-pressed={refundNeeded} onClick={() => setRefundNeeded(true)}>Hoàn tiền</button>
                  <button type="button" aria-pressed={!refundNeeded} onClick={() => setRefundNeeded(false)}>Không hoàn</button>
                </div>
                <span className="field-hint">Không hoàn = bút toán điều chỉnh (ghi nhận lý do, không chi tiền mặt).</span>
              </div>
              {refundNeeded && (
                <>
                  <Field
                    label="Số tiền hoàn (VND) *"
                    inputMode="numeric"
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    hint={`Tối đa ${formatVND(cancelTarget.price)} (giá vé đã thu). 0 = điều chỉnh không chi tiền.`}
                  />
                  <div className="field">
                    <label htmlFor="cancel-refund-method">Hình thức hoàn *</label>
                    <select id="cancel-refund-method" className="select" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}>
                      <option value="cash">Tiền mặt</option>
                      <option value="transfer">Chuyển khoản</option>
                      <option value="card">Thẻ</option>
                      <option value="e_wallet">Ví điện tử</option>
                    </select>
                  </div>
                </>
              )}
            </>
          )}
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setCancelTarget(null)}>Giữ vé</button>
            <button className="btn btn-danger" onClick={() => void handleCancel()}>Xác nhận hủy</button>
          </div>
        </Dialog>
      )}

      {importConfirm && (
        <Dialog title="Nhập vé thiếu thông tin?" onClose={() => setImportConfirm(null)} label="Xác nhận nhập vé mobile thiếu danh tính">
          <div style={{ marginBottom: 12 }}>
            <Alert tone="warning">Vé này thiếu tên/SĐT từ mobile — nhập về sẽ lưu tạm &quot;Khách mobile&quot;. Đối soát với khách trước khi duyệt.</Alert>
          </div>
          <p style={{ fontSize: 14, margin: '0 0 4px' }}>
            Biển số: <strong className="mono">{importConfirm.license_plate ?? '—'}</strong>
            {' · '}Gói: {importConfirm.package_months !== null && importConfirm.package_months !== undefined ? `${importConfirm.package_months} tháng` : (importConfirm.pass_type ?? '—')}
          </p>
          <p className="mono" style={{ fontSize: 14, margin: '0 0 4px' }}>
            Hiệu lực: {importConfirm.start_date && importConfirm.end_date ? `${formatDateShort(importConfirm.start_date)} → ${formatDateShort(importConfirm.end_date)}` : '—'}
          </p>
          <p className="mono" style={{ fontSize: 14, margin: '0 0 4px' }}>
            Giá mobile: {importConfirm.price !== null && importConfirm.price !== undefined ? formatVND(importConfirm.price) : '—'}
          </p>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setImportConfirm(null)}>Để sau</button>
            <Button
              onClick={() => { const row = importConfirm; setImportConfirm(null); void handleImportRemote(row); }}
              disabled={importingId !== null}
              aria-busy={importingId !== null}
            >
              Nhập + đối soát sau
            </Button>
          </div>
        </Dialog>
      )}

      {approveTarget && (
        <Dialog title={`Duyệt vé ${approveTarget.pass_code}`} onClose={() => setApproveTarget(null)} label="Xác nhận duyệt vé tháng">
          <p style={{ fontSize: 14, margin: '0 0 4px' }}>
            <strong>{approveTarget.customer_name}</strong> · <span className="mono">{plates[approveTarget.pass_code] ?? lookupPassPlate(approveTarget.pass_code) ?? ''}</span>
          </p>
          <p className="mono" style={{ fontSize: 14, margin: '0 0 4px' }}>
            Hiệu lực: {formatDateShort(approveTarget.start_date)} → {formatDateShort(approveTarget.end_date)}
          </p>
          <p className="mono" style={{ fontSize: 14, margin: '0 0 12px' }}>
            Thu tại quầy: <strong>{formatVND(approveTarget.price)}</strong>
          </p>
          <div className="field">
            <label htmlFor="confirm-pay-method">Hình thức thu tiền *</label>
            <select
              id="confirm-pay-method"
              className="select"
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
            >
              <option value="cash">Tiền mặt</option>
              <option value="transfer">Chuyển khoản</option>
              <option value="card">Thẻ</option>
              <option value="e_wallet">Ví điện tử</option>
            </select>
            <span className="field-hint">Duyệt = kích hoạt vé + ghi nhận đã thu tiền tại quầy.</span>
          </div>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setApproveTarget(null)}>Để sau</button>
            <Button onClick={() => void handleConfirm('approve')} disabled={confirmBusy} aria-busy={confirmBusy}>
              {confirmBusy ? 'Đang duyệt…' : 'Xác nhận duyệt + thu tiền'}
            </Button>
          </div>
        </Dialog>
      )}

      {rejectTarget && (
        <Dialog title={`Từ chối vé ${rejectTarget.pass_code}?`} onClose={() => setRejectTarget(null)} label="Xác nhận từ chối vé tháng">
          <p style={{ fontSize: 14, margin: '0 0 12px' }}>
            <strong>{rejectTarget.customer_name}</strong> · <span className="mono">{plates[rejectTarget.pass_code] ?? lookupPassPlate(rejectTarget.pass_code) ?? ''}</span>
          </p>
          <div className="field">
            <label htmlFor="reject-reason">Lý do từ chối *</label>
            <input
              id="reject-reason"
              className="input"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="VD: Khu đã hết chỗ vé tháng"
            />
            <span className="field-hint">Lý do được lưu vào vé để ca sau đối soát (không chỉ hiện trong thông báo).</span>
          </div>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setRejectTarget(null)}>Giữ vé</button>
            <button className="btn btn-danger" onClick={() => void handleConfirm('reject')} disabled={confirmBusy} aria-busy={confirmBusy}>
              {confirmBusy ? 'Đang từ chối…' : 'Xác nhận từ chối'}
            </button>
          </div>
        </Dialog>
      )}

      <Toasts items={toasts} />
    </div>
  );
}

export type { PassStatus };

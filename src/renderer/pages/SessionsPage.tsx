import { useCallback, useDeferredValue, useEffect, useMemo, useState, type JSX } from 'react';
import { Alert, Badge, Button, Dialog, EmptyState, Field, RetryPanel, SkeletonRows, Toasts, type ToastItem } from '../components/ui';
import { PaymentBlockedBanner } from '../components/PaymentBlockedBanner';
import { callApi } from '../lib/api';
import { allSessionPlates, lookupSessionPlate, rememberSessionPlate } from '../lib/api';
import { mockApi, mockSessionPlates } from '../lib/mockApi';
import { formatDateTime, formatVND, normalizePlate } from '../lib/format';
import { previewFee } from '../lib/fee';
import { useAuth } from '../store/auth';
import type { FeePreview, ParkingSession, ParkingZone, PaymentMethod, VehicleType, ZoneAvailability } from '../types';
import type { ReservationTodayRow } from '../../shared/types';
import { VietQrDialog } from '../components/VietQrDialog';
import { ReceiptK80, type ReceiptK80Data } from '../components/ReceiptK80';

type Tab = 'in' | 'out';
type Status = 'loading' | 'error' | 'ready';

let toastSeq = 100;

export function SessionsPage(): JSX.Element {
  const { perms, fullName } = useAuth();
  // FE-020 S4: staff mất `reservation` → ẩn ô mã giữ chỗ (check-in kèm mã
  // cần quyền reservation — BE-014). Admin/perms chưa tải → hiện như cũ.
  const canUseReservation = !perms || perms.reservation === 1;
  const [tab, setTab] = useState<Tab>('in');
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [zones, setZones] = useState<ParkingZone[]>([]);
  const [avail, setAvail] = useState<ZoneAvailability[]>([]);

  // check-in form
  const [plate, setPlate] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  // FE-034 H2: GỠ ô "Mã vé tháng" (dead field — backend check-in không đọc
  // pass_code, chỉ auto-link vé theo biển số). Vé tháng tự áp lúc check-in
  // và hiện trong phiếu xem trước; không gửi mã lên server nữa.
  // FE-016 P4: mã giữ chỗ R-… (optional) — truyền reservation_code cho backend
  // consume pending → completed; lỗi mã sai hiện inline từ server (inError).
  const [reservationCode, setReservationCode] = useState('');

  // FE-034 H4: quầy tra giữ chỗ hôm nay (`reservations:today`, BE-027) —
  // tìm theo mã/SĐT, nút "Dùng mã" điền vào form check-in, "Hủy" nhanh.
  const [todayRes, setTodayRes] = useState<ReservationTodayRow[]>([]);
  const [resStatus, setResStatus] = useState<'idle' | 'loading' | 'error' | 'ready'>('idle');
  const [resError, setResError] = useState('');
  const [resQuery, setResQuery] = useState('');
  const [resBusy, setResBusy] = useState(false);
  const [confirmCancelRes, setConfirmCancelRes] = useState<string | null>(null);

  // FE-048 (nối BE-041 `vehicles:transfer-owner`): sang tên chủ xe tại quầy.
  // Đặt ở tab Check-out — điểm staff xử lý xe (có lookup biển số + xe đang
  // đỗ sẵn; PassesPage chỉ giữ snapshot tên/SĐT trên vé, không phải hồ sơ
  // `vehicles` nên không đặt ở đó).
  const [transferOpen, setTransferOpen] = useState(false);
  const [tPlate, setTPlate] = useState('');
  const [tPhone, setTPhone] = useState('');
  const [tName, setTName] = useState('');
  const [tReason, setTReason] = useState('');
  const [tError, setTError] = useState<string | null>(null);
  const [tBusy, setTBusy] = useState(false);

  function openTransfer(): void {
    const preset = selected ? plateOf(selected.vehicle_id) : lookup.trim().toUpperCase();
    setTPlate(preset === '—' ? '' : preset);
    setTPhone('');
    setTName('');
    setTReason('');
    setTError(null);
    setTransferOpen(true);
  }

  async function handleTransfer(): Promise<void> {
    setTError(null);
    const plate = tPlate.trim().toUpperCase().replace(/\s+/g, '');
    if (plate.length < 4) {
      setTError('Biển số tối thiểu 4 ký tự. VD 51H-12345');
      return;
    }
    if (!/^0\d{9}$/.test(tPhone.trim())) {
      setTError('SĐT mới chưa đúng — VD 0901234567 (10 số, bắt đầu bằng 0).');
      return;
    }
    if (tReason.trim().length < 5) {
      setTError('Lý do tối thiểu 5 ký tự — ghi rõ để ca sau đối soát.');
      return;
    }
    if (tReason.trim().length > 200) {
      setTError('Lý do tối đa 200 ký tự.');
      return;
    }
    setTBusy(true);
    const payload = {
      plate,
      new_phone: tPhone.trim(),
      ...(tName.trim() ? { new_name: tName.trim() } : {}),
      reason: tReason.trim(),
    };
    const res = await callApi(
      (a) => a.transferVehicleOwner(payload),
      () => mockApi.transferVehicleOwner(payload),
    );
    setTBusy(false);
    if (!res.ok) {
      // Guard staff / biển lạ / validate BE → hiện thẳng message Việt.
      setTError(res.error ?? 'Chuyển chủ xe thất bại');
      return;
    }
    setTransferOpen(false);
    pushToast('success', `Đã chuyển chủ xe ${plate} sang SĐT ${tPhone.trim()}.`);
    void load();
  }

  const loadTodayRes = useCallback(async (query?: string) => {
    if (!canUseReservation) return;
    setResStatus('loading');
    const res = await callApi(
      (a) => a.todayReservations(query?.trim() ? query.trim() : undefined),
      () => mockApi.todayReservations(query?.trim() ? query.trim() : undefined),
    );
    if (!res.ok) {
      setResError(res.error ?? 'Không tải được giữ chỗ hôm nay');
      setResStatus('error');
      return;
    }
    setTodayRes(res.data ?? []);
    setResStatus('ready');
  }, [canUseReservation]);

  useEffect(() => { void loadTodayRes(); }, [loadTodayRes]);

  // FE-035 NEW-QA1 (nối BE-028 `reservations:cancel`): quầy hủy giữ chỗ hôm
  // nay qua kênh STAFF (guard staff + flag `reservation`, sweep + trả spot
  // về `available`) — KHÔNG dùng `customer:reserve-cancel` (mine-only theo
  // user_id NV nên luôn miss + toast "Không tìm thấy"). Backend trả message
  // Việt khi mã đã check-in (completed) — UI hiện thẳng `res.error`.
  async function handleCancelTodayRes(code: string): Promise<void> {
    setResBusy(true);
    const res = await callApi((a) => a.cancelTodayReservation(code), () => mockApi.cancelTodayReservation(code));
    setResBusy(false);
    setConfirmCancelRes(null);
    if (!res.ok) {
      pushToast('danger', res.error ?? 'Hủy giữ chỗ thất bại');
      return;
    }
    pushToast('success', `Đã hủy giữ chỗ ${code}`);
    void loadTodayRes(resQuery);
  }
  const [note, setNote] = useState('');
  const [inError, setInError] = useState<string | null>(null);
  const [dupPlate, setDupPlate] = useState<string | null>(null);
  const [inBusy, setInBusy] = useState(false);

  // check-out form
  const [lookup, setLookup] = useState('');
  const [found, setFound] = useState<ParkingSession[]>([]);
  const [selected, setSelected] = useState<ParkingSession | null>(null);
  const [discount, setDiscount] = useState('0');
  // FE-030 C4: lý do giảm giá — bắt buộc khi giảm >0 (đối soát ca).
  const [discountReason, setDiscountReason] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [outBusy, setOutBusy] = useState(false);
  const [outError, setOutError] = useState<string | null>(null);
  // FE-041 P1/P2 (nối BE-038): dialog QR VietQR + tiền khách đưa (cash) + receipt K80.
  const [tendered, setTendered] = useState('');
  const [qrOpen, setQrOpen] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptK80Data | null>(null);

  // A2: server fee receipt (sessions:preview-fee) — source of truth.
  // Local previewFee stays as instant fallback while this loads / on error.
  const [serverFee, setServerFee] = useState<FeePreview | null>(null);
  const [feeLoading, setFeeLoading] = useState(false);
  useEffect(() => {
    if (!selected) {
      setServerFee(null);
      setFeeLoading(false);
      return;
    }
    const ticket = selected.ticket_code;
    const disc = Number(discount) || 0;
    setFeeLoading(true);
    const t = window.setTimeout(() => {
      void callApi(
        (a) => a.previewFee(ticket, disc),
        () => mockApi.previewFee(ticket, disc),
      ).then((res) => {
        setFeeLoading(false);
        setServerFee(res.ok ? (res.data ?? null) : null);
      });
    }, 350);
    return () => window.clearTimeout(t);
  }, [selected, discount]);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((tone: ToastItem['tone'], text: string) => {
    const id = toastSeq++;
    setToasts((t) => [...t, { id, tone, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  // FE-030 C2 + FE-035 NEW-QA2: quy tắc tính phí render từ ParkingSettings
  // (admin đổi grace/threshold trong Cấu hình → copy tự khớp). Công thức
  // backend BE-027 H1: `phút <= grace → MIỄN PHÍ 0đ` (billedHours = 0) —
  // copy + preview local phải khớp server `sessions:preview-fee` (0đ khi
  // ≤grace), không tính 1 giờ như bản cũ.
  const [feeRules, setFeeRules] = useState<{ grace: number; threshold: number } | null>(null);
  const [lotName, setLotName] = useState('Bãi giữ xe');
  // FE-041 P1/P2: header hóa đơn + config VietQR (từ cùng 1 app-config:get).
  const [lotInfo, setLotInfo] = useState<{ address: string | null; phone: string | null; logo: string | null }>({ address: null, phone: null, logo: null });
  const [vietqr, setVietqr] = useState<{ enabled: boolean; bankName: string | null; bankAccount: string | null }>({ enabled: false, bankName: null, bankAccount: null });
  const feeRuleText = feeRules === null
    ? 'Theo quy tắc giá của bãi.'
    : `≤${feeRules.grace} phút miễn phí · từ ${feeRules.threshold} giờ trở lên: áp giá ngày.`;

  const [plates, setPlates] = useState<Record<number, string>>(mockSessionPlates());

  const plateOf = useCallback((vehicleId: number): string => {
    return plates[vehicleId] ?? lookupSessionPlate(vehicleId) ?? '—';
  }, [plates]);

  // Live clock for the fee preview (spec §d: elapsed ticks live; 30s cadence).
  const [nowIso, setNowIso] = useState(() => new Date().toISOString());
  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) setNowIso(new Date().toISOString());
    }, 30000);
    return () => window.clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    const [zRes, aRes, cRes] = await Promise.all([
      callApi((a) => a.listZones(), () => mockApi.listZones()),
      callApi((a) => a.zoneAvailability(), () => mockApi.zoneAvailability()),
      // FE-030 C2: copy quy tắc phí lấy từ settings — lỗi thì giữ fallback
      // chung chung, không chặn màn hình.
      callApi((a) => a.getAppConfig(), () => mockApi.getAppConfig()),
    ]);
    if (cRes.ok && cRes.data) {
      setFeeRules({ grace: cRes.data.fee_grace_minutes, threshold: cRes.data.fee_day_threshold_hours });
      if (cRes.data.lot_name.trim()) setLotName(cRes.data.lot_name.trim());
      // FE-041: header hóa đơn + VietQR (cache cũ thiếu keys → defaults).
      setLotInfo({ address: cRes.data.address ?? null, phone: cRes.data.phone ?? null, logo: cRes.data.logo_data_url ?? null });
      setVietqr({
        enabled: cRes.data.vietqr_enabled === true,
        bankName: cRes.data.bank_name ?? null,
        bankAccount: cRes.data.bank_account ?? null,
      });
    }
    if (!zRes.ok) {
      setError(zRes.error ?? 'Lỗi tải dữ liệu');
      setStatus('error');
      return;
    }
    setZones(zRes.data ?? []);
    setAvail(aRes.ok ? (aRes.data ?? []) : []);
    setPlates({ ...mockSessionPlates(), ...allSessionPlates() });
    setStatus('ready');
  }, []);

  useEffect(() => { void load(); }, [load]);

  const zoneOptions = useMemo(() => {
    return zones
      .filter((z) => z.is_active === 1 && (z.vehicle_type_allowed === vehicleType || z.vehicle_type_allowed === 'both'))
      .map((z) => {
        const av = avail.find((a) => a.zone_id === z.id);
        const free = av ? av.free_spots : z.capacity;
        return { zone: z, free, full: free <= 0 };
      });
  }, [zones, avail, vehicleType]);

  useEffect(() => {
    if (zoneId === null && zoneOptions.length > 0) setZoneId(zoneOptions[0].zone.id);
  }, [zoneOptions, zoneId]);

  const selectedZone = zones.find((z) => z.id === zoneId) ?? null;
  const fee = useMemo(() => {
    if (!selected || !selectedZone) return null;
    // FE-034 H1: truyền grace từ settings — đổi config là preview đổi theo.
    return previewFee(selected.check_in_at.replace(' ', 'T'), nowIso, selected.hourly_rate_applied, selected.daily_rate_applied, Number(discount) || 0, selected.monthly_pass_id !== null, feeRules?.grace ?? 30);
  }, [selected, selectedZone, discount, nowIso, feeRules]);
  // Screen-reader announcement is deferred so rapid discount typing
  // doesn't chatter (spec §d: announce total, debounced ~1s).
  const announcedTotal = useDeferredValue(fee?.total);

  const inValid = plate.trim().length >= 4 && zoneId !== null;

  async function handleCheckIn(): Promise<void> {
    setInError(null);
    setDupPlate(null);
    const normalized = normalizePlate(plate);
    if (normalized.length < 4) {
      setInError('Biển số tối thiểu 4 ký tự. VD 51H-12345');
      return;
    }
    if (zoneId === null) {
      setInError('Vui lòng chọn khu vực');
      return;
    }
    setInBusy(true);
    // FE-020 S4: staff mất `reservation` không gửi mã (ô đã ẩn — phòng state cũ).
    const resCode = canUseReservation ? reservationCode.trim().toUpperCase() : '';
    const res = await callApi(
      (a) => a.checkIn({
        license_plate: normalized,
        vehicle_type: vehicleType,
        zone_id: zoneId,
        owner_name: ownerName.trim() === '' ? undefined : ownerName.trim(),
        owner_phone: ownerPhone.trim() === '' ? undefined : ownerPhone.trim(),
        reservation_code: resCode === '' ? undefined : resCode,
      }),
      () => mockApi.checkIn({
        license_plate: normalized,
        vehicle_type: vehicleType,
        zone_id: zoneId,
        owner_name: ownerName.trim() === '' ? undefined : ownerName.trim(),
        owner_phone: ownerPhone.trim() === '' ? undefined : ownerPhone.trim(),
        reservation_code: resCode === '' ? undefined : resCode,
      }),
    );
    setInBusy(false);
    if (!res.ok) {
      const msg = res.error ?? 'Check-in thất bại';
      setInError(msg);
      // Spec §d: duplicate error must offer a shortcut into the Check-out tab.
      if (/đã check-in/i.test(msg)) setDupPlate(normalized);
      return;
    }
    setPlates((p) => ({ ...p, [res.data?.vehicle_id ?? 0]: normalized }));
    rememberSessionPlate(res.data?.vehicle_id ?? 0, normalized);
    pushToast('success', `Check-in ${normalized} — vé ${res.data?.ticket_code}`);
    setPlate('');
    setNote('');
    setOwnerName('');
    setOwnerPhone('');
    setReservationCode('');
    void load();
  }

  async function handleLookup(): Promise<void> {
    setOutError(null);
    setSelected(null);
    const res = await callApi((a) => a.findParked(lookup), () => mockApi.findParked(lookup));
    if (!res.ok) {
      setOutError(res.error ?? 'Tra cứu thất bại');
      return;
    }
    setFound(res.data ?? []);
    if ((res.data ?? []).length === 0) setOutError('Không tìm thấy xe đang đỗ');
  }

  // FE-041 P1 (nối BE-038): tổng chốt = serverFee (source of truth), fallback local.
  const checkoutTotal = serverFee?.total_fee ?? fee?.total ?? 0;
  const isFreeTicket = checkoutTotal <= 0;
  const canShowQr = payMethod === 'transfer' && vietqr.enabled && (serverFee?.qr_payload ?? null) !== null && !isFreeTicket;
  // Cash: tiền khách đưa rỗng = đúng số tiền; thiếu → chặn ở nút + handler.
  const tenderedN = tendered.trim() === '' ? null : Number(tendered.trim());
  const tenderedShort = payMethod === 'cash' && !isFreeTicket && tenderedN !== null && (!Number.isInteger(tenderedN) || tenderedN < checkoutTotal);

  // P1.2: transfer + đủ config → mở dialog QR (KHÔNG gọi checkOut ngay).
  function openQr(): void {
    if (Number(discount) > 0 && discountReason.trim() === '') {
      setOutError('Vui lòng nhập lý do giảm giá khi có giảm giá.');
      return;
    }
    if (!vietqr.enabled) {
      // P1.6: staff không deep-link sang Quản lý — chỉ text.
      setOutError('Chưa cấu hình tài khoản nhận — liên hệ quản lý.');
      return;
    }
    if (!serverFee?.qr_payload) {
      setOutError('Không tạo được mã QR — kiểm tra cấu hình VietQR hoặc thu kiểu chuyển khoản thường.');
      return;
    }
    setQrError(null);
    setQrOpen(true);
  }

  async function handleCheckOut(): Promise<void> {
    if (!selected) return;
    // FE-030 C4: giảm >0 phải có lý do để đối soát ca.
    if (Number(discount) > 0 && discountReason.trim() === '') {
      setOutError('Vui lòng nhập lý do giảm giá khi có giảm giá.');
      return;
    }
    // P2.3: cash — validate tiền khách đưa trước khi gọi IPC.
    let given: number | undefined;
    if (payMethod === 'cash' && !isFreeTicket && tendered.trim() !== '') {
      if (!/^\d+$/.test(tendered.trim())) {
        setOutError('Tiền khách đưa phải là số nguyên ≥ 0.');
        return;
      }
      given = Number(tendered.trim());
      if (given < checkoutTotal) {
        setOutError(`Tiền khách đưa thiếu ${formatVND(checkoutTotal - given)}.`);
        return;
      }
    }
    const fromQr = qrOpen;
    if (fromQr) setQrBusy(true);
    else {
      setOutBusy(true);
      setOutError(null);
    }
    const payload = {
      ticket_code: selected.ticket_code,
      discount_amount: Number(discount) || 0,
      discount_reason: discountReason.trim() || undefined,
      payment_method: payMethod,
      ...(given !== undefined ? { amount_given: given } : {}),
    };
    const res = await callApi(
      (a) => a.checkOut(payload),
      () => mockApi.checkOut(payload),
    );
    setOutBusy(false);
    setQrBusy(false);
    if (!res.ok || !res.data) {
      const msg = res.error ?? 'Check-out thất bại';
      if (fromQr) {
        // P1.6: fail sau khi khách đã chuyển → KHÔNG thu lại, bấm lại nút hoàn tất (retry idempotent).
        setQrError(`Đã nhận tiền khách nhưng chưa ghi được vé — KHÔNG thu lại. Bấm lại “Đã nhận tiền — hoàn tất”. (${msg})`);
      } else {
        setOutError(msg);
      }
      return;
    }
    const r = res.data;
    const minutes = serverFee?.minutes ?? fee?.minutes ?? 0;
    const feeLines = serverFee
      ? serverFee.uses_monthly_pass
        ? []
        : serverFee.applied_daily_rate
          ? [{ label: `Qua đêm / ≥12 giờ — áp giá ngày${serverFee.day_count > 1 ? ` × ${serverFee.day_count} ngày` : ''}`, amount: serverFee.gross_fee }]
          : [{ label: `${serverFee.billed_hours} giờ × ${formatVND(serverFee.hourly_rate)}`, amount: serverFee.gross_fee }]
      : (fee?.lines.map((l) => ({ label: l.label, amount: l.amount })) ?? []);
    setReceipt({
      lotName,
      address: lotInfo.address,
      phone: lotInfo.phone,
      logoUrl: lotInfo.logo,
      ticketCode: r.session.ticket_code,
      plate: plateOf(selected.vehicle_id),
      checkInAt: serverFee?.check_in_at ?? selected.check_in_at,
      checkOutAt: r.session.check_out_at,
      durationLabel: minutes >= 60 ? `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút` : `${minutes} phút`,
      feeLines,
      discountAmount: r.session.discount_amount,
      discountReason: r.session.discount_reason ?? null,
      total: r.amount,
      paymentMethod: r.paymentMethod,
      tendered: r.tendered,
      change: r.change,
      cashier: fullName || '—',
      paidAt: r.session.check_out_at,
      usesMonthlyPass: serverFee?.uses_monthly_pass ?? selected.monthly_pass_id !== null,
    });
    setQrOpen(false);
    setQrError(null);
    // P1.4 copy chốt — transfer giữ nguyên văn.
    pushToast('success', payMethod === 'transfer'
      ? `Đã thu ${formatVND(r.amount)} chuyển khoản — vé ${selected.ticket_code}`
      : `Đã thu ${formatVND(r.amount)} — vé ${selected.ticket_code}`);
    setSelected(null);
    setFound([]);
    setLookup('');
    setTendered('');
    void load();
  }

  if (status === 'loading') return <div className="card" aria-busy="true" aria-label="Đang tải"><SkeletonRows rows={6} /></div>;
  if (status === 'error') return <div className="card"><RetryPanel message={error} onRetry={() => void load()} /></div>;

  return (
    <div>
      {/* FE-049 (nối BE-045 money-gate): banner đỏ khi đẩy payments tạm giữ —
          đặt đỉnh màn Thu phí (cả 2 tab check-in/out đều thu tiền/duyệt vé). */}
      <PaymentBlockedBanner />
      <div className="tabs" role="tablist" aria-label="Check-in / Check-out">
        <button className="tab" role="tab" aria-selected={tab === 'in'} onClick={() => setTab('in')}>Check-in</button>
        <button className="tab" role="tab" aria-selected={tab === 'out'} onClick={() => setTab('out')}>Check-out</button>
      </div>

      {tab === 'in' ? (
        <>
        <div className="two-col">
          <div className="card" role="tabpanel" aria-label="Form check-in">
            {inError && (
              <div style={{ marginBottom: 12 }}>
                <Alert tone="danger">
                  {inError}
                  {dupPlate !== null && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => { setTab('out'); setLookup(dupPlate); setDupPlate(null); }}
                      >
                        Chuyển sang Check-out
                      </button>
                    </>
                  )}
                </Alert>
              </div>
            )}
            <Field label="Biển số xe *" mono value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} placeholder="VD 51H-12345" autoComplete="off" hint="Tự viết hoa. VD 51H-12345" />
            <div className="field">
              <label id="ci-vt">Loại xe *</label>
              <div className="seg" role="group" aria-labelledby="ci-vt">
                <button type="button" aria-pressed={vehicleType === 'car'} onClick={() => setVehicleType('car')}>Ô tô</button>
                <button type="button" aria-pressed={vehicleType === 'motorbike'} onClick={() => setVehicleType('motorbike')}>Xe máy</button>
              </div>
            </div>
            <div className="field">
              <label htmlFor="ci-zone">Khu vực *</label>
              <select id="ci-zone" className="select" value={zoneId ?? ''} onChange={(e) => setZoneId(Number(e.target.value))}>
                {zoneOptions.map(({ zone, free, full }) => (
                  <option key={zone.id} value={zone.id} disabled={full}>
                    {zone.name} — còn {free}{full ? ' (ĐẦY)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <Field label="Tên chủ xe (tùy chọn)" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="Nguyễn Văn An" autoComplete="off" hint="Lưu cùng hồ sơ xe — để trống nếu khách vãng lai" />
            <Field label="SĐT chủ xe (tùy chọn)" inputMode="tel" value={ownerPhone} onChange={(e) => setOwnerPhone(e.target.value)} placeholder="0901234567" autoComplete="off" />
            {/* FE-034 H2: vé tháng tự áp theo biển số — không cần nhập mã. */}
            <p className="field-hint" style={{ margin: '0 0 12px' }}>Xe có vé tháng còn hiệu lực được tự áp lúc check-in — không cần nhập mã vé.</p>
            {canUseReservation ? (
              <Field label="Mã đặt chỗ (nếu có)" mono value={reservationCode} onChange={(e) => setReservationCode(e.target.value.toUpperCase())} placeholder="R-20261024-0001" autoComplete="off" hint="Khách đã giữ chỗ trước — nhập mã R-… để dùng đúng ô giữ" />
            ) : (
              <Alert tone="warning">Tài khoản của bạn không có quyền Xác nhận đặt chỗ — liên hệ quản lý.</Alert>
            )}
            <div className="field">
              <label htmlFor="ci-note">Ghi chú</label>
              <textarea id="ci-note" className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            {/* FE-030 C5: điều kiện bật nút qua aria-describedby (title trên nút
                disabled không ổn định với keyboard/SR). */}
            <span id="ci-ready-hint" className="field-hint">Nút bật khi đã nhập biển số (≥4 ký tự) và chọn khu vực.</span>
            <Button block onClick={() => void handleCheckIn()} disabled={!inValid || inBusy} aria-disabled={!inValid} title={!inValid ? 'Nhập biển số và chọn khu vực trước' : undefined} aria-describedby="ci-ready-hint" aria-busy={inBusy}>
              {inBusy ? 'Đang check-in…' : 'Check-in'}
            </Button>
          </div>
          <div>
            <div className="receipt" aria-label="Phiếu check-in xem trước">
              <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Phiếu vào — xem trước</h3>
              <div className="row"><span>Khu vực</span><strong>{selectedZone?.name ?? '—'}</strong></div>
              <div className="row"><span>Giờ vào (tự động)</span><span className="mono">{formatDateTime(nowIso)}</span></div>
              <div className="row"><span>Giá giờ / ngày</span><span className="mono">{selectedZone ? `${formatVND(selectedZone.price_per_hour)} / ${formatVND(selectedZone.price_per_day)}` : '—'}</span></div>
              <div className="row"><span>Quy tắc tính phí</span><span style={{ fontSize: 12 }}>{feeRuleText}</span></div>
            </div>
          </div>
        </div>
      {canUseReservation && (
        <div className="card" style={{ marginTop: 16 }} aria-label="Giữ chỗ hôm nay">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Giữ chỗ hôm nay</h3>
            <span style={{ flex: 1 }} />
            <input
              className="input input-mono"
              style={{ maxWidth: 260 }}
              value={resQuery}
              onChange={(e) => setResQuery(e.target.value.toUpperCase())}
              onKeyDown={(e) => { if (e.key === 'Enter') void loadTodayRes(resQuery); }}
              placeholder="Tìm mã / SĐT / biển số…"
              aria-label="Tìm giữ chỗ hôm nay"
              autoComplete="off"
            />
            <Button variant="neutral" onClick={() => void loadTodayRes(resQuery)}>Tìm</Button>
          </div>
          {resStatus === 'loading' && <SkeletonRows rows={3} />}
          {resStatus === 'error' && <RetryPanel message={resError} onRetry={() => void loadTodayRes(resQuery)} />}
          {resStatus === 'ready' && todayRes.length === 0 && (
            <EmptyState title="Không có giữ chỗ nào" hint="Thử từ khóa khác, hoặc khách chưa đặt giữ chỗ hôm nay." />
          )}
          {resStatus === 'ready' && todayRes.length > 0 && (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {todayRes.map((r) => (
                <li key={r.code} style={{ padding: '8px 0', borderBottom: '1px solid var(--color-border)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="mono"><strong>{r.code}</strong></span>
                  <span className="mono" style={{ fontSize: 12 }}>{r.license_plate}</span>
                  <span className="mono" style={{ fontSize: 12 }}>{r.customer_phone}</span>
                  <span style={{ fontSize: 12 }}>{r.zone_name ?? `Khu ${r.zone_id}`} · {r.start_time}–{r.end_time}</span>
                  <Badge tone={r.status === 'pending' ? 'warning' : r.status === 'completed' ? 'success' : 'muted'}>
                    {r.status === 'pending' ? 'Đang giữ' : r.status === 'completed' ? 'Đã dùng' : r.status === 'expired' ? 'Hết hạn' : 'Đã hủy'}
                  </Badge>
                  <span style={{ flex: 1 }} />
                  {r.status === 'pending' && (
                    <>
                      <button className="btn btn-neutral btn-sm" onClick={() => { setReservationCode(r.code); pushToast('success', `Đã điền mã ${r.code} — kiểm tra biển số rồi bấm Check-in.`); }}>Dùng mã</button>
                      <button className="btn btn-ghost btn-sm" disabled={resBusy} onClick={() => setConfirmCancelRes(r.code)}>Hủy</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {confirmCancelRes !== null && (
        <Dialog title={`Hủy giữ chỗ ${confirmCancelRes}?`} onClose={() => setConfirmCancelRes(null)} label="Xác nhận hủy giữ chỗ">
          <p style={{ fontSize: 14, margin: '0 0 12px' }}>Chỗ giữ sẽ được trả về bãi. Khách cần đặt lại từ đầu.</p>
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setConfirmCancelRes(null)}>Giữ lại</button>
            <button className="btn btn-danger" disabled={resBusy} onClick={() => void handleCancelTodayRes(confirmCancelRes)}>
              {resBusy ? 'Đang hủy…' : 'Xác nhận hủy'}
            </button>
          </div>
        </Dialog>
      )}
        </>
      ) : (
        <div className="two-col">
          <div className="card" role="tabpanel" aria-label="Form check-out">
            {outError && <div style={{ marginBottom: 12 }}><Alert tone="danger">{outError}</Alert></div>}
            <div className="field">
              <label htmlFor="co-lookup">Biển số hoặc mã vé *</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input id="co-lookup" className="input input-mono" value={lookup} onChange={(e) => setLookup(e.target.value.toUpperCase())} placeholder="51H-12345 hoặc T-2026…" autoComplete="off" />
                <Button variant="neutral" onClick={() => void handleLookup()}>Tìm</Button>
              </div>
            </div>
            {/* FE-048: sang tên chủ xe — prefill biển số xe đang chọn/đang tra. */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '0 0 12px' }}>
              <button className="btn btn-ghost btn-sm" onClick={openTransfer} aria-label="Chuyển chủ xe (sang tên chủ xe)">
                Chuyển chủ xe
              </button>
            </div>
            {found.length > 0 && !selected && (
              <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
                {found.map((s) => (
                  <li key={s.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--color-border)', display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="mono"><strong>{plateOf(s.vehicle_id)}</strong></span>
                    <span className="mono" style={{ fontSize: 12 }}>{s.ticket_code}</span>
                    <span style={{ flex: 1 }} />
                    <button className="btn btn-neutral btn-sm" onClick={() => setSelected(s)}>Chọn</button>
                  </li>
                ))}
              </ul>
            )}
            {found.length === 0 && lookup === '' && (
              <EmptyState title="Chưa tra cứu" hint="Nhập biển số hoặc mã vé để tính phí và thu tiền." />
            )}
            {selected && (
              <>
                <div style={{ marginBottom: 12 }}>
                  <Badge tone="primary">{selected ? plateOf(selected.vehicle_id) : '—'}</Badge>{' '}
                  <span className="mono" style={{ fontSize: 12 }}>vào {formatDateTime(selected.check_in_at)}</span>
                </div>
                <Field label="Giảm giá (VND)" inputMode="numeric" value={discount} onChange={(e) => setDiscount(e.target.value)} />
                {/* FE-030 C4: bắt buộc khi giảm >0 — validate ở handleCheckOut. */}
                <Field
                  label={`Lý do giảm giá${Number(discount) > 0 ? ' *' : ''}`}
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="VD: Khách quen, xe quay đầu trong 5 phút"
                  hint={Number(discount) > 0 ? 'Bắt buộc khi có giảm giá — dùng để đối soát ca.' : 'Để trống nếu không giảm giá.'}
                />
                <div className="field">
                  <label htmlFor="co-pay">Phương thức thanh toán</label>
                  <select id="co-pay" className="select" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
                    <option value="cash">Tiền mặt</option>
                    <option value="transfer">Chuyển khoản</option>
                    <option value="card">Thẻ</option>
                    <option value="e_wallet">Ví điện tử</option>
                  </select>
                </div>
                {/* FE-041 P2.3: tiền khách đưa — chỉ cash + tổng > 0. */}
                {payMethod === 'cash' && !isFreeTicket && (
                  <div className="field">
                    <label htmlFor="co-tendered">Tiền khách đưa (VND)</label>
                    <input
                      id="co-tendered" className="input mono" inputMode="numeric" autoComplete="off"
                      placeholder="Để trống = đúng số tiền" value={tendered}
                      onChange={(e) => setTendered(e.target.value)} aria-invalid={tenderedShort}
                    />
                    {tenderedShort ? (
                      <span className="field-error">Tiền khách đưa thiếu {formatVND(checkoutTotal - (tenderedN ?? 0))}.</span>
                    ) : (
                      <span className="field-hint" aria-live="polite">
                        {tenderedN === null
                          ? 'Để trống = đúng số tiền.'
                          : `Tiền thối: ${formatVND(tenderedN - checkoutTotal)}`}
                      </span>
                    )}
                  </div>
                )}
                {/* FE-041 P1.4/P1.5/P1.6 copy + cảnh báo số tiền lớn. */}
                {payMethod === 'transfer' && !vietqr.enabled && (
                  <p className="field-hint" style={{ margin: '0 0 12px' }}>Chưa cấu hình tài khoản nhận — liên hệ quản lý.</p>
                )}
                {payMethod === 'transfer' && isFreeTicket && (
                  <p className="field-hint" style={{ margin: '0 0 12px' }}>Vé được miễn phí — không cần chuyển khoản.</p>
                )}
                {checkoutTotal > 99999999 && (
                  <div style={{ marginBottom: 12 }}>
                    <Alert tone="warning">Số tiền lớn — kiểm tra lại trước khi hiện QR.</Alert>
                  </div>
                )}
                <Button
                  block
                  onClick={() => void (canShowQr ? openQr() : handleCheckOut())}
                  disabled={outBusy || tenderedShort}
                  aria-busy={outBusy}
                >
                  {outBusy
                    ? 'Đang thu phí…'
                    : isFreeTicket && payMethod === 'transfer'
                      ? 'Hoàn tất miễn phí'
                      : canShowQr
                        ? 'Hiện QR thu tiền'
                        : 'Thu phí & Check-out'}
                </Button>
              </>
            )}
          </div>
          <div>
            <div className="receipt" aria-label="Xem trước phí">
              <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Hóa đơn — xem trước phí</h3>
              {!selected || (!serverFee && !fee) ? (
                <p style={{ fontSize: 14, color: 'var(--color-text-60)' }}>Chọn xe để xem chi tiết phí trước khi thu.</p>
              ) : serverFee ? (
                <>
                  <div className="row"><span>Mã vé</span><span className="mono">{serverFee.ticket_code}</span></div>
                  {serverFee.uses_monthly_pass ? (
                    <>
                      <div className="row"><span>Vé tháng còn hiệu lực{serverFee.pass_code ? ` (${serverFee.pass_code})` : ''}</span><span className="mono">{formatVND(0)}</span></div>
                      {/* FE-035 NEW-QA3 (entry-rule M1 BE-027): vé còn hạn lúc vào → miễn cả lượt kể cả hết hạn lúc ra. */}
                      <p style={{ fontSize: 12, color: 'var(--color-text-60)', margin: '4px 0 0' }}>Miễn cả lượt theo vé còn hạn lúc vào (dù hết hạn lúc ra). Vé bị hủy/khóa thì thu như thường.</p>
                    </>
                  ) : serverFee.applied_daily_rate ? (
                    <div className="row"><span>Qua đêm / ≥12 giờ — áp giá ngày{serverFee.day_count > 1 ? ` × ${serverFee.day_count} ngày` : ''}</span><span className="mono">{formatVND(serverFee.gross_fee)}</span></div>
                  ) : (
                    <div className="row"><span>{serverFee.billed_hours} giờ × {formatVND(serverFee.hourly_rate)}</span><span className="mono">{formatVND(serverFee.gross_fee)}</span></div>
                  )}
                  {serverFee.discount_amount > 0 && (
                    <div className="row"><span>Giảm giá</span><span className="mono">−{formatVND(serverFee.discount_amount)}</span></div>
                  )}
                  <div className="row" style={{ borderTop: '1px dashed var(--color-border-strong)', marginTop: 8, paddingTop: 12 }}>
                    <span><strong>Tổng thu</strong></span>
                    <span className="total">{formatVND(serverFee.total_fee)}</span>
                  </div>
                  <div className="row"><span>Thời gian đỗ</span><span className="mono">{serverFee.minutes >= 60 ? `${Math.floor(serverFee.minutes / 60)} giờ ${serverFee.minutes % 60} phút` : `${serverFee.minutes} phút`}</span></div>
                  <span className="sr-only" aria-live="polite" aria-atomic="true">
                    {`Tổng phí ${formatVND(serverFee.total_fee)}`}
                  </span>
                </>
              ) : (
                <>
                  <p style={{ fontSize: 12, color: 'var(--color-text-60)', margin: '0 0 8px' }}>
                    {feeLoading ? 'Đang tải giá từ máy chủ… (hiển thị tạm tính)' : 'Không tải được giá máy chủ — hiển thị tạm tính'}
                  </p>
                  {fee && (
                    <>
                      {fee.lines.map((l, i) => (
                        <div className="row" key={i}><span>{l.label}</span><span className="mono">{formatVND(l.amount)}</span></div>
                      ))}
                      {/* FE-035 NEW-QA3: local preview vé tháng cũng giải thích entry-rule M1 (khớp server). */}
                      {selected?.monthly_pass_id !== null && (
                        <p style={{ fontSize: 12, color: 'var(--color-text-60)', margin: '4px 0 0' }}>Miễn cả lượt theo vé còn hạn lúc vào (dù hết hạn lúc ra). Vé bị hủy/khóa thì thu như thường.</p>
                      )}
                      {(Number(discount) || 0) > 0 && (
                        <div className="row"><span>Giảm giá</span><span className="mono">−{formatVND(Number(discount))}</span></div>
                      )}
                      <div className="row" style={{ borderTop: '1px dashed var(--color-border-strong)', marginTop: 8, paddingTop: 12 }}>
                        <span><strong>Tổng thu (tạm tính)</strong></span>
                        <span className="total">{formatVND(fee.total)}</span>
                      </div>
                      <div className="row"><span>Thời gian đỗ</span><span className="mono">{fee.minutes >= 60 ? `${Math.floor(fee.minutes / 60)} giờ ${fee.minutes % 60} phút` : `${fee.minutes} phút`}</span></div>
                      <span className="sr-only" aria-live="polite" aria-atomic="true">
                        {announcedTotal !== undefined ? `Tổng phí tạm tính ${formatVND(announcedTotal)}` : ''}
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* FE-041 P1.3: dialog QR — "Đã nhận tiền" mới checkOut; "Quay lại" giữ state. */}
      {qrOpen && selected && serverFee && (
        <VietQrDialog
          total={serverFee.total_fee}
          ticketCode={selected.ticket_code}
          qrPayload={serverFee.qr_payload}
          bankName={vietqr.bankName}
          bankAccount={vietqr.bankAccount}
          busy={qrBusy}
          error={qrError}
          onBack={() => { if (!qrBusy) { setQrOpen(false); setQrError(null); } }}
          onDone={() => void handleCheckOut()}
        />
      )}

      {receipt && (
        <Dialog title="Thu phí thành công" onClose={() => setReceipt(null)} label="Hóa đơn">
          <ReceiptK80 data={receipt} />
          <div className="dialog-foot no-print">
            <button className="btn btn-neutral" onClick={() => setReceipt(null)}>Đóng</button>
            <Button onClick={() => window.print()}>In vé</Button>
          </div>
        </Dialog>
      )}

      {/* FE-048 (nối BE-041): dialog sang tên chủ xe — đủ 4 states qua
          inline Alert (error) + empty hint khi chưa có xe nào (prefill rỗng). */}
      {transferOpen && (
        <Dialog title="Chuyển chủ xe" onClose={() => setTransferOpen(false)} label="Chuyển chủ xe sang tên chủ mới">
          <p style={{ fontSize: 14, margin: '0 0 12px', color: 'var(--color-text-60)' }}>
            Đổi SĐT/tên chủ sở hữu của xe (áp dụng cho lần gửi sau). Không đổi luật check-in/duyệt vé.
          </p>
          {tError && <div style={{ marginBottom: 12 }}><Alert tone="danger">{tError}</Alert></div>}
          <Field label="Biển số *" mono value={tPlate} onChange={(e) => setTPlate(e.target.value.toUpperCase())} placeholder="VD 51H-12345" autoComplete="off" hint="Xe đã có hồ sơ trong bãi." />
          <Field label="SĐT chủ mới *" inputMode="tel" value={tPhone} onChange={(e) => setTPhone(e.target.value)} placeholder="0901234567" hint="10 số, bắt đầu bằng 0." autoComplete="off" />
          <Field label="Tên chủ mới (tùy chọn)" value={tName} onChange={(e) => setTName(e.target.value)} placeholder="Nguyễn Văn An" hint="Để trống = giữ tên cũ." autoComplete="off" />
          <Field label="Lý do *" value={tReason} onChange={(e) => setTReason(e.target.value)} placeholder="VD: Xe đã bán cho chủ mới" hint="Tối thiểu 5 ký tự — lưu để ca sau đối soát." />
          <div className="dialog-foot">
            <button className="btn btn-neutral" onClick={() => setTransferOpen(false)}>Hủy</button>
            <Button onClick={() => void handleTransfer()} disabled={tBusy} aria-busy={tBusy}>
              {tBusy ? 'Đang chuyển…' : 'Xác nhận chuyển'}
            </Button>
          </div>
        </Dialog>
      )}

      <Toasts items={toasts} />
    </div>
  );
}

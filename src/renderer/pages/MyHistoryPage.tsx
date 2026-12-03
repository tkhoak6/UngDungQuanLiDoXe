import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { Printer } from 'lucide-react';
import { Button, EmptyState, RetryPanel, SkeletonRows, Alert } from '../components/ui';
import { TicketQrDialog } from '../components/TicketQrDialog';
import { ReceiptK80, type ReceiptK80Data } from '../components/ReceiptK80';
import { useAuth } from '../store/auth';
import { callApi } from '../lib/api';
import { mockApi } from '../lib/mockApi';
import { formatDateTime, formatVND, normalizePlate, todayLocal } from '../lib/format';
import type { CustomerSessionRow, PaymentMethod } from '../types';

type Status = 'loading' | 'error' | 'ready';
type Range = 'today' | '7d' | '30d' | 'custom';
type PerPage = 20 | 50 | 100;

const PAYMENT_LABEL: Record<string, string> = {
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản',
  card: 'Thẻ',
  e_wallet: 'Ví điện tử',
};

function shiftDays(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + days);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function MyHistoryPage(): JSX.Element {
  const { logout } = useAuth();
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [rows, setRows] = useState<CustomerSessionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [totalSpent, setTotalSpent] = useState(0);
  const [range, setRange] = useState<Range>('30d');
  const [from, setFrom] = useState(() => shiftDays(todayLocal(), -29));
  const [to, setTo] = useState(() => todayLocal());
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<PerPage>(20);
  // FE-037 RV04-07-view: mã vé đang mở dialog QR (null = đóng).
  const [qrCode, setQrCode] = useState<string | null>(null);
  // FE-041 P2.4: "In lại" hóa đơn K80 — row đang in (null = chưa in).
  const [reprintRow, setReprintRow] = useState<CustomerSessionRow | null>(null);
  const [lot, setLot] = useState<{ name: string; address: string | null; phone: string | null; logo: string | null }>({
    name: 'Bãi giữ xe', address: null, phone: null, logo: null,
  });
  const searchTimer = useRef<number | null>(null);

  // Search debounce 400ms (reuse activity-log pattern) + reset về trang 1.
  useEffect(() => {
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      setDebounced(search);
      setPage(1);
    }, 400);
    return (): void => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    };
  }, [search]);

  function applyRange(r: Range): void {
    setRange(r);
    const today = todayLocal();
    if (r === 'today') {
      setFrom(today);
      setTo(today);
    } else if (r === '7d') {
      setFrom(shiftDays(today, -6));
      setTo(today);
    } else if (r === '30d') {
      setFrom(shiftDays(today, -29));
      setTo(today);
    }
    setPage(1);
  }

  const load = useCallback(async (): Promise<void> => {
    // FE-037 RV04-14-UI: chặn from>to ở UI (không gọi backend, hiện banner).
    if (from && to && from > to) {
      setRows([]);
      setTotal(0);
      setTotalSpent(0);
      setStatus('ready');
      return;
    }
    setStatus('loading');
    setForbidden(false);
    const res = await callApi(
      (a) => a.customerSessions({
        from: from || undefined,
        to: to || undefined,
        search: normalizePlate(debounced) || undefined,
        limit: perPage,
        offset: (page - 1) * perPage,
      }),
      () => mockApi.customerSessions({
        from: from || undefined,
        to: to || undefined,
        search: normalizePlate(debounced) || undefined,
        limit: perPage,
        offset: (page - 1) * perPage,
      }),
    );
    if (!res.ok) {
      if (/quyền|forbidden|đăng nhập|liên kết/i.test(res.error ?? '')) setForbidden(true);
      setError(res.error ?? 'Không tải được lịch sử');
      setStatus('error');
      return;
    }
    setRows(res.data?.rows ?? []);
    setTotal(res.data?.total ?? 0);
    setTotalSpent(res.data?.total_spent ?? 0);
    setStatus('ready');
  }, [from, to, debounced, perPage, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // FE-041 P2.4: header hóa đơn cho "In lại" — best-effort, lỗi thì giữ mặc định.
  useEffect(() => {
    void callApi((a) => a.getAppConfig(), () => mockApi.getAppConfig()).then((res) => {
      if (res.ok && res.data) {
        setLot({
          name: res.data.lot_name || 'Bãi giữ xe',
          address: res.data.address ?? null,
          phone: res.data.phone ?? null,
          logo: res.data.logo_data_url ?? null,
        });
      }
    });
  }, []);

  // FE-041 P2.4: bấm "In lại" → render hidden .print-area K80 → in ngay.
  useEffect(() => {
    if (reprintRow === null) return;
    const t = window.setTimeout(() => window.print(), 60);
    return () => window.clearTimeout(t);
  }, [reprintRow]);

  function reprintData(r: CustomerSessionRow): ReceiptK80Data {
    const inMs = new Date(r.check_in_at.replace(' ', 'T')).getTime();
    const outMs = r.check_out_at ? new Date(r.check_out_at.replace(' ', 'T')).getTime() : NaN;
    const mins = Number.isFinite(inMs) && Number.isFinite(outMs) ? Math.max(0, Math.round((outMs - inMs) / 60000)) : 0;
    const monthly = r.is_monthly === 1;
    const total = monthly ? 0 : (r.total_fee ?? 0);
    return {
      lotName: lot.name,
      address: lot.address,
      phone: lot.phone,
      logoUrl: lot.logo,
      ticketCode: r.ticket_code,
      plate: r.license_plate,
      checkInAt: r.check_in_at,
      checkOutAt: r.check_out_at,
      durationLabel: mins >= 60 ? `${Math.floor(mins / 60)} giờ ${mins % 60} phút` : `${mins} phút`,
      // Lịch sử không lưu chi tiết phí từng dòng — in 1 dòng tổng (hóa đơn cũ
      // không có tiền đưa/thối → "—" theo spec P2.4).
      feeLines: monthly ? [] : [{ label: `Giữ xe${r.zone_code ? ` — Khu ${r.zone_code}` : ''}`, amount: total }],
      discountAmount: 0,
      discountReason: null,
      total,
      paymentMethod: (r.payment_method ?? 'cash') as PaymentMethod,
      tendered: null,
      change: null,
      cashier: '—',
      paidAt: r.check_out_at,
      usesMonthlyPass: monthly,
    };
  }

  const hasFilter = debounced.trim() !== '' || range !== '30d';
  // FE-037 RV04-14-UI: from>to chặn ở UI (load() early-return + banner).
  const rangeInvalid = Boolean(from && to && from > to);
  const daySpan = (() => {
    if (!from || !to) return 0;
    return Math.max(0, Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86400000) + 1);
  })();
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const safePage = Math.min(page, totalPages);
  const rangeFrom = total === 0 ? 0 : (safePage - 1) * perPage + 1;
  const rangeTo = Math.min(safePage * perPage, total);
  // FE-037 RV04-14-UI: xe đang đỗ = dòng chưa check-out (chưa tính tiền) —
  // best-effort trên trang hiện tại (server total đếm mọi status).
  const parkedCount = rows.filter((r) => r.check_out_at === null).length;

  return (
    <div>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Khoảng ngày">
          {([['today', 'Hôm nay'], ['7d', '7 ngày'], ['30d', '30 ngày'], ['custom', 'Tùy chọn']] as Array<[Range, string]>).map(([r, label]) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => applyRange(r)}>{label}</button>
          ))}
        </div>
        {range === 'custom' && (
          <>
            <input
              className="input"
              style={{ width: 150 }}
              type="date"
              aria-label="Từ ngày (dd/mm/yyyy)"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
            />
            <input
              className="input"
              style={{ width: 150 }}
              type="date"
              aria-label="Đến ngày (dd/mm/yyyy)"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
            />
          </>
        )}
        <span role="search">
          <input
            id="global-search"
            className="input input-mono search-input"
            type="search"
            aria-label="Tìm mã vé, biển số"
            placeholder="Tìm mã vé, biển số…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </span>
      </div>

      {daySpan > 90 && (
        <div className="alert alert-warning" role="status" style={{ marginBottom: 12 }}>
          Khoảng &gt;90 ngày — thu hẹp để xem đủ (tối đa 100 dòng/trang).
        </div>
      )}

      {/* FE-037 RV04-14-UI: from>to báo lỗi inline, không trả 0 dòng im lặng. */}
      {rangeInvalid && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="danger">Ngày bắt đầu phải ≤ ngày kết thúc — chỉnh lại khoảng ngày.</Alert>
        </div>
      )}

      {status === 'loading' && (
        <div className="card" aria-busy="true" aria-label="Đang tải lịch sử"><SkeletonRows rows={8} /></div>
      )}
      {status === 'error' && (
        <div className="card">
          {forbidden ? (
            <>
              <div className="alert alert-danger" role="alert">
                {error || 'Phiên của bạn không còn quyền — đăng nhập lại.'}
              </div>
              <div style={{ marginTop: 12 }}>
                <Button variant="neutral" onClick={logout}>Đăng xuất & đăng nhập lại</Button>
              </div>
            </>
          ) : (
            <RetryPanel message={error} onRetry={() => void load()} />
          )}
        </div>
      )}
      {status === 'ready' && !rangeInvalid && total === 0 && (
        <div className="card">
          {hasFilter ? (
            <EmptyState
              title="Không tìm thấy lượt gửi"
              hint="Thử từ khóa hoặc khoảng ngày khác."
              action={(
                <Button
                  variant="neutral"
                  onClick={() => {
                    setSearch('');
                    applyRange('30d');
                  }}
                >
                  Xóa bộ lọc
                </Button>
              )}
            />
          ) : (
            <EmptyState
              title="Chưa có lượt gửi nào trong khoảng này"
              hint="Xe của bạn sẽ hiện ở đây sau lần gửi đầu tiên tại quầy."
              action={<Button variant="neutral" onClick={() => applyRange('30d')}>Mở rộng khoảng ngày</Button>}
            />
          )}
        </div>
      )}
      {status === 'ready' && !rangeInvalid && total > 0 && (
        <>
          <div className="table-wrap">
            <table className="grid">
              <caption className="sr-only">Lịch sử gửi xe của tôi — {total} lượt</caption>
              <thead>
                <tr>
                  <th scope="col">Thời gian</th>
                  <th scope="col">Mã vé</th>
                  <th scope="col">Biển số</th>
                  <th scope="col">Khu</th>
                  <th scope="col">Tiền</th>
                  <th scope="col"><span className="sr-only">Mã QR</span></th>
                  <th scope="col"><span className="sr-only">In lại</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.ticket_code}>
                    <td className="mono" style={{ fontSize: 12 }}>{formatDateTime(r.check_in_at)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{r.ticket_code}</td>
                    <td className="mono" style={{ fontSize: 14, textTransform: 'uppercase' }}>{r.license_plate}</td>
                    <td>{r.zone_code ? `Khu ${r.zone_code}` : '—'}</td>
                    <td
                      className="mono"
                      title={r.payment_method ? `Đã thu: ${PAYMENT_LABEL[r.payment_method] ?? r.payment_method}` : undefined}
                    >
                      {r.is_monthly === 1 ? (
                        <span style={{ fontSize: 12, color: 'var(--color-text-60)' }}>Vé tháng (0₫)</span>
                      ) : r.total_fee !== null ? (
                        formatVND(r.total_fee)
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--color-text-60)' }}>Đang đỗ</span>
                      )}
                    </td>
                    <td>
                      {/* FE-037 RV04-07-view: QR vé mine-only. */}
                      <button
                        type="button"
                        className="btn btn-neutral btn-sm"
                        onClick={() => setQrCode(r.ticket_code)}
                        aria-label={`Hiện QR vé ${r.ticket_code}`}
                      >
                        QR
                      </button>
                    </td>
                    <td>
                      {/* FE-041 P2.4: "In lại" hóa đơn K80 — chỉ vé đã check-out. */}
                      {r.check_out_at !== null ? (
                        <button
                          type="button"
                          className="btn btn-neutral btn-sm"
                          onClick={() => setReprintRow(r)}
                          aria-label={`In lại hóa đơn ${r.ticket_code}`}
                          title="In lại hóa đơn K80"
                        >
                          <Printer size={14} strokeWidth={2} aria-hidden="true" />
                          In lại
                        </button>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--color-text-60)' }}>—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span className="mono" aria-live="polite">
              {/* FE-037 RV04-14-UI: tách lượt đã xong khỏi xe đang đỗ
                  (total đếm mọi status, total_spent chỉ completed). */}
              Tổng cộng: {total - parkedCount} lượt đã xong · {formatVND(totalSpent)} (chưa tính {parkedCount} xe đang đỗ)
            </span>
            <span className="spacer" />
            <span>Hiển thị {rangeFrom}–{rangeTo} / {total}</span>
            <select
              className="select"
              style={{ width: 110 }}
              aria-label="Số dòng mỗi trang"
              value={perPage}
              onChange={(e) => {
                setPerPage(Number(e.target.value) as PerPage);
                setPage(1);
              }}
            >
              <option value={20}>20 / trang</option>
              <option value={50}>50 / trang</option>
              <option value={100}>100 / trang</option>
            </select>
            <button className="btn btn-neutral btn-sm" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              Trước
            </button>
            <span className="mono" style={{ fontSize: 12 }} aria-live="polite">Trang {safePage}/{totalPages}</span>
            <button className="btn btn-neutral btn-sm" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
              Sau
            </button>
          </div>
        </>
      )}
      {/* FE-037 RV04-07-view: dialog QR vé mine-only. */}
      {qrCode !== null && (
        <TicketQrDialog ticketCode={qrCode} onClose={() => setQrCode(null)} />
      )}
      {/* FE-041 P2.4: vùng in ẩn — render K80 rồi `window.print()` ngay (effect). */}
      {reprintRow !== null && (
        <div className="print-only" aria-hidden="true">
          <ReceiptK80 data={reprintData(reprintRow)} />
        </div>
      )}
    </div>
  );
}

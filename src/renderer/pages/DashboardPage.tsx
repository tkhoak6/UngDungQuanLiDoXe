import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { Alert, Badge, EmptyState, RetryPanel, SkeletonRows } from '../components/ui';
import { callApi } from '../lib/api';
import { mockApi } from '../lib/mockApi';
import { formatDateTime, formatVND, todayLocal } from '../lib/format';
import { occupancyBucket } from '../lib/fee';
import { useAuth } from '../store/auth';
import type { ZoneAvailability } from '../types';

type Status = 'loading' | 'error' | 'empty' | 'ready';

// Fixed intraday shape (sums to 1) — scaled by the real todayRevenue at runtime.
// FE-030 G2: KHÔNG có API theo giờ — đây chỉ là phân bổ MINH HỌA (caption ghi rõ).
const HOUR_WEIGHTS = [0.06, 0.14, 0.1, 0.07, 0.11, 0.22, 0.17, 0.13];

/** YYYY-MM-DD của N ngày trước (cho G1 so sánh 2 kỳ). */
function dayOffset(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const p = (v: number): string => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function DashboardPage({ onGoZones }: { onGoZones: () => void }): JSX.Element {
  // FE-034 H3: staff mất `report_self` vẫn xem được sơ đồ/chỗ trống (không
  // cần quyền doanh thu). perms null = chưa tải → giữ hành vi cũ (full).
  const { perms } = useAuth();
  const canReport = !perms || perms.report_self === 1;
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [zones, setZones] = useState<ZoneAvailability[]>([]);
  const [activity, setActivity] = useState<Array<{ id: number; text: string; at: string }>>([]);
  const [todayRevenue, setTodayRevenue] = useState(0);
  const [activeCount, setActiveCount] = useState(0);
  const [passesExpiring, setPassesExpiring] = useState(0);
  // FE-030 G1: Δ thật từ reports:revenue 2 kỳ (hôm nay vs hôm qua).
  // null = không tính được (VD staff bị chặn reports admin-only) → ẩn badge Δ.
  const [revDelta, setRevDelta] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null);
  // FE-030 G3: thời điểm load thật (thay sub-line tĩnh).
  const [loadedAt, setLoadedAt] = useState(() => Date.now());

  const load = useCallback(async () => {
    setStatus('loading');
    // FE-034 H3: không có quyền báo cáo → chỉ tải availability (guard none)
    // + xe đang đỗ, ẨN doanh thu/vé sắp hết/hoạt động (cần report_self).
    // Không gọi reports:dashboard để cả trang khỏi rớt FORBIDDEN.
    if (!canReport) {
      const [avRes, parkedRes] = await Promise.all([
        callApi((a) => a.zoneAvailability(), () => mockApi.zoneAvailability()),
        callApi((a) => a.parkedSessions(), () => mockApi.parkedSessions()),
      ]);
      if (!avRes.ok || !avRes.data) {
        setError(avRes.error ?? 'Lỗi tải dữ liệu');
        setStatus('error');
        return;
      }
      setZones(avRes.data);
      setActiveCount(parkedRes.ok ? (parkedRes.data ?? []).length : 0);
      setTodayRevenue(0);
      setLoadedAt(Date.now());
      setPassesExpiring(0);
      setActivity([]);
      setRevDelta(null);
      setStatus(avRes.data.length === 0 ? 'empty' : 'ready');
      return;
    }
    // A1: staff-safe bundle only — reports:dashboard has no admin guard.
    // reports:revenue / reports:sessions-daily stay exclusive to RevenuePage (admin-only).
    const [dRes, aRes] = await Promise.all([
      callApi((a) => a.dashboard(), () => mockApi.dashboard()),
      callApi((a) => a.recentActivity(8), () => mockApi.recentActivity(8)),
    ]);
    if (!dRes.ok || !dRes.data) {
      setError(dRes.error ?? 'Lỗi tải dữ liệu');
      setStatus('error');
      return;
    }
    const dash = dRes.data;
    setZones(dash.availability);
    setActiveCount(dash.active_sessions);
    setTodayRevenue(dash.revenue_today);
    setLoadedAt(Date.now());
    // Server already filters expiring-soon (≤7 days); count rows returned.
    setPassesExpiring(dash.passes_expiring_soon.length);
    setActivity(aRes.ok ? (aRes.data ?? []) : []);
    // FE-030 G1: Δ doanh thu thật — fail (staff/admin-only) thì giữ null = ẩn.
    try {
      const today = todayLocal();
      const [tRes, yRes] = await Promise.all([
        callApi((a) => a.revenue(today, today), () => mockApi.revenue(today, today)),
        callApi((a) => a.revenue(dayOffset(1), dayOffset(1)), () => mockApi.revenue(dayOffset(1), dayOffset(1))),
      ]);
      if (tRes.ok && yRes.ok) {
        const tSum = (tRes.data?.daily ?? []).reduce((s, r) => s + r.revenue, 0);
        const ySum = (yRes.data?.daily ?? []).reduce((s, r) => s + r.revenue, 0);
        if (ySum > 0) {
          const pct = Math.round(((tSum - ySum) / ySum) * 100);
          setRevDelta({ text: `${pct >= 0 ? '+' : ''}${pct}% so với hôm qua`, tone: pct >= 0 ? 'success' : 'danger' });
        } else {
          setRevDelta(null);
        }
      } else {
        setRevDelta(null);
      }
    } catch {
      setRevDelta(null);
    }
    setStatus(dash.availability.length === 0 ? 'empty' : 'ready');
  }, [canReport]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    return () => window.clearInterval(t);
  }, [load]);

  const totals = useMemo(() => {
    const capacity = zones.reduce((s, z) => s + z.capacity, 0);
    return { occupied: activeCount, free: capacity - activeCount, capacity };
  }, [zones, activeCount]);

  // FE-030 G3: "vừa cập nhật" / "cập nhật N phút trước" từ loadedAt thật.
  const updatedAgo = useMemo(() => {
    const m = Math.floor((Date.now() - loadedAt) / 60000);
    return m < 1 ? 'vừa cập nhật' : `cập nhật ${m} phút trước`;
  }, [loadedAt, activity, zones]);

  if (status === 'loading') {
    return (
      <div aria-busy="true" aria-label="Đang tải dashboard">
        <div className="kpi-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card"><SkeletonRows rows={2} height={22} /></div>
          ))}
        </div>
        <div className="card"><SkeletonRows rows={4} /></div>
      </div>
    );
  }
  if (status === 'error') return <div className="card"><RetryPanel message={error} onRetry={() => void load()} /></div>;
  if (status === 'empty') {
    return (
      <div className="card">
        <EmptyState
          title="Chưa có khu vực nào"
          hint="Tạo khu vực đầu tiên để bắt đầu nhận xe."
          action={<button className="btn btn-primary" onClick={onGoZones}>Tạo khu vực đầu tiên</button>}
        />
      </div>
    );
  }

  const kpis = canReport ? [
    { label: 'Chỗ trống hiện tại', value: String(totals.free), delta: `/${totals.capacity} chỗ`, tone: 'success' as const },
    { label: 'Xe đang đỗ', value: String(totals.occupied), delta: updatedAgo, tone: 'primary' as const },
    // FE-030 G1: Δ thật khi tính được; không thì badge trung tính "Hôm nay" (không bịa %).
    { label: 'Doanh thu hôm nay', value: formatVND(todayRevenue), delta: revDelta?.text ?? 'Hôm nay', tone: (revDelta?.tone ?? 'primary') as 'success' | 'danger' | 'primary', mono: true },
    { label: 'Vé tháng sắp hết hạn', value: String(passesExpiring), delta: `${passesExpiring} vé hết hạn ≤ 7 ngày`, tone: 'warning' as const },
  ] : [
    { label: 'Chỗ trống hiện tại', value: String(totals.free), delta: `/${totals.capacity} chỗ`, tone: 'success' as const },
    { label: 'Xe đang đỗ', value: String(totals.occupied), delta: updatedAgo, tone: 'primary' as const },
  ];

  // Mini-chart bound to real data: fixed hourly weights scaled by todayRevenue
  // (no hourly API exists) so bars + label always match the KPI above (QA P1-1).
  const hourly = HOUR_WEIGHTS.map((w) => Math.round(todayRevenue * w));
  const hourMax = Math.max(1, ...hourly);
  const peakIdx = todayRevenue > 0 ? hourly.indexOf(hourMax) : -1;
  const chartLabel = todayRevenue > 0
    ? `Doanh thu hôm nay ${formatVND(todayRevenue)}, cao điểm ${7 + peakIdx}–${8 + peakIdx}h (phân bổ minh họa)`
    : 'Chưa có doanh thu hôm nay';

  return (
    <div>
      {/* FE-034 H3: staff chỉ-checkin (mất report_self) vẫn điều phối xe được,
          chỉ ẩn phần doanh thu — guard theo flag hiện có, không hard-code role. */}
      {!canReport && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="warning">Bạn không có quyền xem doanh thu — liên hệ quản lý. Sơ đồ chỗ trống bên dưới vẫn xem được.</Alert>
        </div>
      )}
      <dl className="kpi-grid" style={{ margin: 0 }}>
        {kpis.map((k) => (
          <div key={k.label} className="card">
            <dt className="kpi-label">{k.label}</dt>
            <dd className={`kpi-value${k.mono ? ' mono' : ''}`} style={{ margin: 0 }}>{k.value}</dd>
            <div className="kpi-delta"><Badge tone={k.tone}>{k.delta}</Badge></div>
          </div>
        ))}
      </dl>

      <div className="legend" aria-label="Chú thích trạng thái">
        <span><span className="swatch" style={{ background: 'var(--color-success-tint)', border: '1px solid var(--color-success)' }} />trống</span>
        <span><span className="swatch" style={{ background: 'var(--color-primary)' }} />đang đỗ</span>
        <span><span className="swatch" style={{ background: 'var(--color-warning-tint)', border: '1px solid var(--color-warning)' }} />đang giữ</span>
        <span><span className="swatch" style={{ background: 'var(--color-warning-tint)', border: '1px solid var(--color-warning)' }} />sắp hết (≥85%)</span>
        <span><span className="swatch" style={{ background: 'var(--color-danger-tint)', border: '1px solid var(--color-danger)' }} />đầy</span>
        <span><span className="swatch" style={{ background: 'repeating-linear-gradient(45deg, var(--color-surface), var(--color-surface) 2px, var(--color-bg) 2px, var(--color-bg) 4px)', border: '1px solid var(--color-border-strong)' }} />bảo trì</span>
      </div>

      <div className="two-col two-col-flip">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {zones.map((z) => {
            const rate = z.capacity === 0 ? 0 : z.occupied_spots / z.capacity;
            const bucket = occupancyBucket(rate);
            return (
              <div key={z.zone_id} className="card">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 16 }}>{z.zone_name}</strong>
                  <span style={{ flex: 1 }} />
                  {bucket === 'full' ? <Badge tone="danger">Đã đầy</Badge>
                    : bucket === 'warning' ? <Badge tone="warning">Sắp hết</Badge>
                    : <Badge tone="success">Còn chỗ</Badge>}
                </div>
                <div className="progress" role="progressbar" aria-valuenow={Math.round(rate * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`${z.zone_name}: còn ${z.free_spots}/${z.capacity}`} style={{ margin: '12px 0 6px' }}>
                  <div style={{ width: `${Math.round(rate * 100)}%`, background: bucket === 'full' ? 'var(--color-danger)' : bucket === 'warning' ? 'var(--color-warning)' : 'var(--color-success)' }} />
                </div>
                <div className="mono" style={{ fontSize: 14 }}>còn {z.free_spots}/{z.capacity}</div>
                {(bucket === 'warning' || bucket === 'full') && (
                  <div style={{ marginTop: 8 }}>
                    {bucket === 'warning'
                      ? <span className="badge badge-warning"><span className="dot" aria-hidden="true" />Sắp hết chỗ — điều phối xe sang khu khác</span>
                      : <span className="badge badge-danger"><span className="dot" aria-hidden="true" />Khu đã đầy — tạm dừng nhận xe</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* FE-034 H3: chart doanh thu + hoạt động cần report_self → ẩn hẳn
              với staff chỉ-checkin (tránh lộ số liệu qua caption/tooltip). */}
          {canReport && (
          <>
          <div className="card">
            <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Doanh thu theo giờ</h3>
            <div className="bar-chart" role="img" aria-label={chartLabel}>
              {hourly.map((amount, i) => (
                <div key={i} className="bar" style={{ height: `${Math.round((amount / hourMax) * 100)}%`, background: i === peakIdx ? 'var(--color-primary)' : 'var(--color-secondary)' }} title={`${7 + i}h: ${formatVND(amount)}`} />
              ))}
            </div>
            {/* FE-030 G2: caption minh họa — chưa có API theo giờ nên không vẽ như dữ liệu thật. */}
            <p style={{ fontSize: 12, color: 'var(--color-text-60)', margin: '8px 0 0' }}>
              Phân bổ minh họa theo doanh thu hôm nay — chưa có số liệu từng giờ.
            </p>
            <table className="sr-only">
              <caption>Doanh thu theo giờ (phân bổ minh họa)</caption>
              <tbody>
                {hourly.map((amount, i) => (
                  <tr key={i}><td>{7 + i}h</td><td>{formatVND(amount)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Hoạt động gần đây</h3>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {activity.map((a) => {
                // FE-030 G5: màu theo hành động — check-in Primary,
                // check-out/thu phí Success, vé tháng Secondary.
                const dot = a.text.startsWith('Check-in')
                  ? 'var(--color-primary)'
                  : /vé tháng|MT-/i.test(a.text)
                    ? 'var(--color-secondary)'
                    : 'var(--color-success-strong)';
                return (
                  <li key={a.id} style={{ display: 'flex', gap: 8, padding: '6px 0', fontSize: 14 }}>
                    <span aria-hidden="true" style={{ color: dot }}>●</span>
                    <span style={{ flex: 1 }}>{a.text}</span>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--color-text-60)' }}>{formatDateTime(a.at)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
}

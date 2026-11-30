// Giờ tường LOCAL của quầy (BE-029 RV04-04/08 — CONTRACT CHUNG).
//
// Mọi giờ đặt chỗ/giữ chỗ (reservations.date/start_time/end_time/expires_at,
// validate customer:reserve, sweepExpiredReservations, scanE2Due/E2 timers)
// dùng GIỜ TƯỜNG LOCAL `YYYY-MM-DD HH:MM:SS`, so sánh THEO CHUỖI — KHÔNG dùng
// UTC cho luồng reservation nữa (trước đây sqliteNow()/datetime('now') UTC
// lệch ~7h so với giờ VN khách nhập, đặt được giờ đã qua + E2 bắn sai nhánh).
//
// Riêng created_at/updated_at/check_in_at (audit + tính phí theo hiệu) giữ
// UTC như cũ — không thuộc contract này.
//
// Pure module (không chạm better-sqlite3/Electron) để vitest được.
export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 'YYYY-MM-DD' local từ Date. */
export function localDayOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 'YYYY-MM-DD HH:MM:SS' local từ Date (wall-clock quầy). */
export function localDateTimeOf(d: Date): string {
  return `${localDayOf(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Giờ tường local hiện tại (thay sqliteNow()/datetime('now') cho luồng giữ chỗ). */
export function localNowStr(now: Date = new Date()): string {
  return localDateTimeOf(now);
}

/** Ngày local hiện tại 'YYYY-MM-DD' (thay sqliteNow().slice(0,10) cho luồng giữ chỗ). */
export function localTodayStr(now: Date = new Date()): string {
  return localDayOf(now);
}

/** Cộng/trừ ngày trên lịch local ('YYYY-MM-DD' ± delta ngày). */
export function localAddDays(dateYYYYMMDD: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateYYYYMMDD);
  if (!m) throw new Error('Ngày không hợp lệ (YYYY-MM-DD)');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + delta);
  return localDayOf(d);
}

/** Parse 'YYYY-MM-DD HH:MM:SS' giờ tường local → Date (KHÔNG ép UTC). */
export function parseLocalDateTime(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
}

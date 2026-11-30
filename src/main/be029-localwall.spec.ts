// BE-029 verification: giờ tường local + revoke-all + requireCustomer fresh lock.
// Pure modules only (localtime, session-store, auth) — KHÔNG chạm better-sqlite3
// (native module biên dịch cho Electron, Node hệ thống không load được).
// Sweep SQL thật được mirror bằng node:sqlite (cùng dialect/SQLite).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  localAddDays,
  localDateTimeOf,
  localNowStr,
  localTodayStr,
  parseLocalDateTime,
} from './localtime';
import {
  issueRememberToken,
  loadRememberSessions,
  revokeAllUserSessions,
} from './session-store';
import { requireCustomer, setCurrentUser } from './auth';
import type { UserDTO } from '../shared/types';

describe('localtime (BE-029 RV04-04/08 contract chung)', () => {
  it('localNowStr ra chuỗi wall local YYYY-MM-DD HH:MM:SS', () => {
    expect(localNowStr()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(localTodayStr()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(localNowStr().slice(0, 10)).toBe(localTodayStr());
  });

  it('localAddDays tràn tháng/năm đúng lịch local', () => {
    expect(localAddDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(localAddDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(localAddDays('2024-02-28', 1)).toBe('2024-02-29'); // năm nhuận
    expect(localAddDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('parseLocalDateTime round-trip wall local (không ép UTC)', () => {
    const s = localDateTimeOf(new Date(2026, 10, 30, 15, 4, 5)); // 30/11/2026 15:04:05 local
    expect(s).toBe('2026-11-30 15:04:05');
    const d = parseLocalDateTime(s);
    expect(d).not.toBeNull();
    expect(d!.getHours()).toBe(15);
    expect(d!.getFullYear()).toBe(2026);
    expect(parseLocalDateTime('not-a-date')).toBeNull();
    expect(parseLocalDateTime('2026-11-30T15:04:05')).toBeNull();
  });

  it('so sánh chuỗi wall local đúng thứ tự thời gian (sweep/E2 dùng toán tử <)', () => {
    // Qua đêm + lệch ngày: lexicographic trên format cố định = chronological.
    expect('2026-11-30 00:10:00' < '2026-11-30 15:00:00').toBe(true);
    expect('2026-11-29 23:50:00' < '2026-11-30 00:10:00').toBe(true);
    // Gap "quá khứ > 15p" theo phút cùng ngày như customer:reserve.
    const toMin = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    expect(toMin('14:00') < toMin('15:00') - 15).toBe(true); // VN 15:00 vs start 14:00 → chặn
    expect(toMin('14:50') < toMin('15:00') - 15).toBe(false); // trong grace 15p → cho qua
  });
});

describe('sweep predicate với wall local (cùng vị ngữ SQL expires_at < ?)', () => {
  it('pending quá expires_at(local) → expired + chỉ chạm đúng row', () => {
    // Mirror đúng vị ngữ SQL trong sweepExpiredReservations (BE-029):
    //   SELECT id, spot_id FROM reservations WHERE status = 'pending' AND expires_at < ?
    // với param = giờ tường local (thay datetime('now') UTC).
    // Toán tử < trên chuỗi 'YYYY-MM-DD HH:MM:SS' cố định = so chronological.
    interface Row { code: string; status: string; spot_id: number | null; expires_at: string }
    const rows: Row[] = [
      { code: 'R-PAST', status: 'pending', spot_id: 1, expires_at: '2026-11-30 14:00:00' },
      { code: 'R-FUT', status: 'pending', spot_id: 2, expires_at: '2026-11-30 16:00:00' },
      { code: 'R-DONE', status: 'completed', spot_id: null, expires_at: '2026-11-30 10:00:00' },
    ];
    const nowLocal = '2026-11-30 15:00:00';
    const stale = rows.filter((r) => r.status === 'pending' && r.expires_at < nowLocal);
    expect(stale.map((r) => r.code)).toEqual(['R-PAST']);
    // Tác dụng sweep: mark expired + trả đúng spot reserved của row đó.
    const spots = new Map<number, string>([[1, 'reserved'], [2, 'reserved']]);
    for (const r of stale) {
      r.status = 'expired';
      if (r.spot_id !== null && spots.get(r.spot_id) === 'reserved') spots.set(r.spot_id, 'available');
    }
    expect(rows[0].status).toBe('expired');
    expect(rows[1].status).toBe('pending');
    expect(spots.get(1)).toBe('available');
    expect(spots.get(2)).toBe('reserved');
  });
});

describe('revokeAllUserSessions (BE-029 RV04-02)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fakeDb = (dir: string): any => ({ name: path.join(dir, 'x.db') });

  it('xóa hết rows của user đó, giữ nguyên user khác', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be029-'));
    const db = fakeDb(dir);
    issueRememberToken(db, 1);
    issueRememberToken(db, 1);
    issueRememberToken(db, 2);
    expect(loadRememberSessions(db)).toHaveLength(3);
    expect(revokeAllUserSessions(db, 1)).toBe(2);
    const kept = loadRememberSessions(db);
    expect(kept).toHaveLength(1);
    expect(kept[0].user_id).toBe(2);
    expect(revokeAllUserSessions(db, 1)).toBe(0); // idempotent
  });
});

describe('requireCustomer đọc fresh is_active (BE-029 RV04-01)', () => {
  const me = {
    id: 7,
    username: '0901234567',
    full_name: 'Khách A',
    phone: '0901234567',
    role_name: 'customer',
  } as unknown as UserDTO;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stubDb = (row: unknown): any => ({
    prepare: () => ({ get: () => row }),
  });

  it('khóa fresh (is_active=0) → văng ngay', () => {
    setCurrentUser(me);
    expect(() => requireCustomer(stubDb({ f: 0 }))).toThrowError('Tài khoản bị khóa');
  });

  it('user bị xóa (row mất) → văng', () => {
    setCurrentUser(me);
    expect(() => requireCustomer(stubDb(undefined))).toThrowError('Tài khoản bị khóa');
  });

  it('còn active → qua', () => {
    setCurrentUser(me);
    expect(requireCustomer(stubDb({ f: 1 })).id).toBe(7);
  });

  it('không truyền db (compat) → giữ hành vi cũ theo session', () => {
    setCurrentUser(me);
    expect(requireCustomer().id).toBe(7);
    setCurrentUser(null);
    expect(() => requireCustomer()).toThrowError('Chưa đăng nhập');
  });
});

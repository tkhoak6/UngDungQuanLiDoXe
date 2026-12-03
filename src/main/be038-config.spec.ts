// BE-038: config VietQR — validate 5 keys + rule chéo VIETQR_INCOMPLETE.
// Pure Node (fakeDb chỉ dùng để suy đường dẫn file, không cần better-sqlite3).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppDb } from './db';
import { loadParkingSettings, saveParkingSettings } from './app-config';

function fakeDb(): { db: AppDb; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be038-'));
  const db = { name: path.join(dir, 'parking.db') } as unknown as AppDb;
  return { db, dir };
}

describe('app-config VietQR (BE-038)', () => {
  it('lưu đủ 3 field + bật vietqr → ok, load lại giữ nguyên', () => {
    const { db } = fakeDb();
    const saved = saveParkingSettings(db, {
      bank_name: 'Vietcombank',
      bank_bin: '970436',
      bank_account: '1903 8888',
      bank_owner: 'nguyen van a',
      vietqr_enabled: true,
    });
    expect(saved.bank_bin).toBe('970436');
    expect(saved.bank_account).toBe('19038888'); // strip space
    expect(saved.bank_owner).toBe('NGUYEN VAN A'); // uppercase auto
    expect(saved.vietqr_enabled).toBe(true);
    const loaded = loadParkingSettings(db);
    expect(loaded.bank_bin).toBe('970436');
    expect(loaded.vietqr_enabled).toBe(true);
  });

  it('bật vietqr khi thiếu BIN/STK/chủ TK → chặn VIETQR_INCOMPLETE', () => {
    const { db } = fakeDb();
    try {
      saveParkingSettings(db, { vietqr_enabled: true });
      expect.unreachable('phải throw');
    } catch (e) {
      const err = e as Error & { errors?: Record<string, string[]> };
      expect(err.message).toContain('VIETQR_INCOMPLETE');
      expect(err.errors?.vietqr_enabled?.[0]).toContain('VIETQR_INCOMPLETE');
    }
  });

  it('bật vietqr khi BIN sai (ghi trước đó) → vẫn chặn ở rule chéo', () => {
    const { db } = fakeDb();
    // BIN sai bị chặn ngay ở field-level khi patch kèm.
    try {
      saveParkingSettings(db, {
        bank_bin: '12345',
        bank_account: '19038888',
        bank_owner: 'NGUYEN VAN A',
        vietqr_enabled: true,
      });
      expect.unreachable('phải throw');
    } catch (e) {
      const err = e as Error & { errors?: Record<string, string[]> };
      expect(err.errors?.bank_bin?.[0]).toContain('6 số');
    }
  });

  it('STK sai / chủ TK ngắn → lỗi field-level', () => {
    const { db } = fakeDb();
    try {
      saveParkingSettings(db, { bank_account: 'ABC123' });
      expect.unreachable('phải throw');
    } catch (e) {
      expect((e as { errors?: Record<string, string[]> }).errors?.bank_account?.[0]).toContain('6–19');
    }
    try {
      saveParkingSettings(db, { bank_owner: 'A' });
      expect.unreachable('phải throw');
    } catch (e) {
      expect((e as { errors?: Record<string, string[]> }).errors?.bank_owner?.[0]).toContain('2–100');
    }
  });

  it('lưu nháp từng field khi chưa bật → không chặn; tắt vietqr luôn ok', () => {
    const { db } = fakeDb();
    const draft = saveParkingSettings(db, { bank_bin: '970436' });
    expect(draft.bank_bin).toBe('970436');
    expect(draft.vietqr_enabled).toBe(false);
    const off = saveParkingSettings(db, { vietqr_enabled: false });
    expect(off.vietqr_enabled).toBe(false);
  });

  it('file cũ thiếu keys → defaults null/false (fee preview không vỡ)', () => {
    const { db } = fakeDb();
    const s = loadParkingSettings(db);
    expect(s.bank_bin).toBeNull();
    expect(s.vietqr_enabled).toBe(false);
  });
});

// BE-041: chuyển chủ xe tại quầy (logic thuần — fake DB, không cần Electron/
// better-sqlite3 native vì binding compiled cho Electron, vitest system Node
// không load được — xem `npm test` log NODE_MODULE_VERSION).
import { describe, expect, it, beforeEach } from 'vitest';
import {
  TransferOwnerValidationError,
  transferVehicleOwner,
  validateTransferOwnerInput,
} from './vehicle-transfer';
import { AppError } from './auth';
import type { AppDb } from './db';
import type { Vehicle } from '../shared/types';

/** Fake tối thiểu cho AppDb: chỉ hỗ trợ đúng 3 câu SQL của transferVehicleOwner. */
function makeFakeDb(seed: Vehicle) {
  const state = { vehicle: { ...seed } };
  const seenSql: string[] = [];
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const db = {
    seenSql,
    prepare(sql: string) {
      seenSql.push(norm(sql));
      const q = norm(sql);
      return {
        get(...args: unknown[]) {
          if (q.startsWith('SELECT * FROM vehicles WHERE license_plate = ?')) {
            return state.vehicle.license_plate === args[0] ? { ...state.vehicle } : undefined;
          }
          if (q.startsWith('SELECT * FROM vehicles WHERE id = ?')) {
            return state.vehicle.id === args[0] ? { ...state.vehicle } : undefined;
          }
          throw new Error(`fake-db: SQL chưa hỗ trợ: ${sql}`);
        },
        run(...args: unknown[]) {
          if (q === 'UPDATE vehicles SET owner_phone = ? WHERE id = ?') {
            state.vehicle.owner_phone = args[0] as string;
            return { changes: 1 };
          }
          if (q === 'UPDATE vehicles SET owner_phone = ?, owner_name = ? WHERE id = ?') {
            state.vehicle.owner_phone = args[0] as string;
            state.vehicle.owner_name = args[1] as string;
            return { changes: 1 };
          }
          throw new Error(`fake-db: SQL chưa hỗ trợ: ${sql}`);
        },
      };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return db as { seenSql: string[]; prepare(s: string): any };
}

const seed: Vehicle = {
  id: 1,
  license_plate: '51F-12345',
  vehicle_type: 'motorbike',
  owner_name: 'Nguyen Van A',
  owner_phone: '0901111111',
  created_at: '2026-12-05 10:00:00',
  updated_at: '2026-12-05 10:00:00',
};

let db: ReturnType<typeof makeFakeDb>;
beforeEach(() => {
  db = makeFakeDb(seed);
});

// Fake không phải better-sqlite3 thật — cast qua unknown khi gọi logic.
const callTransfer = (input: Parameters<typeof transferVehicleOwner>[1]) =>
  transferVehicleOwner(db as unknown as AppDb, input);

describe('validateTransferOwnerInput', () => {
  it('chuẩn hóa plate như check-in (lowercase + space)', () => {
    const out = validateTransferOwnerInput({ plate: ' 51f-123 45 ', new_phone: '0902222222', reason: 'mua bán xe' });
    expect(out.plate).toBe('51F-12345');
  });
  it('SĐT sai định dạng bị từ chối (9 số / đầu 1 / có chữ / rỗng)', () => {
    for (const phone of ['090222222', '1902222222', '09022abcde', '']) {
      try {
        validateTransferOwnerInput({ plate: '51F-12345', new_phone: phone, reason: 'mua bán xe' });
        expect.unreachable(`phone ${phone} phải bị từ chối`);
      } catch (e) {
        expect(e).toBeInstanceOf(TransferOwnerValidationError);
        expect((e as TransferOwnerValidationError).errors.new_phone).toBeDefined();
      }
    }
  });
  it('thiếu reason / reason <5 ký tự bị từ chối', () => {
    for (const reason of [undefined, '', 'bán']) {
      try {
        validateTransferOwnerInput({ plate: '51F-12345', new_phone: '0902222222', reason });
        expect.unreachable(`reason ${reason} phải bị từ chối`);
      } catch (e) {
        expect(e).toBeInstanceOf(TransferOwnerValidationError);
        expect((e as TransferOwnerValidationError).errors.reason).toBeDefined();
      }
    }
  });
  it('thiếu new_name = giữ tên cũ (null)', () => {
    expect(validateTransferOwnerInput({ plate: '51F-12345', new_phone: '0902222222', reason: 'mua bán xe' }).newName).toBeNull();
  });
});

describe('transferVehicleOwner', () => {
  it('chuyển OK: đổi phone + tên, trả vehicle mới', () => {
    const v = callTransfer( { plate: '51f-12345', new_phone: '0902222222', new_name: 'Tran Thi B', reason: 'mua bán xe' });
    expect(v.license_plate).toBe('51F-12345');
    expect(v.owner_phone).toBe('0902222222');
    expect(v.owner_name).toBe('Tran Thi B');
    expect(v.vehicle_type).toBe('motorbike');
  });
  it('không new_name = giữ tên cũ, chỉ đổi phone', () => {
    const v = callTransfer( { plate: '51F-12345', new_phone: '0902222222', reason: 'cho tặng xe máy' });
    expect(v.owner_phone).toBe('0902222222');
    expect(v.owner_name).toBe('Nguyen Van A');
  });
  it('plate không tồn tại → từ chối', () => {
    expect(() => callTransfer( { plate: '99Z-99999', new_phone: '0902222222', reason: 'mua bán xe' })).toThrowError(AppError);
  });
  it('trùng SĐT hiện tại → từ chối (message Việt)', () => {
    expect(() =>
      callTransfer( { plate: '51F-12345', new_phone: '0901111111', reason: 'mua bán xe máy cũ' }),
    ).toThrowError('SĐT mới trùng với SĐT hiện tại của xe — không cần chuyển');
  });
  it('KHÔNG đụng pass/session: không có SQL nào chạm monthly_passes/parking_sessions', () => {
    callTransfer( { plate: '51F-12345', new_phone: '0902222222', new_name: 'Tran Thi B', reason: 'mua bán xe' });
    const touched = db.seenSql.filter((s) => /monthly_passes|parking_sessions/.test(s));
    expect(touched).toEqual([]);
    expect(db.seenSql.some((s) => s.startsWith('UPDATE vehicles'))).toBe(true);
  });
});

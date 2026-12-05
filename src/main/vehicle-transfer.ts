// BE-041 chuyển chủ xe tại quầy (nối PLATE_OWNED mobile).
// Pure logic (không Electron) để test được bằng vitest — handler mỏng trong
// ipc-handlers.ts chỉ gắn guard `staff` + `pass_sale` rồi gọi vào đây.
// KHÔNG đụng pass/session hiện có (chỉ UPDATE vehicles.owner_*).
import { AppError } from './auth';
import type { AppDb } from './db';
import type { Vehicle, VehicleTransferOwnerInput } from '../shared/types';

/** Lỗi validate field (map sang IpcResult.errors như ValidationError nội bộ). */
export class TransferOwnerValidationError extends AppError {
  errors: Record<string, string[]>;
  constructor(errors: Record<string, string[]>, message = 'Dữ liệu không hợp lệ') {
    super(message);
    this.errors = errors;
  }
}

/** Chuẩn hóa biển số như check-in (ipc-handlers normalizePlate). */
export function normalizeTransferPlate(plate: string): string {
  const p = (plate ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (p.length < 2) throw new AppError('Biển số không hợp lệ');
  return p;
}

const VN_PHONE_RE = /^0\d{9}$/;

export interface NormalizedTransferOwner {
  plate: string;
  newPhone: string;
  newName: string | null; // null = giữ tên cũ
}

/** Validate thuần input (không chạm DB) — FE/mobile dùng chung luật. */
export function validateTransferOwnerInput(input: VehicleTransferOwnerInput): NormalizedTransferOwner {
  const plate = normalizeTransferPlate(input.plate);
  const newPhone = (input.new_phone ?? '').trim();
  if (!VN_PHONE_RE.test(newPhone)) {
    throw new TransferOwnerValidationError(
      { new_phone: ['SĐT mới 10 số, bắt đầu bằng 0 (VD: 0901234567).'] },
      'SĐT mới không đúng định dạng (10 số, bắt đầu bằng 0).',
    );
  }
  const reason = (input.reason ?? '').trim();
  if (reason.length < 5) {
    throw new TransferOwnerValidationError(
      { reason: ['Lý do chuyển chủ xe tối thiểu 5 ký tự (để đối soát ca sau).'] },
      'Lý do chuyển chủ xe tối thiểu 5 ký tự (để đối soát ca sau).',
    );
  }
  const rawName = input.new_name;
  let newName: string | null = null;
  if (rawName !== undefined) {
    const t = rawName.trim();
    if (t) {
      if (t.length > 100) {
        throw new TransferOwnerValidationError({ new_name: ['Tên chủ xe tối đa 100 ký tự.'] });
      }
      newName = t;
    }
  }
  return { plate, newPhone, newName };
}

/**
 * Chuyển chủ xe: plate phải tồn tại; từ chối khi SĐT mới trùng SĐT hiện tại.
 * Chỉ UPDATE owner_phone (+ owner_name khi có tên mới) — pass/session giữ nguyên.
 */
export function transferVehicleOwner(db: AppDb, input: VehicleTransferOwnerInput): Vehicle {
  const { plate, newPhone, newName } = validateTransferOwnerInput(input);
  const vehicle = db.prepare(`SELECT * FROM vehicles WHERE license_plate = ?`).get(plate) as Vehicle | undefined;
  if (!vehicle) throw new AppError(`Không tìm thấy xe với biển số ${plate}`);
  if ((vehicle.owner_phone ?? '').trim() === newPhone) {
    throw new AppError('SĐT mới trùng với SĐT hiện tại của xe — không cần chuyển');
  }
  if (newName === null) {
    db.prepare(`UPDATE vehicles SET owner_phone = ? WHERE id = ?`).run(newPhone, vehicle.id);
  } else {
    db.prepare(`UPDATE vehicles SET owner_phone = ?, owner_name = ? WHERE id = ?`).run(newPhone, newName, vehicle.id);
  }
  return db.prepare(`SELECT * FROM vehicles WHERE id = ?`).get(vehicle.id) as Vehicle;
}

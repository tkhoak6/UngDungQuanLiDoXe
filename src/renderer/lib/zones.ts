import type { ZoneVehicleAllowed } from '../types';

/**
 * FE-040 (nối DS-015): nhãn loại xe CHUẨN CHỮ — giữ nguyên mọi chỗ.
 * Renderer KHÔNG hard-code tên khu mới (tên khu do BE migration đổi trong DB);
 * khi DB chưa migrate (zone_name trống), UI fallback sang nhãn suy từ
 * `vehicle_type_allowed`.
 */
export function zoneTypeLabel(t: ZoneVehicleAllowed): 'Ô Tô' | 'Xe Máy' | 'Hỗn Hợp' {
  if (t === 'car') return 'Ô Tô';
  if (t === 'motorbike') return 'Xe Máy';
  return 'Hỗn Hợp';
}

export interface ZoneNamed {
  zone_code: string;
  zone_name: string;
  vehicle_type_allowed: ZoneVehicleAllowed;
}

/**
 * Tên khu hiển thị: ưu tiên `zone_name` từ DB (BE migration sẽ đổi);
 * DB chưa migrate (name rỗng) → fallback `Khu {code} — {Ô Tô|Xe Máy|Hỗn Hợp}`.
 */
export function zoneDisplayName(z: ZoneNamed): string {
  const name = z.zone_name.trim();
  if (name !== '') return name;
  return `Khu ${z.zone_code} — ${zoneTypeLabel(z.vehicle_type_allowed)}`;
}

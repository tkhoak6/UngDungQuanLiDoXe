// device_id — định danh máy quầy (BE-043 Phase BE-D1, pb-sync-plan.md §2.2/§2.3).
// Sinh UUID v4 đúng 1 lần/máy, lưu cùng app-config.json (trường `device_id`).
// Dùng cho: (a) echo-skip khi pull (§2.3), (b) prefix [DEV:xxxxxxxx] lúc push (D2+),
// (c) phá hòa LWW khi timestamp bằng nhau. KHÔNG log/không trả cho renderer
// ngoài `sync:status` (định danh máy, không phải secret).
import crypto from 'node:crypto';
import type { AppDb } from './db';
import { loadParkingSettings, saveParkingSettings } from './app-config';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Đọc device_id, sinh + lưu khi chưa có (idempotent — gọi nhiều lần an toàn). */
export function getOrCreateDeviceId(db: AppDb): string {
  const cur = loadParkingSettings(db).device_id;
  if (typeof cur === 'string' && UUID_RE.test(cur.trim())) return cur.trim().toLowerCase();
  const id = crypto.randomUUID();
  saveParkingSettings(db, { device_id: id });
  return id;
}

/** 8 ký tự đầu (bỏ gạch) — dùng cho prefix `[DEV:xxxxxxxx]` + echo-skip. */
export function deviceShortId(deviceId: string): string {
  return (deviceId ?? '').replace(/-/g, '').toLowerCase().slice(0, 8);
}

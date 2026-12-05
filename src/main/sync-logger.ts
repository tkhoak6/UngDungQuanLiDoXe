// Log file riêng cho worker sync (BE-043 Phase BE-D1, pb-sync-plan.md §3).
// File `sync-YYYYMMDD.log` nằm CẠNH DB (cùng dir parking.db), xoay theo ngày local.
// NGUYÊN TẮC BẢO MẬT: chỉ log entity + id + status (inserted/updated/skipped-…),
// KHÔNG log payload/note/tên/SĐT/biển số — mọi hàm ở đây chỉ nhận chuỗi đã rút gọn.
// Best-effort: lỗi ghi log KHÔNG bao giờ throw (không phá vòng sync/quầy).
import fs from 'node:fs';
import path from 'node:path';
import type { AppDb } from './db';

function dbDir(db: AppDb): string | null {
  const name = (db as unknown as { name?: unknown }).name;
  if (typeof name !== 'string' || !name || name === ':memory:') return null;
  return path.dirname(name);
}

/** 'YYYYMMDD' theo giờ local (đọc được cho quầy đối soát). */
export function syncLogDateStamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** Đường dẫn file log sync của 1 ngày (null khi DB là :memory: — test). */
export function syncLogPath(db: AppDb, d = new Date()): string | null {
  const dir = dbDir(db);
  if (!dir) return null;
  return path.join(dir, `sync-${syncLogDateStamp(d)}.log`);
}

/**
 * Ghi 1 dòng log sync: `[ISO] entity=<e> id=<id> status=<s>`.
 * `entity`/`id`/`status` là mã rút gọn (VD entity='zones', id='pbc_abc…',
 * status='updated') — caller KHÔNG được truyền tên/SĐT/biển số/payload vào.
 */
export function syncLogEvent(db: AppDb, entity: string, id: string, status: string): void {
  try {
    const p = syncLogPath(db);
    if (!p) return;
    const line = `[${new Date().toISOString()}] entity=${entity} id=${id} status=${status}\n`;
    fs.appendFileSync(p, line, 'utf8');
  } catch {
    // ignore — log không được phá vòng sync
  }
}

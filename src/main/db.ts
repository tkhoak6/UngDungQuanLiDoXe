// SQLite bootstrap: open parking.db, enforce FK + WAL, run schema/seed on first launch.
// Schema source of truth: specs/schema.sql + specs/seed.sql (owned by @database).
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { localNowStr } from './localtime';
import { getPbParkingLot } from './app-config';
import { getOrCreateDeviceId } from './sync-device';
import { enqueueReservationUpsert } from './sync-outbox';
import type { Reservation } from '../shared/types';

export type AppDb = Database.Database;

const SCHEMA_FILE = 'schema.sql';
const SEED_FILE = 'seed.sql';

function specsDir(): string {
  // dev (tsc -> dist/main/db.js): <root>/specs ; packaged: resources/specs
  const candidates = [
    path.join(process.cwd(), 'specs'),
    path.join(__dirname, '..', '..', 'specs'),
    path.join(process.resourcesPath ?? '', 'specs'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, SCHEMA_FILE))) return c;
  }
  throw new Error('specs/schema.sql not found — cannot bootstrap database');
}

function needsSchema(db: AppDb): boolean {
  const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='roles'`).get();
  return row === undefined;
}

const MIGRATION_002_FILE = 'migration-002-customer.sql';
const MIGRATION_002_BACKUP_SUFFIX = '.bak-002';

function needsMigration002(db: AppDb): boolean {
  // phone column present?
  const phoneCol = db
    .prepare(`SELECT COUNT(*) AS c FROM pragma_table_info('users') WHERE name = 'phone'`)
    .get() as { c: number };
  if (phoneCol.c === 0) return true;
  // roles CHECK accepts 'customer'?
  const rolesSql = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'roles'`)
    .get() as { sql: string } | undefined;
  if (!rolesSql || !rolesSql.sql.includes('customer')) return true;
  // customer role row exists?
  const roleRow = db.prepare(`SELECT id FROM roles WHERE name = 'customer'`).get() as
    | { id: number }
    | undefined;
  return roleRow === undefined;
}

const MIGRATION_003_FILE = 'migration-003-pass-pending.sql';
const MIGRATION_003_BACKUP_SUFFIX = '.bak-003';

function needsMigration003(db: AppDb): boolean {
  // Bảng chưa có (DB lỗi nửa chừng) → bootstrap/schema lo, không migrate ở đây.
  const tbl = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'monthly_passes'`)
    .get() as { name: string } | undefined;
  if (!tbl) return false;
  // Idempotent: CHECK đã có 'pending' (DB mới bootstrap v003 hoặc đã migrate) → skip.
  const ddl = db
    .prepare(`SELECT sql AS s FROM sqlite_master WHERE type = 'table' AND name = 'monthly_passes'`)
    .get() as { s: string } | undefined;
  return !ddl || !ddl.s.includes("'pending'");
}

const MIGRATION_004_FILE = 'migration-004-reservations.sql';
const MIGRATION_004_BACKUP_SUFFIX = '.bak-004';

const MIGRATION_005_FILE = 'migration-005-staff-profile.sql';
const MIGRATION_005_BACKUP_SUFFIX = '.bak-005';

const MIGRATION_006_FILE = 'migration-006-shifts.sql';
const MIGRATION_006_BACKUP_SUFFIX = '.bak-006';

const MIGRATION_007_FILE = 'migration-007-permissions.sql';
const MIGRATION_007_BACKUP_SUFFIX = '.bak-007';

const MIGRATION_008_FILE = 'migration-008-reservations-24h.sql';
const MIGRATION_008_BACKUP_SUFFIX = '.bak-008';

const MIGRATION_009_FILE = 'migration-009-discount-reason.sql';
const MIGRATION_009_BACKUP_SUFFIX = '.bak-009';

const MIGRATION_010_FILE = 'migration-010-must-change-password.sql';
const MIGRATION_010_BACKUP_SUFFIX = '.bak-010';

const MIGRATION_011_FILE = 'migration-011-pass-cancel-reason.sql';
const MIGRATION_011_BACKUP_SUFFIX = '.bak-011';

const MIGRATION_012_FILE = 'migration-012-reservation-active.sql';
const MIGRATION_012_BACKUP_SUFFIX = '.bak-012';

const MIGRATION_013_FILE = 'migration-013-zone-names.sql';
const MIGRATION_013_BACKUP_SUFFIX = '.bak-013';

const MIGRATION_014_FILE = 'migration-014-payment-shift.sql';
const MIGRATION_014_BACKUP_SUFFIX = '.bak-014';

const MIGRATION_015_FILE = 'migration-015-sync-foundation.sql';
const MIGRATION_015_BACKUP_SUFFIX = '.bak-015';

function needsMigration011(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v011) có đủ cột + bảng → skip.
  // DB cũ thiếu ≥1 trong 2 → migrate phần còn thiếu.
  const cols = db.prepare(`SELECT name FROM pragma_table_info('monthly_passes')`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'cancel_reason')) return true;
  const tbl = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pass_refunds'`)
    .get() as { name: string } | undefined;
  return !tbl;
}

function needsMigration010(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v010) có sẵn cột → skip.
  // DB cũ thiếu cột → migrate (1 ALTER + backfill placeholder).
  const cols = db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>;
  return !cols.some((c) => c.name === 'must_change_password');
}

function needsMigration009(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v009) có sẵn cột → skip.
  // DB cũ thiếu cột → migrate (1 câu ALTER, không cần strip như 002/005/007).
  const cols = db.prepare(`SELECT name FROM pragma_table_info('parking_sessions')`).all() as Array<{ name: string }>;
  return !cols.some((c) => c.name === 'discount_reason');
}

function needsMigration008(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v008) có CHECK mới → skip.
  // DB cũ CHECK cũ (1–4h cùng ngày, khung 06–22) → migrate.
  // Bảng chưa có (DB rất cũ) → false, để runMigration004 lo tạo trước.
  const row = db
    .prepare(`SELECT sql AS s FROM sqlite_master WHERE type = 'table' AND name = 'reservations'`)
    .get() as { s: string } | undefined;
  const ddl = row?.s ?? '';
  if (!ddl) return false;
  return !ddl.includes('BETWEEN 900 AND 14400');
}

function needsMigration007(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v007) có sẵn cột → skip.
  // DB cũ thiếu cột → migrate (strip block đã có nếu migrate dở).
  const cols = db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>;
  return !cols.some((c) => c.name === 'permissions');
}

function needsMigration006(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v006) có đủ 2 bảng → skip.
  // DB cũ thiếu ≥1 bảng → migrate (file SQL toàn IF NOT EXISTS nên chạy
  // nguyên file, không cần strip như 002/005).
  const shifts = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'shifts'`)
    .get() as { name: string } | undefined;
  if (!shifts) return true;
  const att = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'attendance'`)
    .get() as { name: string } | undefined;
  return !att;
}

function needsMigration005(db: AppDb): boolean {
  // DB mới (bootstrap schema.sql đã gộp v005) có đủ 3 cột → skip.
  // DB cũ thiếu ≥1 cột → migrate phần còn thiếu (strip block đã có).
  const cols = db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  return !(names.has('address') && names.has('start_date') && names.has('notes'));
}

function needsMigration004(db: AppDb): boolean {
  // Bảng chưa có (DB cũ) → migrate. DB mới bootstrap schema.sql đã gộp v004
  // (CREATE TABLE reservations + 4 index + trigger) nên skip.
  const tbl = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reservations'`)
    .get() as { name: string } | undefined;
  return !tbl;
}

/**
 * Migration 009 — lý do giảm giá check-out (specs/migration-009-discount-reason.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v009).
 * Idempotent 2 lớp: runner detect cột discount_reason thì skip (lớp chính);
 * exec bọc try/catch bỏ qua lỗi `duplicate column name` khi cột đã tồn tại
 * (lớp phụ — SQLite không có ADD COLUMN IF NOT EXISTS).
 * Backup file-level `.bak-009` trước khi chạy. Sau exec: foreign_key_check.
 */
function runMigration009(db: AppDb, dbFilePath: string): void {
  if (!needsMigration009(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_009_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_009_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_009_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  try {
    db.exec(sql);
  } catch (e) {
    // Chạy dở/check race: cột đã có → coi như migrate xong, không fail app quầy.
    if (e instanceof Error && /duplicate column name/i.test(e.message)) return;
    throw e;
  }
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 009');
}
/**
 * Migration 008 — reservations 24/24 + qua đêm (specs/migration-008-reservations-24h.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v008).
 * Idempotent 2 lớp: runner detect CHECK mới ('BETWEEN 900 AND 14400') thì skip
 * (lớp chính); file SQL tự thân DROP IF EXISTS staging + rebuild cùng CHECK mới
 * + copy giữ id nên chạy N lần không lỗi (lớp phụ).
 * Backup file-level `.bak-008` trước khi chạy. Sau exec: foreign_key_check.
 */
function runMigration008(db: AppDb, dbFilePath: string): void {
  if (!needsMigration008(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_008_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_008_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_008_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 008');
}
/**
 * Migration 007 — phân quyền chi tiết S4 (specs/migration-007-permissions.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v007).
 * Idempotent 2 lớp: runner detect thiếu cột permissions thì chạy (lớp chính);
 * file SQL strip block của cột đã tồn tại nên DB migrate dở vẫn chạy tiếp
 * đúng phần còn thiếu (lớp phụ — SQLite không có ADD COLUMN IF NOT EXISTS).
 * Backup file-level `.bak-007` trước khi chạy. Sau exec: foreign_key_check.
 */
function runMigration007(db: AppDb, dbFilePath: string): void {
  if (!needsMigration007(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_007_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_007_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_007_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const cols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>).map((r) => r.name),
  );
  // Neo '\n' để chỉ khớp marker dòng riêng (trong header cũng nhắc tên marker).
  const strip = (s: string, b: string, e: string): string => {
    const B = '\n-- <' + b + '>';
    const E = '\n-- <' + e + '>';
    const i = s.indexOf(B);
    const j = s.indexOf(E);
    return i < 0 || j < 0 ? s : s.slice(0, i) + s.slice(j + E.length);
  };
  let run = sql;
  if (cols.has('permissions')) run = strip(run, 'STEP1-PERMISSIONS-BEGIN', 'STEP1-PERMISSIONS-END');
  db.exec(run);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 007');
}
/**
 * Migration 006 — ca làm việc + chấm công S3 (specs/migration-006-shifts.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v006).
 * Idempotent 2 lớp: runner detect thiếu bảng shifts/attendance thì chạy
 * (lớp chính); file SQL tự thân toàn IF NOT EXISTS / WHERE NOT EXISTS nên
 * chạy lại N lần không lỗi (lớp phụ). Backup file-level `.bak-006` trước
 * khi chạy. Sau exec: foreign_key_check + smoke đủ 3 ca seed.
 */
function runMigration006(db: AppDb, dbFilePath: string): void {
  if (!needsMigration006(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_006_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_006_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_006_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 006');
  const n = (db.prepare(`SELECT COUNT(*) AS c FROM shifts`).get() as { c: number }).c;
  if (n < 3) throw new Error('Thiếu seed shifts sau migration 006');
}
/**
 * Migration 005 — hồ sơ chi tiết NV S1 (specs/migration-005-staff-profile.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v005).
 * Idempotent 2 lớp: runner detect đủ 3 cột thì skip (lớp chính);
 * file SQL strip block của cột đã tồn tại nên DB migrate dở (có cột này
 * thiếu cột kia) vẫn chạy tiếp đúng phần còn thiếu (lớp phụ — SQLite không
 * có ADD COLUMN IF NOT EXISTS). Backup file-level `.bak-005` trước khi chạy.
 */
function runMigration005(db: AppDb, dbFilePath: string): void {
  if (!needsMigration005(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_005_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_005_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_005_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const cols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>).map((r) => r.name),
  );
  // Neo '\n' để chỉ khớp marker dòng riêng (trong header cũng nhắc tên marker).
  const strip = (s: string, b: string, e: string): string => {
    const B = '\n-- <' + b + '>';
    const E = '\n-- <' + e + '>';
    const i = s.indexOf(B);
    const j = s.indexOf(E);
    return i < 0 || j < 0 ? s : s.slice(0, i) + s.slice(j + E.length);
  };
  let run = sql;
  if (cols.has('address')) run = strip(run, 'STEP1-ADDRESS-BEGIN', 'STEP1-ADDRESS-END');
  if (cols.has('start_date')) run = strip(run, 'STEP1-STARTDATE-BEGIN', 'STEP1-STARTDATE-END');
  if (cols.has('notes')) run = strip(run, 'STEP1-NOTES-BEGIN', 'STEP1-NOTES-END');
  db.exec(run);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 005');
}
/**
 * Migration 004 — đặt chỗ P4 (specs/migration-004-reservations.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v004).
 * Idempotent 2 lớp: runner detect bảng reservations thì skip (lớp chính);
 * file SQL tự thân toàn IF NOT EXISTS nên chạy lại N lần không lỗi (lớp phụ).
 * Backup file-level `.bak-004` trước khi chạy.
 */
function runMigration004(db: AppDb, dbFilePath: string): void {
  if (!needsMigration004(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_004_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_004_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_004_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 004');
}
/**
 * Migration 003 — customer pass "pending" (specs/migration-003-pass-pending.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v003).
 * Idempotent 2 lớp: runner detect 'pending' trong sqlite_master thì skip (lớp
 * chính); file SQL tự thân rebuild cùng CHECK + copy giữ id nên chạy N lần
 * không lỗi (lớp phụ). Backup file-level `.bak-003` trước khi chạy.
 */
function runMigration003(db: AppDb, dbFilePath: string): void {
  if (!needsMigration003(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_003_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_003_FILE} not found — cannot migrate existing database`);
  }

  // Checkpoint WAL trước để file copy đủ dữ liệu (giống migration-002).
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_003_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 003');
}
/**
 * Migration 002 — customer self-registration (specs/migration-002-customer.sql).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v002).
 * Idempotent: chạy N lần an toàn (STEP 1 rebuild + STEP 2 INSERT...WHERE NOT
 * EXISTS chạy lại thoải mái; STEP 3 strip khi phone đã tồn tại vì SQLite
 * không có ADD COLUMN IF NOT EXISTS).
 */
function runMigration002(db: AppDb, dbFilePath: string): void {
  if (!needsMigration002(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_002_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_002_FILE} not found — cannot migrate existing database`);
  }

  // File-level backup trước khi chạy (SQLite ALTER không sửa được CHECK nên
  // STEP 1 rebuild toàn bộ bảng roles). Checkpoint WAL trước để file copy đủ dữ liệu.
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_002_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const hasPhone =
    (db.prepare(`SELECT COUNT(*) AS c FROM pragma_table_info('users') WHERE name = 'phone'`).get() as { c: number }).c > 0;
  // Neo '\n' để chỉ khớp marker dòng riêng (trong file header cũng nhắc tên marker).
  const B = '\n-- <STEP3-PHONE-BEGIN>';
  const E = '\n-- <STEP3-PHONE-END>';
  const run = hasPhone ? sql.slice(0, sql.indexOf(B)) + sql.slice(sql.indexOf(E) + E.length) : sql;
  db.exec(run);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 002');
}

function seedBcryptPlaceholders(db: AppDb): void {
  // seed.sql ships PLACEHOLDER hashes — replace with real bcrypt hashes once.
  const placeholders = db
    .prepare(`SELECT id, username FROM users WHERE password_hash LIKE '$2b$10$PLACEHOLDER%'`)
    .all() as Array<{ id: number; username: string }>;
  const defaults: Record<string, string> = { admin: 'Admin@123', staff01: 'Staff@123' };
  const update = db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`);
  // BE-039 (gỡ C1): tài khoản seed dùng pass mặc định → KHÔNG ép đổi nữa
  // (must_change_password = 0). Khuyến nghị đổi pass mặc định bằng tay.
  const flag = db.prepare(`UPDATE users SET must_change_password = 0 WHERE id = ?`);
  for (const u of placeholders) {
    const plain = defaults[u.username] ?? 'ChangeMe@123';
    update.run(bcrypt.hashSync(plain, 10), u.id);
    try {
      flag.run(u.id);
    } catch {
      // DB rất cũ chưa migrate 010 (đường bootstrap lạ) — openDatabase sẽ
      // migrate ở lần mở sau; không chặn seed lần này.
    }
  }
}

/**
 * Migration 010 — cờ bắt buộc đổi mật khẩu mặc định (RV-002 C1 / BE-026).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v010).
 * Idempotent 2 lớp: runner detect cột must_change_password thì skip (chính);
 * exec bọc try/catch bỏ qua `duplicate column name` khi cột đã tồn tại
 * (phụ — SQLite không có ADD COLUMN IF NOT EXISTS).
 * Backup file-level `.bak-010` trước khi chạy. Sau exec: foreign_key_check.
 */
function runMigration010(db: AppDb, dbFilePath: string): void {
  if (!needsMigration010(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_010_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_010_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_010_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const cols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as Array<{ name: string }>).map((r) => r.name),
  );
  const strip = (s: string, b: string, e: string): string => {
    const B = '\n-- <' + b + '>';
    const E = '\n-- <' + e + '>';
    const i = s.indexOf(B);
    const j = s.indexOf(E);
    return i < 0 || j < 0 ? s : s.slice(0, i) + s.slice(j + E.length);
  };
  let run = sql;
  if (cols.has('must_change_password')) run = strip(run, 'STEP1-MUST-CHANGE-BEGIN', 'STEP1-MUST-CHANGE-END');
  try {
    db.exec(run);
  } catch (e) {
    if (e instanceof Error && /duplicate column name/i.test(e.message)) return;
    throw e;
  }
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 010');
}

/**
 * Migration 011 — lý do hủy/từ chối vé + bảng hoàn tiền (RV-003 M4/H7 / BE-027).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v011).
 * Idempotent 2 lớp: runner detect đủ (cột cancel_reason + bảng pass_refunds)
 * thì skip (chính); exec strip block STEP 1 khi cột đã có + bọc try/catch
 * `duplicate column name` (phụ — SQLite không có ADD COLUMN IF NOT EXISTS;
 * CREATE TABLE/INDEX toàn IF NOT EXISTS nên chạy N lần không lỗi).
 * Backup file-level `.bak-011` trước khi chạy. Sau exec: foreign_key_check.
 */
function runMigration011(db: AppDb, dbFilePath: string): void {
  if (!needsMigration011(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_011_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_011_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_011_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const cols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('monthly_passes')`).all() as Array<{ name: string }>).map((r) => r.name),
  );
  const strip = (s: string, b: string, e: string): string => {
    const B = '\n-- <' + b + '>';
    const E = '\n-- <' + e + '>';
    const i = s.indexOf(B);
    const j = s.indexOf(E);
    return i < 0 || j < 0 ? s : s.slice(0, i) + s.slice(j + E.length);
  };
  let run = sql;
  if (cols.has('cancel_reason')) run = strip(run, 'STEP1-CANCEL-REASON-BEGIN', 'STEP1-CANCEL-REASON-END');
  try {
    db.exec(run);
  } catch (e) {
    if (e instanceof Error && /duplicate column name/i.test(e.message)) return;
    throw e;
  }
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 011');
}

/**
 * Migration 012 — thống nhất luồng giữ chỗ pending → completed (BE-029 RV04-12).
 * DB cũ có row status='active' (flow cũ pending→active→completed, code hiện tại
 * không còn sinh 'active' — check-in consume pending → completed trực tiếp)
 * → chuyển về 'completed' để quota/filter pending-only nhất quán.
 * Idempotent: chạy N lần OK (lần 2 không còn row → skip, không backup).
 * Backup file-level `.bak-012` chỉ khi có row cần migrate. Sau exec: foreign_key_check.
 */
function needsMigration012(db: AppDb): boolean {
  try {
    const n = (db.prepare(`SELECT COUNT(*) AS c FROM reservations WHERE status = 'active'`).get() as { c: number }).c;
    return n > 0;
  } catch {
    // Bảng chưa có (DB rất cũ) → runMigration004 lo tạo trước, skip ở đây.
    return false;
  }
}

function runMigration012(db: AppDb, dbFilePath: string): void {
  if (!needsMigration012(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_012_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_012_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_012_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 012');
}

/**
 * Migration 014 — BE-038 (P2 tiền đưa/thối + P3 ghi chú lệch).
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v014).
 * Idempotent 3 lớp: runner detect thiếu cột (chính); strip block STEP của
 * cột đã tồn tại (phụ — SQLite không có ADD COLUMN IF NOT EXISTS); exec bọc
 * try/catch bỏ qua `duplicate column name` (phụ).
 * Backup file-level `.bak-014` trước khi chạy. Sau exec: foreign_key_check.
 */
function needsMigration014(db: AppDb): boolean {
  // Bảng chưa có (DB rất cũ) → false, để schema/bootstrap lo tạo trước.
  try {
    const payCols = db.prepare(`SELECT name FROM pragma_table_info('payments')`).all() as Array<{ name: string }>;
    const names = new Set(payCols.map((c) => c.name));
    if (!names.has('tendered_amount') || !names.has('change_amount')) return payCols.length > 0;
    const attCols = db.prepare(`SELECT name FROM pragma_table_info('attendance')`).all() as Array<{ name: string }>;
    if (attCols.length === 0) return false; // bảng chưa có → migration-006 lo
    return !attCols.some((c) => c.name === 'variance_note');
  } catch {
    return false;
  }
}

function runMigration014(db: AppDb, dbFilePath: string): void {
  if (!needsMigration014(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_014_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_014_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_014_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  const payCols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('payments')`).all() as Array<{ name: string }>).map((r) => r.name),
  );
  let attCols = new Set<string>();
  try {
    attCols = new Set(
      (db.prepare(`SELECT name FROM pragma_table_info('attendance')`).all() as Array<{ name: string }>).map((r) => r.name),
    );
  } catch {
    // bảng chưa có — migration-006 chạy trước đã tạo; giữ set rỗng để chạy full
  }
  const strip = (s: string, b: string, e: string): string => {
    const B = '\n-- <' + b + '>';
    const E = '\n-- <' + e + '>';
    const i = s.indexOf(B);
    const j = s.indexOf(E);
    return i < 0 || j < 0 ? s : s.slice(0, i) + s.slice(j + E.length);
  };
  let run = sql;
  if (payCols.has('tendered_amount')) run = strip(run, 'STEP1-TENDERED-BEGIN', 'STEP1-TENDERED-END');
  if (payCols.has('change_amount')) run = strip(run, 'STEP2-CHANGE-BEGIN', 'STEP2-CHANGE-END');
  if (attCols.has('variance_note')) run = strip(run, 'STEP3-VARIANCE-NOTE-BEGIN', 'STEP3-VARIANCE-NOTE-END');
  try {
    db.exec(run);
  } catch (e) {
    if (e instanceof Error && /duplicate column name/i.test(e.message)) return;
    throw e;
  }
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 014');
}

/**
 * Migration 015 — BE-043 (Phase BE-D1, pb-sync-plan.md §2.2).
 * 3 bảng mới nền sync: `sync_outbox` + `sync_state` + `sync_idmap`.
 * Chỉ chạy cho DB đã tồn tại (DB mới dùng schema.sql đã gộp v015).
 * Idempotent 2 lớp: runner detect thiếu 1 trong 3 bảng thì chạy (chính);
 * file SQL tự thân toàn IF NOT EXISTS nên chạy N lần không lỗi (phụ).
 * Backup file-level `.bak-015` trước khi chạy. Sau exec: foreign_key_check.
 */
function needsMigration015(db: AppDb): boolean {
  for (const t of ['sync_outbox', 'sync_state', 'sync_idmap']) {
    const row = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(t) as { name: string } | undefined;
    if (!row) return true;
  }
  return false;
}

function runMigration015(db: AppDb, dbFilePath: string): void {
  if (!needsMigration015(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_015_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_015_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_015_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 015');
}

/**
 * Migration 013 — sửa tên khu có dấu (BE-036 nối FE-040).
 * DB cũ seed thiếu dấu (`Khu A - O to`, …) → đổi sang chuẩn có dấu
 * (`Khu A - Ô Tô`, `Khu B - Xe Máy`, `Khu C - Hỗn Hợp`).
 * Chỉ đổi đúng 3 giá trị seed cũ (match theo `name` cũ) — khu user tự đặt
 * tên KHÔNG đụng. Idempotent: đã đúng hết → skip, không backup;
 * còn row sai → backup `.bak-013` rồi UPDATE. Sau exec: foreign_key_check.
 */
function needsMigration013(db: AppDb): boolean {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS c FROM parking_zones WHERE name IN ('Khu A - O to', 'Khu B - Xe may', 'Khu C - Hon hop')`,
      )
      .get() as { c: number };
    return row.c > 0;
  } catch {
    // Bảng chưa có (DB rất cũ) → bootstrap/schema lo tạo trước, skip ở đây.
    return false;
  }
}

function runMigration013(db: AppDb, dbFilePath: string): void {
  if (!needsMigration013(db)) return;

  const dirSpecs = specsDir();
  const migPath = path.join(dirSpecs, MIGRATION_013_FILE);
  if (!fs.existsSync(migPath)) {
    throw new Error(`${MIGRATION_013_FILE} not found — cannot migrate existing database`);
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbFilePath, `${dbFilePath}${MIGRATION_013_BACKUP_SUFFIX}`);

  const sql = fs.readFileSync(migPath, 'utf8');
  db.exec(sql);
  const bad = db.pragma('foreign_key_check');
  if (Array.isArray(bad) && bad.length > 0) throw new Error('FK violation sau migration 013');
}

export function openDatabase(dbFilePath: string): AppDb {
  const dir = path.dirname(dbFilePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db: AppDb = new Database(dbFilePath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');

  if (needsSchema(db)) {
    const dirSpecs = specsDir();
    const schema = fs.readFileSync(path.join(dirSpecs, SCHEMA_FILE), 'utf8');
    const seed = fs.readFileSync(path.join(dirSpecs, SEED_FILE), 'utf8');
    db.exec(schema);
    db.exec(seed);
    seedBcryptPlaceholders(db);
  } else {
    // Cheap safety: pragmas every connection + backfill any leftover placeholder.
    // DB cũ: chạy migration 002 → 003 → 004 idempotent (mới + cũ đều OK).
    runMigration002(db, dbFilePath);
    runMigration003(db, dbFilePath);
    runMigration004(db, dbFilePath);
    runMigration005(db, dbFilePath);
    runMigration006(db, dbFilePath);
    runMigration007(db, dbFilePath);
    runMigration008(db, dbFilePath);
    runMigration009(db, dbFilePath);
    runMigration010(db, dbFilePath);
    runMigration011(db, dbFilePath);
    runMigration012(db, dbFilePath);
    runMigration013(db, dbFilePath);
    runMigration014(db, dbFilePath);
    runMigration015(db, dbFilePath);
    seedBcryptPlaceholders(db);
  }
  // RV-001 note 5: startup sweep — vé quá hạn active → expired để `passes:list
  // {status:'active'}` và UI không hiện vé hết hạn. Billing date-check
  // (findValidPass/preview) giữ nguyên, không đụng.
  sweepExpiredPasses(db);
  // P4 (BE-011): startup sweep — pending quá expires_at → expired + spot giữ
  // về 'available' (cùng transaction trong sweepExpiredReservations).
  sweepExpiredReservations(db);
  return db;
}

/** Flip stale `active` passes to `expired`. Idempotent; safe to run on every open. */
function sweepExpiredPasses(db: AppDb): void {
  db.prepare(
    `UPDATE monthly_passes SET status = 'expired' WHERE status = 'active' AND end_date < date('now')`,
  ).run();
}

/**
 * P4 sweep (BE-011, BE-019 24/24; BE-029 RV04-04/05/08: GIỜ TƯỜNG LOCAL):
 * `pending` quá `expires_at` (= giờ kết thúc + 20p, datetime tường local đầy đủ,
 * qua đêm tràn ngày) → `expired`, đồng thời trả spot đã giữ (`reserved` của
 * chính row đó) về `available` trong CÙNG 1 transaction.
 * So sánh `expires_at < <giờ tường local hiện tại>` (param, default = giờ quầy
 * lúc gọi) — KHÔNG dùng `datetime('now')` UTC nữa (lệch ~7h giờ VN).
 * Idempotent; gọi khi mở app + đầu handler `customer:reservations` + trước
 * mỗi check-in. Guard `status = 'reserved'` lúc trả spot để không đụng ô đã
 * được consume (reserved → occupied lúc check-in bằng mã) hay tái sử dụng.
 * KHÔNG giới hạn khung giờ — sweep thuần theo `expires_at` nên đúng cả đặt qua đêm.
 */
export function sweepExpiredReservations(db: AppDb, nowLocal?: string): number {
  const cmp = nowLocal ?? localNowStr();
  // BE-045 D3: đọc lot + device NGOÀI transaction (getOrCreateDeviceId có thể ghi
  // settings; lot chỉ đọc). Guard: bảng sync_outbox có thể chưa tồn tại (DB cũ /
  // test cũ) → enqueue bọc try/catch để sweep không bao giờ fail vì sync.
  const lot = getPbParkingLot(db);
  let deviceId = '';
  try {
    deviceId = getOrCreateDeviceId(db);
  } catch {
    deviceId = '';
  }
  const tx = db.transaction(() => {
    const stale = db
      .prepare(`SELECT * FROM reservations WHERE status = 'pending' AND expires_at < ?`)
      .all(cmp) as Reservation[];
    if (stale.length === 0) return 0;
    const mark = db.prepare(`UPDATE reservations SET status = 'expired' WHERE id = ?`);
    const free = db.prepare(`UPDATE parking_spots SET status = 'available' WHERE id = ? AND status = 'reserved'`);
    for (const r of stale) {
      mark.run(r.id);
      if (r.spot_id !== null) free.run(r.spot_id);
      // BE-045 D3: đẩy trạng thái `expired` lên PB (cùng transaction, idempotent).
      if (deviceId) {
        try {
          enqueueReservationUpsert(db, { ...r, status: 'expired' }, lot, deviceId);
        } catch {
          // sync_outbox chưa migrate / lỗi enqueue → bỏ qua, sweep vẫn thành công.
        }
      }
    }
    return stale.length;
  });
  return tx();
}

/** Default DB location: <userData>/parking.db in packaged app, ./data/parking.db in dev. */
export function defaultDbPath(userDataPath?: string): string {
  if (userDataPath) return path.join(userDataPath, 'parking.db');
  return path.join(process.cwd(), 'data', 'parking.db');
}

-- ============================================================================
-- Migration 010 — bắt buộc đổi mật khẩu mặc định (nối RV-002 C1 / BE-026)
-- File: specs/migration-010-must-change-password.sql
-- ----------------------------------------------------------------------------
-- Mục tiêu: `users` + 1 cột NOT NULL DEFAULT 0
--   `must_change_password` INTEGER CHECK 0/1 (0 = bình thường, 1 = phải đổi
--   mật khẩu mặc định trước khi dùng app).
--   * Seed/admin reset pass cho người khác → backend SET 1 (ép đổi ở login sau).
--   * Tự đổi pass thành công (users:update self + new_password) → backend SET 0.
--   * Khi cờ = 1, mọi IPC (trừ auth:me/login/resume/logout + users:update tự
--     đổi pass) đều bị chặn ở tầng register() với message Việt.
--
-- CÁCH CHẠY (dành cho @node-developer — migration runner):
--   * DB mới (bootstrap schema.sql đã gộp v010): KHÔNG chạy file này — runner
--     detect cột `must_change_password` trong `pragma_table_info('users')`
--     thì skip, không backup.
--   * DB đã có dữ liệu (thiếu cột): checkpoint WAL + copy file parking.db ->
--     parking.db.bak-010, rồi db.exec() nguyên file. 1 câu ALTER + 1 UPDATE
--     backfill placeholder (an toàn trên DB có dữ liệu).
--
-- IDEMPOTENT 2 lớp (giống 009):
--   (a) Runner detect cột đã tồn tại thì skip (lớp chính).
--   (b) Runner bọc exec: lỗi `duplicate column name` (chạy dở/check race) thì
--       bỏ qua, coi như đã migrate (lớp phụ — SQLite không có
--       ADD COLUMN IF NOT EXISTS).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 0 — backup (LÀM TAY / RUNNER TRƯỚC KHI CHẠY, không phải câu SQL):
--   copy parking.db -> parking.db.bak-010
-- ----------------------------------------------------------------------------

-- <STEP1-MUST-CHANGE-BEGIN>
-- ----------------------------------------------------------------------------
-- STEP 1 — users.must_change_password (NOT NULL DEFAULT 0, CHECK 0/1).
-- NOT NULL + DEFAULT 0 để row cũ (không backfill riêng) mặc định 0 =
-- không ép đổi, trừ tài khoản còn dùng hash seed placeholder (STEP 2 bật 1).
-- ----------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1));
-- <STEP1-MUST-CHANGE-END>

-- ----------------------------------------------------------------------------
-- STEP 2 — backfill: tài khoản còn hash seed placeholder → ép đổi (1).
-- DB đã migrate 009 nhưng chưa ai login đổi pass vẫn còn placeholder khi
-- seedBcryptPlaceholders chưa chạy (vd DB copy tay). An toàn chạy N lần.
-- ----------------------------------------------------------------------------
UPDATE users SET must_change_password = 1 WHERE password_hash LIKE '$2b$10$PLACEHOLDER%';

-- ============================================================================
-- ROLLBACK (làm tay): ưu tiên restore file parking.db.bak-010 đè parking.db
--   rồi mở app lại (runner detect thiếu cột → migrate lại từ đầu).
--   SQLite >= 3.35 cũng hỗ trợ ALTER TABLE users DROP COLUMN must_change_password;
-- Dữ liệu mất: cờ ép đổi đã bật sau migration (user về lại 0 = không bị ép —
--   chấp nhận được, admin bật lại bằng reset pass).
-- ============================================================================

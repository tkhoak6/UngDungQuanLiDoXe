-- ============================================================================
-- Migration 011 — lý do hủy/từ chối vé + bảng hoàn tiền (nối RV-003 M4/H7,
-- BE-027)
-- File: specs/migration-011-pass-cancel-reason.sql
-- ----------------------------------------------------------------------------
-- Mục tiêu:
--   (1) `monthly_passes` + 1 cột NULLABLE `cancel_reason` TEXT để persist lý do
--       hủy/từ chối vé (ca sau tra lại được — M4). NULL = hủy không ghi lý do
--       (mọi row cũ, không backfill — đúng ngữ nghĩa ngay).
--   (2) Bảng mới `pass_refunds` lưu bản ghi hoàn tiền / bút toán điều chỉnh khi
--       hủy vé active đã thu (H7). Bảng RIÊNG thay vì chèn payment âm để giữ
--       nguyên `payments` append-only + `v_revenue_daily` (đối soát trừ tay qua
--       bảng này ở quầy).
--
--   * Quy tắc "hủy active đã thu bắt buộc reason + refund_method + refund_amount"
--     và "expired/suspended không cho hủy" ÉP Ở APP
--     (`src/main/ipc-handlers.ts` handler `passes:cancel`), DB giữ TEXT thuần
--     (cùng quy ước `users.address`/`notes` v005: max-length validate ở app,
--     không CHECK) để migration chỉ là ALTER + CREATE an toàn trên DB đang
--     có dữ liệu.
--   * KHÔNG đổi cột/bảng khác, KHÔNG seed, KHÔNG đụng index/trigger hiện có.
--
-- CÁCH CHẠY (dành cho @node-developer — migration runner):
--   * DB mới (bootstrap schema.sql đã gộp v011): KHÔNG chạy file này — runner
--     detect (cột `cancel_reason` + bảng `pass_refunds`) đủ thì skip, không backup.
--   * DB đã có dữ liệu (thiếu 1 trong 2): checkpoint WAL + copy file parking.db ->
--     parking.db.bak-011, rồi db.exec() phần còn thiếu (strip block STEP 1 khi
--     cột đã tồn tại — SQLite không có ADD COLUMN IF NOT EXISTS).
--
-- IDEMPOTENT 2 lớp (giống DB-005/007/010):
--   (a) Runner detect đủ 2 điều kiện thì skip (lớp chính).
--   (b) Runner bọc exec: lỗi `duplicate column name` (chạy dở/check race) thì
--       bỏ qua, coi như đã migrate (lớp phụ); CREATE TABLE/INDEX toàn
--       IF NOT EXISTS nên chạy N lần không lỗi.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 0 — backup (LÀM TAY / RUNNER TRƯỚC KHI CHẠY, không phải câu SQL):
--   copy parking.db -> parking.db.bak-011
-- ----------------------------------------------------------------------------

-- <STEP1-CANCEL-REASON-BEGIN>
-- STEP 1 — thêm cột lý do hủy/từ chối vé (NULLABLE — row cũ đọc ra `null`,
-- đúng ngữ nghĩa "hủy không ghi lý do", không backfill).
ALTER TABLE monthly_passes ADD COLUMN cancel_reason TEXT NULL;
-- <STEP1-CANCEL-REASON-END>

-- STEP 2 — bảng hoàn tiền / bút toán điều chỉnh (append-only như payments:
-- KHÔNG update/delete từ app; hủy vé active đã thu = INSERT 1 row ở đây
-- trong CÙNG transaction với UPDATE pass → cancelled).
CREATE TABLE IF NOT EXISTS pass_refunds (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  monthly_pass_id INTEGER NOT NULL REFERENCES monthly_passes(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount          INTEGER NOT NULL CHECK (amount >= 0), -- VND hoàn (0 = bút toán điều chỉnh không hoàn tiền mặt)
  payment_method  TEXT NOT NULL DEFAULT 'cash'
                  CHECK (payment_method IN ('cash', 'transfer', 'card', 'e_wallet')),
  reason          TEXT NOT NULL DEFAULT '', -- copy lý do hủy lúc nhập (đối soát ca)
  refunded_at     TEXT NOT NULL DEFAULT (datetime('now')),
  created_by      INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_refunds_pass ON pass_refunds(monthly_pass_id);

-- ============================================================================
-- ROLLBACK (làm tay): ưu tiên restore file parking.db.bak-011 đè parking.db
--   rồi mở app lại (runner detect thiếu cột/bảng → migrate lại từ đầu).
-- Dữ liệu mất (cách này): mọi cancel_reason + pass_refunds đã nhập sau
--   migration (chấp nhận được — nghiệp vụ mới, chưa có dữ liệu lịch sử).
-- ============================================================================

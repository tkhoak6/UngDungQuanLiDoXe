-- Migration 014 — BE-038 (payment-upgrade.md §3 BE-3/BE-4: P2 tiền đưa/thối + P3 ghi chú lệch).
-- DB cũ: thêm 2 cột nullable vào payments + 1 cột nullable vào attendance.
-- DB mới: bootstrap specs/schema.sql đã gộp v014 (runner detect đủ thì skip).
-- Idempotent 3 lớp:
--   (1) runner needsMigration014() detect thiếu cột thì chạy, đủ → skip (không backup);
--   (2) strip block STEP của cột đã tồn tại (SQLite không có ADD COLUMN IF NOT EXISTS);
--   (3) exec bọc try/catch bỏ qua `duplicate column name` khi cột đã có (race/check dở).
-- Backup file-level `.bak-014` trước khi chạy. Sau exec: foreign_key_check.

-- <STEP1-TENDERED-BEGIN>
ALTER TABLE payments ADD COLUMN tendered_amount INTEGER NULL CHECK (tendered_amount IS NULL OR tendered_amount >= 0);
-- <STEP1-TENDERED-END>

-- <STEP2-CHANGE-BEGIN>
ALTER TABLE payments ADD COLUMN change_amount INTEGER NULL CHECK (change_amount IS NULL OR change_amount >= 0);
-- <STEP2-CHANGE-END>

-- <STEP3-VARIANCE-NOTE-BEGIN>
ALTER TABLE attendance ADD COLUMN variance_note TEXT NULL;
-- <STEP3-VARIANCE-NOTE-END>

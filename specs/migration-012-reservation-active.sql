-- Migration 012 — thống nhất luồng giữ chỗ pending → completed (BE-029 RV04-12).
--
-- BỐI CẢNH: flow cũ ghi `pending → active → completed` nhưng code hiện tại
-- (sessions:check-in consume mã) đi `pending → completed` trực tiếp, không bao
-- giờ sinh `active`. Row `active` còn sót trong DB cũ làm quota/filter
-- `pending|active` mồ côi + UI rơi vào nhãn "Đã hủy" sai.
--
-- HÀNH ĐỘNG: chuyển mọi `active` về `completed` (= đã dùng xong, khớp semantics
-- consume lúc check-in). Idempotent — chạy N lần an toàn.
-- Backup file-level: db.ts copy `parking.db` → `parking.db.bak-012` trước exec.
-- CHECK `status IN ('pending','active',...)` giữ nguyên để tương thích ngược.

UPDATE reservations SET status = 'completed' WHERE status = 'active';

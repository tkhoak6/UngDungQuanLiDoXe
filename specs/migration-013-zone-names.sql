-- Migration 013 — sửa tên khu có dấu (BE-036 nối FE-040).
--
-- BỐI CẢNH: seed cũ ghi tên khu thiếu dấu (`Khu A - O to`, `Khu B - Xe may`,
-- `Khu C - Hon hop`) nên DB đã cài hiển thị legend sai chính tả.
-- CHUẨN CHỮ (FE-040): 'Khu A - Ô Tô', 'Khu B - Xe Máy', 'Khu C - Hỗn Hợp'.
--
-- HÀNH ĐỘNG: UPDATE đúng 3 giá trị seed cũ → tên mới có dấu, match theo `name`
-- cũ (KHÔNG match theo code/id để khu do user tự đặt tên — kể cả trùng
-- code A/B/C đã bị admin đổi tên — KHÔNG bị đụng). Tên đã đúng dấu rồi thì
-- WHERE không khớp → no-op. Idempotent — chạy N lần an toàn.
-- Backup file-level: db.ts copy `parking.db` → `parking.db.bak-013` trước exec
-- (chỉ khi còn row cần sửa; đã đúng hết → skip, không backup).

UPDATE parking_zones SET name = 'Khu A - Ô Tô' WHERE name = 'Khu A - O to';
UPDATE parking_zones SET name = 'Khu B - Xe Máy' WHERE name = 'Khu B - Xe may';
UPDATE parking_zones SET name = 'Khu C - Hỗn Hợp' WHERE name = 'Khu C - Hon hop';

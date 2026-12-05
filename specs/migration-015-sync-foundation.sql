-- Migration 015 — BE-043 (Phase BE-D1, pb-sync-plan.md §2.2 + §3):
-- Nền outbox 2 chiều (desktop SQLite ↔ PocketBase). DB cũ: runner
-- needsMigration015() detect thiếu 1 trong 3 bảng thì chạy file này.
-- DB mới: bootstrap specs/schema.sql đã gộp v015 (runner detect đủ thì skip).
-- Idempotent 2 lớp:
--   (1) runner detect đủ 3 bảng thì skip (không backup);
--   (2) file SQL tự thân toàn CREATE TABLE/INDEX IF NOT EXISTS nên chạy N lần không lỗi.
-- Backup file-level `.bak-015` trước khi chạy. Sau exec: foreign_key_check.
-- KHÔNG đụng bảng nghiệp vụ hiện có; rollback = xóa 3 bảng mới.

CREATE TABLE IF NOT EXISTS sync_outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity      TEXT NOT NULL CHECK (entity IN (
    'users','zones','spots','vehicles','customers','passes','pass_refunds',
    'sessions','payments','reservations','shifts','attendance')),
  entity_id   INTEGER NOT NULL,          -- id local của row nguồn
  op          TEXT NOT NULL CHECK (op IN ('upsert','delete')),
  payload     TEXT NOT NULL DEFAULT '{}', -- JSON snapshot đã map sang shape server
  device_id   TEXT NOT NULL DEFAULT '',   -- định danh máy quầy (§2.3 echo-skip)
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at   TEXT NULL,                  -- NULL = chưa đẩy
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON sync_outbox(synced_at, id);

CREATE TABLE IF NOT EXISTS sync_state (
  entity    TEXT PRIMARY KEY,  -- 'zones','spots','vehicles','passes','sessions',...
  last_pull TEXT NULL,         -- updated (server) lớn nhất đã pull, ISO8601
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sync_idmap (
  entity    TEXT NOT NULL,
  local_id  INTEGER NOT NULL,
  remote_id TEXT NOT NULL,
  PRIMARY KEY (entity, local_id),
  UNIQUE (entity, remote_id)
);

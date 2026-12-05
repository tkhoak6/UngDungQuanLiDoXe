-- ============================================================================
-- Parking Management — SQLite schema (Electron + better-sqlite3, file: parking.db)
-- ----------------------------------------------------------------------------
-- Conventions:
--   * PK: INTEGER PRIMARY KEY AUTOINCREMENT
--   * Datetime: TEXT in ISO8601 UTC ("YYYY-MM-DD HH:MM:SS"), default datetime('now')
--   * Money: INTEGER in VND (no decimals — avoids REAL rounding errors)
--   * Booleans: INTEGER 0/1 with CHECK
--   * Enable FK enforcement on every connection: PRAGMA foreign_keys = ON;
--   * WAL mode recommended for Electron: PRAGMA journal_mode = WAL;
--   * Version history (gộp trực tiếp vào schema cho DB mới; DB cũ chạy migration
--     tương ứng trong specs/migration-*.sql):
--     - v001: schema gốc (roles admin/staff/guest, users chưa có phone).
--     - v002 (migration-002-customer): roles CHECK + 'customer' (+ role row id=4),
--       users.phone TEXT + UNIQUE INDEX idx_users_phone (NULL distinct).
--     - v003 (migration-003-pass-pending): monthly_passes.status CHECK
--       + 'pending' (P3 customer tự đăng ký → pending, staff thu tiền → active).
--     - v004 (migration-004-reservations): bảng mới `reservations` (P4 đặt chỗ
--       trong ngày, khung 1–4h, mã R-YYYYMMDD-####, status
--       pending/active/completed/cancelled/expired).
--     - v005 (migration-005-staff-profile): users + 3 cột NULLABLE `address`,
--       `start_date` (YYYY-MM-DD), `notes` (hồ sơ NV S1 staff-area.md;
--       tương thích ngược, không backfill; phone đã có từ v002).
--     - v006 (migration-006-shifts): 2 bảng mới `shifts` (3 ca seed
--       MORNING 06:00–14:00 / AFTERNOON 14:00–22:00 / NIGHT 22:00–06:00+1,
--       work_date = ngày bắt đầu ca) + `attendance` (1 NV × 1 ca × 1 ngày
--       1 row, gộp chấm công + tiền đầu/cuối + bàn giao, đối soát lệch
--       Warning không chặn; staff-area.md S3).
--     - v007 (migration-007-permissions): users + 1 cột NULLABLE
--       `permissions` TEXT (JSON 5 flags S4 staff-area.md:
--       checkin/pass_sale/report_self/profile_self/reservation, 0|1;
--       NULL = full staff cũ, tương thích ngược, không backfill).
--     - v008 (migration-008-reservations-24h): nới 3 CHECK bảng `reservations`
--       → giữ chỗ 24/24 + qua đêm (BE-019): BỎ khung 06:00–22:00,
--       `end != start` (end < start = qua đêm), duration qua đêm
--       `CASE ... BETWEEN 900 AND 14400` (15p–4h).
--     - v009 (migration-009-discount-reason): `parking_sessions` + 1 cột NULLABLE
--       `discount_reason` TEXT (lý do giảm giá lúc check-out, FE-030 C4/BE-025;
--       NULL = không giảm; giảm >0 bắt buộc non-empty ≤200 ký tự ở app;
--       DB giữ TEXT thuần như `address`/`notes`, không CHECK).
--     - v010 (migration-010-must-change-password): users + 1 cột NOT NULL
--       DEFAULT 0 `must_change_password` INTEGER CHECK 0/1 (RV-002 C1/BE-026:
--       seed/admin reset → 1, tự đổi pass → 0; khi = 1 mọi IPC trừ đổi pass
--       đều bị chặn ở tầng register).
--     - v011 (migration-011-pass-cancel-reason): monthly_passes + 1 cột NULLABLE
--       `cancel_reason` TEXT (BE-027/RV-003 M4: persist lý do hủy/từ chối vé,
--       NULL = hủy không ghi lý do) + bảng mới `pass_refunds` (H7: bản ghi hoàn
--       tiền/bút toán điều chỉnh khi hủy vé active đã thu — bảng riêng để giữ
--       nguyên `payments` append-only + `v_revenue_daily`).
--     - v015 (migration-015-sync-foundation): 3 bảng mới nền sync 2 chiều
--       `sync_outbox` (push) + `sync_state` (con trỏ pull) + `sync_idmap`
--       (map id local ↔ remote) — BE-043 Phase BE-D1 (pb-sync-plan.md §2.2).
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- 1. roles — admin / staff / guest (read-only) / customer (tự đăng ký bằng SĐT)
--    v002: CHECK thêm 'customer'. DB mới nhận sẵn role row id=4 bên dưới;
--    DB cũ lấy qua specs/migration-002-customer.sql (STEP 1 + STEP 2).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE CHECK (name IN ('admin', 'staff', 'guest', 'customer')),
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- v002: role tham chiếu cho users customer trên DB mới (fresh install).
-- Id 4 cố định để khớp quy ước seed 1/2/3; chạy lại không trùng (DO NOTHING).
-- App resolve role_id bằng name ('customer'), không hardcode id.
INSERT INTO roles (id, name, description) VALUES
  (4, 'customer', 'Tự đăng ký bằng SĐT: username = SĐT, đăng nhập như user thường')
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. users — nhân sự hệ thống + khách tự đăng ký. Guest KHÔNG cần row (read-only).
--    v002: + phone (khách bắt buộc duy nhất ở tầng app; staff/admin cũ NULL được).
--    v005: + address/start_date/notes NULLABLE (hồ sơ NV S1; staff cũ NULL được,
--      UI hiện "—"; format/limit validate ở app, DB giữ TEXT thuần).
--    v007: + permissions TEXT NULL (JSON 5 flags S4: checkin/pass_sale/
--      report_self/profile_self/reservation 0|1; NULL = full staff cũ;
--      parse + whitelist + normalize ở app, DB giữ TEXT thuần).
--    v010: + must_change_password INTEGER NOT NULL DEFAULT 0 CHECK 0/1
--      (RV-002 C1/BE-026: seed/admin reset → 1, tự đổi pass → 0).
--    Quy ước customer: username = SĐT (login-by-username hiện có, không sửa login),
--    full_name = họ tên, role_id -> roles('customer').
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE CHECK (length(username) >= 3),
  password_hash TEXT NOT NULL, -- bcrypt hash. NEVER plaintext.
  full_name     TEXT NOT NULL DEFAULT '',
  phone         TEXT, -- v002: SĐT (UNIQUE qua idx_users_phone; NULL cho staff/admin cũ)
  address       TEXT, -- v005 S1: địa chỉ, optional, max 255 ở app
  start_date    TEXT, -- v005 S1: ngày vào làm 'YYYY-MM-DD', optional, <= today ở app
  notes         TEXT, -- v005 S1: ghi chú nội bộ, optional, max 500 ở app, admin-only
  permissions   TEXT, -- v007 S4: JSON 5 flags per-user, NULL = full staff cũ
  must_change_password INTEGER NOT NULL DEFAULT 0 -- v010 C1: 1 = phải đổi pass mặc định
                      CHECK (must_change_password IN (0, 1)),
  role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ----------------------------------------------------------------------------
-- 3. parking_zones — khu vực đỗ xe (full config: sức chứa, loại xe, giá, on/off)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parking_zones (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  code                 TEXT NOT NULL UNIQUE CHECK (length(code) <= 10), -- vd: 'A','B','C'
  name                 TEXT NOT NULL,                                   -- vd: 'Khu A - Ô Tô'
  vehicle_type_allowed TEXT NOT NULL CHECK (vehicle_type_allowed IN ('car', 'motorbike', 'both')),
  capacity             INTEGER NOT NULL CHECK (capacity > 0 AND capacity <= 2000), -- max 2000 theo spec UI (stepper)
  price_per_hour       INTEGER NOT NULL CHECK (price_per_hour >= 0),    -- VND
  price_per_day        INTEGER NOT NULL CHECK (price_per_day >= 0),     -- VND (áp khi >= 12h hoặc qua ngày, do app quyết)
  is_active            INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ----------------------------------------------------------------------------
-- 4. parking_spots — chỗ đỗ vật lý trong zone. Cặp (zone_id, spot_number) duy nhất.
--    status do app cập nhật khi check-in/out; KHÔNG dùng trigger ẩn.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parking_spots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id     INTEGER NOT NULL REFERENCES parking_zones(id) ON DELETE CASCADE ON UPDATE CASCADE,
  spot_number TEXT NOT NULL, -- vd: 'A-01'. Unique theo zone để dễ đánh lại số.
  status      TEXT NOT NULL DEFAULT 'available'
              CHECK (status IN ('available', 'occupied', 'reserved', 'maintenance')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (zone_id, spot_number)
);

-- ----------------------------------------------------------------------------
-- 5. vehicles — xe đã từng gửi (nhận diện bằng biển số). Không xóa cứng (lịch sử).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vehicles (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  license_plate TEXT NOT NULL UNIQUE CHECK (length(license_plate) >= 2), -- chuẩn hóa UPPERCASE ở app
  vehicle_type  TEXT NOT NULL CHECK (vehicle_type IN ('car', 'motorbike')),
  owner_name    TEXT NOT NULL DEFAULT '',
  owner_phone   TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ----------------------------------------------------------------------------
-- 6. monthly_passes — vé tháng gắn với 1 xe (+ zone cố định hoặc mọi zone).
--    v003: status CHECK thêm 'pending' (P3: khách tự đăng ký → pending;
--    staff xác nhận khi thu tiền tại quầy → active, hoặc → cancelled).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS monthly_passes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_code    TEXT NOT NULL UNIQUE, -- vd: 'MT-2026-0001', app tự sinh
  vehicle_id   INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  zone_id      INTEGER NULL REFERENCES parking_zones(id) ON DELETE SET NULL ON UPDATE CASCADE, -- NULL = mọi zone
  customer_name  TEXT NOT NULL CHECK (length(customer_name) >= 1),
  customer_phone TEXT NOT NULL DEFAULT '',
  start_date   TEXT NOT NULL, -- ISO8601 ngày bắt đầu (YYYY-MM-DD)
  end_date     TEXT NOT NULL, -- ISO8601 ngày kết thúc
  price        INTEGER NOT NULL CHECK (price >= 0), -- VND
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('pending', 'active', 'expired', 'cancelled', 'suspended')),
  cancel_reason TEXT NULL, -- v011 BE-027 M4: lý do hủy/từ chối vé (app persist;
               -- NULL = hủy không ghi lý do; DB giữ TEXT thuần, không CHECK)
  created_by   INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (end_date > start_date)
);

-- ----------------------------------------------------------------------------
-- 7. parking_sessions — vé/lượt gửi (check-in tạo row 'parked', check-out chốt phí).
--    Xe dùng vé tháng còn hiệu lực => total_fee = 0, monthly_pass_id trỏ sang pass.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parking_sessions (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code          TEXT NOT NULL UNIQUE, -- vd: 'T-20261016-0001', app tự sinh
  vehicle_id           INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  spot_id              INTEGER NULL REFERENCES parking_spots(id) ON DELETE SET NULL ON UPDATE CASCADE,
  zone_id              INTEGER NOT NULL REFERENCES parking_zones(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  monthly_pass_id      INTEGER NULL REFERENCES monthly_passes(id) ON DELETE SET NULL ON UPDATE CASCADE,
  check_in_at          TEXT NOT NULL DEFAULT (datetime('now')),
  check_out_at         TEXT NULL,
  status               TEXT NOT NULL DEFAULT 'parked'
                       CHECK (status IN ('parked', 'completed', 'cancelled')),
  hourly_rate_applied  INTEGER NOT NULL CHECK (hourly_rate_applied >= 0), -- snapshot giá zone tại check-in
  daily_rate_applied   INTEGER NOT NULL CHECK (daily_rate_applied >= 0),  -- snapshot giá zone tại check-in
  total_fee            INTEGER NULL CHECK (total_fee IS NULL OR total_fee >= 0), -- chốt khi check-out
  discount_amount      INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  discount_reason      TEXT NULL, -- v009 BE-025: lý do giảm giá (FE-030 C4, đối soát ca);
                       -- NULL = không giảm; giảm >0 bắt buộc non-empty ≤200 ở app
                       -- (DB giữ TEXT thuần như address/notes, không CHECK)
  created_by           INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  closed_by            INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (check_out_at IS NULL OR check_out_at > check_in_at),
  CHECK (status != 'parked' OR check_out_at IS NULL) -- xe đang đỗ thì chưa có giờ ra
);

-- ----------------------------------------------------------------------------
-- 8. payments — giao dịch thu phí (append-only: KHÔNG update/delete từ app).
--    Một session hoặc một vé tháng phải được trỏ tới (ít nhất 1 trong 2 NOT NULL).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      INTEGER NULL REFERENCES parking_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  monthly_pass_id INTEGER NULL REFERENCES monthly_passes(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount          INTEGER NOT NULL CHECK (amount >= 0), -- VND thực thu
  payment_method  TEXT NOT NULL DEFAULT 'cash'
                  CHECK (payment_method IN ('cash', 'transfer', 'card', 'e_wallet')),
  paid_at         TEXT NOT NULL DEFAULT (datetime('now')),
  received_by     INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  note            TEXT NOT NULL DEFAULT '',
  -- v014 (BE-038 P2.3): tiền khách đưa / tiền thối — chỉ cash mới có số
  -- (nullable; hóa đơn cũ = NULL → in "—"); transfer/card/e_wallet luôn NULL.
  tendered_amount INTEGER NULL CHECK (tendered_amount IS NULL OR tendered_amount >= 0),
  change_amount   INTEGER NULL CHECK (change_amount IS NULL OR change_amount >= 0),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (session_id IS NOT NULL OR monthly_pass_id IS NOT NULL)
);

-- ----------------------------------------------------------------------------
-- 9. reservations — đặt chỗ trước của khách (P4 customer-area).
--    v004: bảng mới từ specs/migration-004-reservations.sql (DB cũ chạy file đó).
--    v008 (BE-019, DB cũ chạy specs/migration-008-reservations-24h.sql):
--      giữ chỗ 24/24 + qua đêm — BỎ khung 06:00–22:00; `end_time != start_time`
--      (end < start = qua đêm sang hôm sau, duration +24h ở CHECK/app);
--      duration 15p–4h (`CASE WHEN end>start THEN diff ELSE diff+86400 END
--      BETWEEN 900 AND 14400`); `date` = NGÀY BẮT ĐẦU (backend ép = today local);
--      `expires_at` = giờ KẾT THÚC + ~20p (datetime đầy đủ, tràn ngày khi qua
--      đêm — sweep job dùng). Quá ~20p không check-in → sweep đánh expired.
--    * vehicle_id NULLABLE: đặt theo SĐT + biển số text khi xe chưa có trong
--      hệ thống; lúc check-in staff upsert vehicle rồi link sau.
--    * Quota ≤ 2 pending/customer (BE-029: 'active' legacy migrate-012): backend COUNT trước INSERT
--      (SQLite cấm subquery trong CHECK) — index idx_res_user_status_date.
--    * Luồng status (BE-029: thống nhất pending → completed; DB cũ migrate-012):
--      pending (giữ chỗ ≡ spec 'held') ──check-in bằng mã──▶ completed (≡ đã dùng);
--      quá expires_at ──sweep──▶ expired; khách/staff hủy ──▶ cancelled.
--    * GIỜ TƯỜNG LOCAL (BE-029 RV04-04/08): date/start/end/expires_at là
--      wall-clock quầy — validate/sweep/E2 so chuỗi local, KHÔNG dùng UTC.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reservations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL UNIQUE
                 CHECK (code GLOB 'R-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]'),
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  vehicle_id     INTEGER NULL REFERENCES vehicles(id) ON DELETE SET NULL ON UPDATE CASCADE,
  license_plate  TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  zone_id        INTEGER NOT NULL REFERENCES parking_zones(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  spot_id        INTEGER NULL REFERENCES parking_spots(id) ON DELETE SET NULL ON UPDATE CASCADE,
  date           TEXT NOT NULL -- 'YYYY-MM-DD' (= NGÀY BẮT ĐẦU, backend ép = today)
                 CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  start_time     TEXT NOT NULL -- 'HH:mm', mọi giờ 24/24 (v008: bỏ khung 06–22)
                 CHECK (start_time GLOB '[0-9][0-9]:[0-9][0-9]'),
  end_time       TEXT NOT NULL -- 'HH:mm'; end <= start = qua đêm (hôm sau)
                 CHECK (end_time GLOB '[0-9][0-9]:[0-9][0-9]'),
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'active', 'completed', 'cancelled', 'expired')),
  expires_at     TEXT NOT NULL, -- v008: ISO8601 = giờ KẾT THÚC + ~20p (tràn ngày khi qua đêm)
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (end_time != start_time), -- v008: chỉ chặn end == start; end < start = qua đêm
  CHECK ( -- v008: duration qua đêm 15p (900s)–4h (14400s)
    CASE WHEN end_time > start_time
      THEN (strftime('%s', '2000-01-01 ' || end_time || ':00')
            - strftime('%s', '2000-01-01 ' || start_time || ':00'))
      ELSE (strftime('%s', '2000-01-01 ' || end_time || ':00')
            - strftime('%s', '2000-01-01 ' || start_time || ':00') + 86400)
    END BETWEEN 900 AND 14400
  )
);

-- v011 (BE-027 H7): hoàn tiền / bút toán điều chỉnh khi hủy vé active đã thu.
-- Bảng RIÊNG (append-only như payments: KHÔNG update/delete từ app) để giữ
-- nguyên `payments` + `v_revenue_daily`; quầy đối soát trừ tay qua bảng này.
-- Hủy vé active đã thu = UPDATE pass → cancelled + INSERT 1 row ở đây trong
-- CÙNG 1 transaction (reason copy từ lý do hủy lúc nhập).
CREATE TABLE IF NOT EXISTS pass_refunds (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  monthly_pass_id INTEGER NOT NULL REFERENCES monthly_passes(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount          INTEGER NOT NULL CHECK (amount >= 0), -- VND hoàn (0 = bút toán điều chỉnh không hoàn tiền mặt)
  payment_method  TEXT NOT NULL DEFAULT 'cash'
                  CHECK (payment_method IN ('cash', 'transfer', 'card', 'e_wallet')),
  reason          TEXT NOT NULL DEFAULT '',
  refunded_at     TEXT NOT NULL DEFAULT (datetime('now')),
  created_by      INTEGER NULL REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================================
-- INDEXES — phủ query patterns chính (join FK, filter status, báo cáo theo ngày)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_users_role        ON users(role_id);
CREATE INDEX IF NOT EXISTS idx_users_active      ON users(is_active);
-- v002: SĐT duy nhất (NULL distinct: staff/admin cũ NULL được; customer bắt buộc ở app).
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone);

CREATE INDEX IF NOT EXISTS idx_zones_active      ON parking_zones(is_active);

CREATE INDEX IF NOT EXISTS idx_spots_zone        ON parking_spots(zone_id);
CREATE INDEX IF NOT EXISTS idx_spots_zone_status ON parking_spots(zone_id, status);

CREATE INDEX IF NOT EXISTS idx_vehicles_plate    ON vehicles(license_plate);
CREATE INDEX IF NOT EXISTS idx_vehicles_type     ON vehicles(vehicle_type);

CREATE INDEX IF NOT EXISTS idx_pass_vehicle      ON monthly_passes(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_pass_status       ON monthly_passes(status);
CREATE INDEX IF NOT EXISTS idx_pass_dates        ON monthly_passes(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_refunds_pass      ON pass_refunds(monthly_pass_id);

CREATE INDEX IF NOT EXISTS idx_sessions_vehicle ON parking_sessions(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_sessions_zone    ON parking_sessions(zone_id);
CREATE INDEX IF NOT EXISTS idx_sessions_spot    ON parking_sessions(spot_id);
CREATE INDEX IF NOT EXISTS idx_sessions_status  ON parking_sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_checkin ON parking_sessions(check_in_at);
CREATE INDEX IF NOT EXISTS idx_sessions_active  ON parking_sessions(status, check_in_at);
CREATE INDEX IF NOT EXISTS idx_sessions_ticket  ON parking_sessions(ticket_code);

CREATE INDEX IF NOT EXISTS idx_payments_session  ON payments(session_id);
CREATE INDEX IF NOT EXISTS idx_payments_pass     ON payments(monthly_pass_id);
CREATE INDEX IF NOT EXISTS idx_payments_paid_at  ON payments(paid_at);
CREATE INDEX IF NOT EXISTS idx_payments_method   ON payments(payment_method);

-- v004: quota/expired-sweep/capacity/link-xe cho reservations
-- (code UNIQUE đã có autoindex — đủ cho lookup check-in theo mã).
CREATE INDEX IF NOT EXISTS idx_res_user_status_date ON reservations(user_id, status, date);
CREATE INDEX IF NOT EXISTS idx_res_zone_date_status ON reservations(zone_id, date, status);
CREATE INDEX IF NOT EXISTS idx_res_status_expires   ON reservations(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_res_vehicle          ON reservations(vehicle_id);

-- ----------------------------------------------------------------------------
-- 10. shifts — định nghĩa ca (giờ cấu hình được, admin sửa qua shifts:update).
--     v006: bảng mới từ specs/migration-006-shifts.sql (DB cũ chạy file đó).
--     * end < start = ca qua ngày (chỉ NIGHT 22:00–06:00); DB chỉ ép start != end.
--     * Seed 3 ca (WHERE NOT EXISTS theo code — admin sửa giờ không bị ghi đè).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shifts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT NOT NULL UNIQUE CHECK (code IN ('MORNING', 'AFTERNOON', 'NIGHT')),
  name        TEXT NOT NULL CHECK (length(name) >= 1),
  start_time  TEXT NOT NULL CHECK (start_time GLOB '[0-9][0-9]:[0-9][0-9]'),
  end_time    TEXT NOT NULL CHECK (end_time GLOB '[0-9][0-9]:[0-9][0-9]'),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (start_time != end_time)
);

INSERT INTO shifts (code, name, start_time, end_time)
  SELECT 'MORNING', 'Ca sáng', '06:00', '14:00'
  WHERE NOT EXISTS (SELECT 1 FROM shifts WHERE code = 'MORNING');

INSERT INTO shifts (code, name, start_time, end_time)
  SELECT 'AFTERNOON', 'Ca chiều', '14:00', '22:00'
  WHERE NOT EXISTS (SELECT 1 FROM shifts WHERE code = 'AFTERNOON');

INSERT INTO shifts (code, name, start_time, end_time)
  SELECT 'NIGHT', 'Ca đêm', '22:00', '06:00'
  WHERE NOT EXISTS (SELECT 1 FROM shifts WHERE code = 'NIGHT');

-- ----------------------------------------------------------------------------
-- 11. attendance — 1 row = 1 NV × 1 ca × 1 work_date (V1 gộp chấm công +
--     tiền đầu/cuối + bàn giao; KHÔNG bảng handover riêng).
--     v006: bảng mới từ specs/migration-006-shifts.sql (DB cũ chạy file đó).
--     * work_date = NGÀY BẮT ĐẦU CA ('YYYY-MM-DD'); ca đêm 22:00 24/10 →
--       06:00 25/10 vẫn work_date = '2026-10-24' (check_out_at được sang
--       ngày sau, chỉ ép check_out > check_in). Báo cáo GROUP BY work_date.
--     * opening_cash NOT NULL DEFAULT 0 (tránh NULL khi đối soát),
--       closing_cash NULL = chưa chốt; status present/late/missing
--       (default present, app quyết present/late, sweep/admin đánh missing).
--     * UNIQUE(user_id, shift_id, work_date): check-in trùng ca/ngày →
--       SQLITE_CONSTRAINT_UNIQUE → app map ALREADY_CHECKED_IN.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  shift_id      INTEGER NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  work_date     TEXT NOT NULL CHECK (work_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  check_in_at   TEXT NULL,
  check_out_at  TEXT NULL,
  opening_cash  INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
  closing_cash  INTEGER NULL CHECK (closing_cash IS NULL OR closing_cash >= 0),
  handover_note TEXT NULL,
  -- v014 (BE-038 P3.3): ghi chú giải trình chênh lệch — bắt buộc (≥10 ký tự,
  -- validate ở app) khi chốt mà variance ≠ 0; NULL khi khớp hoặc ca cũ thiếu số.
  variance_note TEXT NULL,
  status        TEXT NOT NULL DEFAULT 'present'
                CHECK (status IN ('present', 'late', 'missing')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, shift_id, work_date),
  CHECK (check_out_at IS NULL OR check_in_at IS NULL OR check_out_at > check_in_at)
);

CREATE INDEX IF NOT EXISTS idx_att_user_date  ON attendance(user_id, work_date);
CREATE INDEX IF NOT EXISTS idx_att_date       ON attendance(work_date);
CREATE INDEX IF NOT EXISTS idx_att_shift_date ON attendance(shift_id, work_date);

-- ----------------------------------------------------------------------------
-- 12. sync foundation — v015 (BE-043 Phase BE-D1, pb-sync-plan.md §2.2).
--     DB mới nhận sẵn 3 bảng từ schema này; DB cũ chạy
--     specs/migration-015-sync-foundation.sql (runner detect thiếu thì chạy).
--     Rollback: xóa 3 bảng mới (không đụng nghiệp vụ).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity      TEXT NOT NULL CHECK (entity IN (
    'users','zones','spots','vehicles','customers','passes','pass_refunds',
    'sessions','payments','reservations','shifts','attendance')),
  entity_id   INTEGER NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('upsert','delete')),
  payload     TEXT NOT NULL DEFAULT '{}',
  device_id   TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at   TEXT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON sync_outbox(synced_at, id);

CREATE TABLE IF NOT EXISTS sync_state (
  entity    TEXT PRIMARY KEY,
  last_pull TEXT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sync_idmap (
  entity    TEXT NOT NULL,
  local_id  INTEGER NOT NULL,
  remote_id TEXT NOT NULL,
  PRIMARY KEY (entity, local_id),
  UNIQUE (entity, remote_id)
);

-- ============================================================================
-- TRIGGERS — tự động bump updated_at (SQLite không có ON UPDATE now())
-- An toàn vì PRAGMA recursive_triggers mặc định OFF (better-sqlite3 giữ default này):
-- UPDATE bên trong trigger KHÔNG kích hoạt lại chính nó, không loop vô hạn.
-- ============================================================================
CREATE TRIGGER IF NOT EXISTS trg_users_updated
AFTER UPDATE ON users
BEGIN
  UPDATE users SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_zones_updated
AFTER UPDATE ON parking_zones
BEGIN
  UPDATE parking_zones SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_spots_updated
AFTER UPDATE ON parking_spots
BEGIN
  UPDATE parking_spots SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_vehicles_updated
AFTER UPDATE ON vehicles
BEGIN
  UPDATE vehicles SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_passes_updated
AFTER UPDATE ON monthly_passes
BEGIN
  UPDATE monthly_passes SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_sessions_updated
AFTER UPDATE ON parking_sessions
BEGIN
  UPDATE parking_sessions SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- v004: bump updated_at cho reservations (recursive_triggers OFF → an toàn).
CREATE TRIGGER IF NOT EXISTS trg_reservations_updated
AFTER UPDATE ON reservations
BEGIN
  UPDATE reservations SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- v006: bump updated_at cho shifts + attendance (recursive_triggers OFF → an toàn).
CREATE TRIGGER IF NOT EXISTS trg_shifts_updated
AFTER UPDATE ON shifts
BEGIN
  UPDATE shifts SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_updated
AFTER UPDATE ON attendance
BEGIN
  UPDATE attendance SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- ============================================================================
-- VIEWS — tiện cho màn hình Khách (chỗ trống) và Báo cáo doanh thu
-- ============================================================================

-- Chỗ trống theo zone (guest view + màn hình check-in)
CREATE VIEW IF NOT EXISTS v_zone_availability AS
SELECT
  z.id            AS zone_id,
  z.code          AS zone_code,
  z.name          AS zone_name,
  z.vehicle_type_allowed,
  z.capacity,
  z.is_active,
  COUNT(s.id) FILTER (WHERE s.status = 'available')   AS free_spots,
  COUNT(s.id) FILTER (WHERE s.status = 'occupied')    AS occupied_spots,
  COUNT(s.id) FILTER (WHERE s.status = 'maintenance') AS maintenance_spots
FROM parking_zones z
LEFT JOIN parking_spots s ON s.zone_id = z.id
GROUP BY z.id;

-- Doanh thu theo ngày (nguồn cho báo cáo; paid_at là thời điểm thực thu)
CREATE VIEW IF NOT EXISTS v_revenue_daily AS
SELECT
  date(paid_at)          AS day,
  payment_method,
  COUNT(*)               AS tx_count,
  SUM(amount)            AS revenue
FROM payments
GROUP BY date(paid_at), payment_method;

-- Lượt vào/ra theo ngày + zone (bảng báo cáo: Ngày | Lượt vào | Lượt ra | ...)
CREATE VIEW IF NOT EXISTS v_sessions_daily AS
SELECT
  date(check_in_at)      AS day,
  zone_id,
  COUNT(*)               AS entries,
  COUNT(check_out_at)    AS exits,
  SUM(CASE WHEN status = 'parked' THEN 1 ELSE 0 END) AS still_parked
FROM parking_sessions
GROUP BY date(check_in_at), zone_id;

-- Sơ đồ chỗ real-time cho Guest view: mỗi spot + biển số xe đang đỗ (nếu có)
CREATE VIEW IF NOT EXISTS v_spot_map AS
SELECT
  s.id            AS spot_id,
  s.zone_id,
  z.code          AS zone_code,
  s.spot_number,
  s.status,
  v.license_plate AS occupying_plate -- NULL khi spot trống
FROM parking_spots s
JOIN parking_zones z ON z.id = s.zone_id
LEFT JOIN parking_sessions ps
  ON ps.spot_id = s.id AND ps.status = 'parked'
LEFT JOIN vehicles v ON v.id = ps.vehicle_id;

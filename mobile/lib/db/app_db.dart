import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import 'db_factory_init_stub.dart'
    if (dart.library.js_interop) 'db_factory_init_web.dart';

/// Local SQLite mirror schema desktop (api-contract §1–§14) + cột phụ
/// `pending_sync` ở 4 bảng giao dịch. Không sync ngược V1.
///
/// Web: sqflite plugin không chạy trên browser nên [initDatabaseFactory]
/// trỏ factory mặc định sang `sqflite_common_ffi_web` (SQLite/WASM +
/// IndexedDB, cần `web/sqlite3.wasm` + `web/sqflite_sw.js` từ
/// `dart run sqflite_common_ffi_web:setup`). Mobile giữ nguyên plugin.
class AppDb {
  AppDb._();

  static final AppDb instance = AppDb._();
  Database? _db;
  static bool _factoryInitDone = false;

  /// Tài khoản staff demo dùng chung credential với desktop ở phạm vi local.
  /// Chuẩn chữ MO-022 (nối FE-040): seed cài mới dùng 3 tên có dấu này.
  /// Migration v6 chỉ đổi đúng 3 giá trị legacy (map dưới) → tên custom giữ nguyên.
  static const Map<String, String> zoneSeedNames = {
    'A': 'Khu A - Ô Tô',
    'B': 'Khu B - Xe Máy',
    'C': 'Khu C - Hỗn Hợp',
  };

  /// Giá trị seed cũ (không dấu) cần migration — KHÔNG dùng cho seed mới.
  static const Map<String, String> zoneLegacyNames = {
    'A': 'Khu A - O to',
    'B': 'Khu B - Xe may',
    'C': 'Khu C - Hon hop',
  };
  /// Desktop lưu bcrypt trong `D:/DA/data/parking.db`, mobile lưu scheme
  /// `demo:<pw>` trong DB riêng (sqflite / IndexedDB trên web) — hai DB độc
  /// lập nên mỗi bên cần seed riêng với CÙNG username + plaintext password.
  /// MO-006: thêm `khoa01` (được tạo trên desktop, login desktop OK nhưng
  /// mobile báo sai pass vì user không tồn tại trong DB mobile).
  /// GIỚI HẠN: chỉ áp cho tài khoản liệt kê ở đây. Staff tạo mới trên
  /// desktop (runtime, bcrypt) KHÔNG tự sang mobile — chờ PB-merge.
  /// SECURITY GATE: demo-only, giữ nguyên khi sang auth production.
  static const List<DemoStaffSeed> demoStaffSeeds = [
    DemoStaffSeed(
      username: 'staff01',
      password: 'staff123',
      fullName: 'Nhan vien Cong',
      phone: '0909000001',
    ),
    DemoStaffSeed(
      username: 'khoa01',
      password: 'khoa01',
      fullName: 'Nhan vien Khoa',
      phone: '0909000002',
    ),
  ];

  Future<Database> get db async {
    final existing = _db;
    if (existing != null) return existing;
    if (!_factoryInitDone) {
      await initDatabaseFactory();
      _factoryInitDone = true;
    }
    final dir = await getDatabasesPath();
    final created = await openDatabase(
      p.join(dir, 'parking_mobile.db'),
      // v3 (MO-009): thêm `qr_text` cho vé QR V1a.
      // v4 (MO-018): thêm `remember_tokens` (hash-only, mirror BE-023).
      // v5 (MO-020 RV5-04/15): thêm `users.needs_server_sync`.
      // v6 (MO-022): chuẩn chữ khu có dấu (nối FE-040) — migration idempotent.
      // v7 (MO-023): monthly_passes + `remote_server_id`/`remote_push_pending`
      // (cầu vé 1 chiều lên server — retry lần mở app sau).
      // v8 (MO-026 MOB-1): `sync_outbox` + `sync_state` + `sync_idmap` +
      // `sync_kv` (mirror pb-sync-plan §2.2; idempotent). Tổng quát hoá
      // MO-023: vehicles/passes/reservations/sessions/payments ghi cùng
      // transaction, worker retry khi mở app/có mạng, idempotency qua idmap.
      version: 8,
      onCreate: _create,
      onUpgrade: _upgrade,
    );
    _db = created;
    return created;
  }

  Future<void> _create(Database db, int version) async {
    final batch = db.batch();
    batch.execute('''
CREATE TABLE roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT,
  address TEXT,
  start_date TEXT,
  notes TEXT,
  permissions TEXT,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1,
  needs_server_sync INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('CREATE UNIQUE INDEX idx_users_phone ON users(phone)');
    batch.execute('''
CREATE TABLE parking_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  vehicle_type_allowed TEXT NOT NULL,
  capacity INTEGER NOT NULL,
  price_per_hour INTEGER NOT NULL,
  price_per_day INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE parking_spots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL REFERENCES parking_zones(id) ON DELETE CASCADE,
  spot_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (zone_id, spot_number)
)''');
    batch.execute('''
CREATE TABLE vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_plate TEXT NOT NULL UNIQUE,
  vehicle_type TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  owner_phone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE monthly_passes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_code TEXT NOT NULL UNIQUE,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  zone_id INTEGER REFERENCES parking_zones(id),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  price INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by INTEGER REFERENCES users(id),
  -- MO-023: cầu vé 1 chiều lên server (BE-040). NULL = chưa đẩy;
  -- pending = 1 → thử lại lần mở app sau (thiếu mạng thì giữ, không chặn local).
  remote_server_id TEXT,
  remote_push_pending INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE parking_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  spot_id INTEGER REFERENCES parking_spots(id) ON DELETE SET NULL,
  zone_id INTEGER NOT NULL REFERENCES parking_zones(id),
  monthly_pass_id INTEGER REFERENCES monthly_passes(id),
  check_in_at TEXT NOT NULL,
  check_out_at TEXT,
  status TEXT NOT NULL DEFAULT 'parked',
  hourly_rate_applied INTEGER NOT NULL DEFAULT 0,
  daily_rate_applied INTEGER NOT NULL DEFAULT 0,
  total_fee INTEGER,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  closed_by INTEGER REFERENCES users(id),
  pending_sync INTEGER NOT NULL DEFAULT 0,
  qr_text TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER REFERENCES parking_sessions(id),
  monthly_pass_id INTEGER REFERENCES monthly_passes(id),
  amount INTEGER NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  paid_at TEXT NOT NULL DEFAULT (datetime('now')),
  received_by INTEGER REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '',
  pending_sync INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
  license_plate TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  zone_id INTEGER NOT NULL REFERENCES parking_zones(id),
  spot_id INTEGER REFERENCES parking_spots(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL DEFAULT '',
  pending_sync INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE TABLE attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  shift_id INTEGER NOT NULL REFERENCES shifts(id),
  work_date TEXT NOT NULL,
  check_in_at TEXT,
  check_out_at TEXT,
  opening_cash INTEGER NOT NULL DEFAULT 0,
  closing_cash INTEGER,
  handover_note TEXT,
  status TEXT NOT NULL DEFAULT 'present',
  pending_sync INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, shift_id, work_date)
)''');
    // MO-018: remember-me hash-only (mirror BE-023 sessions.json).
    batch.execute('''
CREATE TABLE remember_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    batch.execute('''
CREATE INDEX idx_remember_user ON remember_tokens(user_id)''');
    await batch.commit(noResult: true);
    await _seed(db);
  }

  /// v1 → v2 (MO-006): chèn idempotent các staff demo còn thiếu cho
  /// DB đã tạo từ trước (kể cả IndexedDB trên web). Không đụng row user
  /// đã có (giữ password_hash hiện tại nếu username trùng).
  /// v2 → v3 (MO-009): thêm `qr_text` cho vé QR V1a (idempotent).
  /// v3 → v4 (MO-018): tạo `remember_tokens` (hash-only, mirror BE-023).
  /// v4 → v5 (MO-020 RV5-04/15): thêm `users.needs_server_sync` (idempotent).
  /// v5 → v6 (MO-022): chuẩn chữ tên khu có dấu (nối FE-040, idempotent,
  /// chỉ đổi đúng 3 giá trị legacy — tên custom giữ nguyên).
  /// v6 → v7 (MO-023): monthly_passes + `remote_server_id` (id record
  /// server sau khi đẩy) + `remote_push_pending` (1 = thử lại lần mở app
  /// sau); backfill vé pending cũ chưa đẩy → pending = 1.
  Future<void> _upgrade(Database db, int oldVersion, int newVersion) async {
    if (oldVersion < 2) {
      await _ensureDemoStaff(db);
    }
    if (oldVersion < 3) {
      final cols = await db.rawQuery('PRAGMA table_info(parking_sessions)');
      final hasQr =
          cols.any((c) => (c['name'] as String?) == 'qr_text');
      if (!hasQr) {
        await db.execute('ALTER TABLE parking_sessions ADD COLUMN qr_text TEXT');
      }
    }
    if (oldVersion < 4) {
      await db.execute('''
CREATE TABLE IF NOT EXISTS remember_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
      await db.execute('''
CREATE INDEX IF NOT EXISTS idx_remember_user
ON remember_tokens(user_id)''');
    }
    if (oldVersion < 5) {
      final cols = await db.rawQuery('PRAGMA table_info(users)');
      final hasFlag =
          cols.any((c) => (c['name'] as String?) == 'needs_server_sync');
      if (!hasFlag) {
        await db.execute(
            'ALTER TABLE users ADD COLUMN needs_server_sync INTEGER NOT NULL DEFAULT 0');
      }
    }
    if (oldVersion < 6) {
      await _migrateZoneNamesToAccented(db);
    }
    if (oldVersion < 7) {
      await _migratePassRemotePush(db);
    }
    if (oldVersion < 8) {
      await migrateSyncTables(db);
    }
  }

  /// MO-026 MOB-1: 4 bảng sync (mirror pb-sync-plan §2.2, desktop BE-043).
  /// Idempotent — `CREATE TABLE IF NOT EXISTS` + backfill có guard nên chạy
  /// lại 0 lỗi. Backfill: các row giao dịch còn cờ pending cũ (pre-outbox)
  /// → 1 row outbox tương ứng (coalesce theo UNIQUE(entity, entity_id)).
  /// Static để test gọi trực tiếp trên DB memory/ffi mà không cần bump version.
  static Future<void> migrateSyncTables(dynamic db) async {
    Future<void> exec(String sql) async {
      final r = db.execute(sql);
      if (r is Future) await r;
    }

    await exec('''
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
)''');
    await exec(
        'CREATE INDEX IF NOT EXISTS idx_outbox_pending ON sync_outbox(synced_at, id)');
    // Coalesce BE-045: 2 lần ghi cùng (entity, entity_id) khi row cũ CHƯA
    // đẩy → 1 row pending duy nhất (enqueue dùng INSERT … ON CONFLICT DO
    // UPDATE payload). Partial index nên row đã synced không chặn ghi mới.
    await exec('''
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_coalesce
ON sync_outbox(entity, entity_id) WHERE synced_at IS NULL''');
    await exec('''
CREATE TABLE IF NOT EXISTS sync_state (
  entity    TEXT PRIMARY KEY,
  last_pull TEXT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)''');
    await exec('''
CREATE TABLE IF NOT EXISTS sync_idmap (
  entity    TEXT NOT NULL,
  local_id  INTEGER NOT NULL,
  remote_id TEXT NOT NULL,
  PRIMARY KEY (entity, local_id),
  UNIQUE (entity, remote_id)
)''');
    await exec('''
CREATE TABLE IF NOT EXISTS sync_kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL DEFAULT ''
)''');
    // Backfill idempotent: pre-outbox flags → outbox (giữ cờ gốc để tương
    // thích MO-023/MO-024 cho tới khi worker đánh synced).
    await _backfillOutbox(db, 'passes', 'monthly_passes', 'id',
        'remote_push_pending = 1 AND remote_server_id IS NULL');
    await _backfillOutbox(
        db, 'sessions', 'parking_sessions', 'id', 'pending_sync = 1');
    await _backfillOutbox(db, 'payments', 'payments', 'id', 'pending_sync = 1');
    await _backfillOutbox(
        db, 'reservations', 'reservations', 'id', 'pending_sync = 1');
  }

  /// Backfill 1 bảng → outbox. Guard: bảng/cột nguồn có thể chưa tồn tại
  /// trên DB lạ → bỏ qua im lặng, không làm fail migration.
  static Future<void> _backfillOutbox(
    dynamic db,
    String entity,
    String table,
    String idCol,
    String where,
  ) async {
    try {
      final cols = await db.rawQuery('PRAGMA table_info($table)') as List;
      if (cols.isEmpty) return;
      final rows = await db.rawQuery(
          'SELECT $idCol AS id FROM $table WHERE $where') as List;
      for (final r in rows) {
        final m = r as Map;
        final id = m['id'] as int?;
        if (id == null) continue;
        try {
          await db.insert('sync_outbox', {
            'entity': entity,
            'entity_id': id,
            'op': 'upsert',
            'payload': '{}',
          });
        } catch (_) {
          // Đã có (coalesce UNIQUE) → bỏ qua.
        }
      }
    } catch (_) {
      // Bảng nguồn chưa có → bỏ qua (DB lạ), migration vẫn pass.
    }
  }

  /// MO-023: thêm 2 cột cầu vé lên server (idempotent — chạy lại 0 lỗi).
  /// Backfill: vé pending cũ chưa có server id → pending = 1 để lần mở app
  /// sau thử đẩy (đúng contract "thiếu mạng → thử lại lần mở app sau").
  Future<void> _migratePassRemotePush(Database db) async {
    final cols = await db.rawQuery('PRAGMA table_info(monthly_passes)');
    final names = {
      for (final c in cols) (c['name'] as String?) ?? '',
    };
    if (!names.contains('remote_server_id')) {
      await db.execute('ALTER TABLE monthly_passes ADD COLUMN remote_server_id TEXT');
    }
    if (!names.contains('remote_push_pending')) {
      await db.execute(
          'ALTER TABLE monthly_passes ADD COLUMN remote_push_pending INTEGER NOT NULL DEFAULT 0');
    }
    await db.rawUpdate(
      "UPDATE monthly_passes SET remote_push_pending = 1 "
      "WHERE status = 'pending' AND remote_server_id IS NULL "
      "AND remote_push_pending = 0",
    );
  }

  /// MO-022: đổi đúng 3 giá trị seed cũ không dấu → có dấu (nối FE-040).
  /// Idempotent: WHERE khớp `code` + tên legacy cũ nên chạy lại 0 row;
  /// tên custom (user đã sửa) không khớp WHERE nên giữ nguyên.
  Future<void> _migrateZoneNamesToAccented(Database db) async {
    for (final code in zoneSeedNames.keys) {
      await db.rawUpdate(
        "UPDATE parking_zones SET name = ?, updated_at = datetime('now') "
        'WHERE code = ? AND name = ?',
        [zoneSeedNames[code], code, zoneLegacyNames[code]],
      );
    }
  }

  /// Chèn các [demoStaffSeeds] còn thiếu (tìm theo username). Dùng chung
  /// cho seed mới ([_create]) và migration ([_upgrade]).
  Future<void> _ensureDemoStaff(Database db) async {
    final roles = await db.query('roles');
    int roleId(String name) =>
        (roles.firstWhere((r) => r['name'] == name)['id'] as int);
    for (final s in demoStaffSeeds) {
      final existing = await db.query(
        'users',
        where: 'username = ?',
        whereArgs: [s.username],
        limit: 1,
      );
      if (existing.isNotEmpty) continue;
      await db.insert('users', {
        'username': s.username,
        'password_hash': 'demo:${s.password}',
        'full_name': s.fullName,
        'phone': s.phone,
        'role_id': roleId('staff'),
      });
    }
  }
  Future<void> _seed(Database db) async {
    await db.insert('roles', {'name': 'admin', 'description': 'Admin'});
    await db.insert('roles', {'name': 'staff', 'description': 'Nhan vien'});
    await db.insert('roles', {'name': 'guest', 'description': 'Read-only'});
    await db.insert('roles', {'name': 'customer', 'description': 'SĐT'});
    final roles = await db.query('roles');
    int roleId(String name) =>
        (roles.firstWhere((r) => r['name'] == name)['id'] as int);

    // Demo hash = 'demo:<password>'. Production: bcrypt + server
    // (security review gate trước khi thay auth thật).
    await db.insert('users', {
      'username': 'admin',
      'password_hash': 'demo:admin123',
      'full_name': 'Quan tri vien',
      'role_id': roleId('admin'),
    });
    await _ensureDemoStaff(db);
    await db.insert('users', {
      'username': '0901234567',
      'password_hash': 'demo:customer123',
      'full_name': 'Khach Demo',
      'phone': '0901234567',
      'role_id': roleId('customer'),
    });

    final zoneA = await db.insert('parking_zones', {
      'code': 'A',
      'name': zoneSeedNames['A'],
      'vehicle_type_allowed': 'car',
      'capacity': 10,
      'price_per_hour': 20000,
      'price_per_day': 150000,
      'is_active': 1,
    });
    final zoneB = await db.insert('parking_zones', {
      'code': 'B',
      'name': zoneSeedNames['B'],
      'vehicle_type_allowed': 'motorbike',
      'capacity': 10,
      'price_per_hour': 5000,
      'price_per_day': 40000,
      'is_active': 1,
    });
    final zoneC = await db.insert('parking_zones', {
      'code': 'C',
      'name': zoneSeedNames['C'],
      'vehicle_type_allowed': 'both',
      'capacity': 8,
      'price_per_hour': 10000,
      'price_per_day': 80000,
      'is_active': 1,
    });
    Future<void> seedSpots(int zoneId, String code, int n) async {
      for (var i = 1; i <= n; i++) {
        await db.insert('parking_spots', {
          'zone_id': zoneId,
          'spot_number': '$code-${i.toString().padLeft(2, '0')}',
          'status': 'available',
        });
      }
    }

    await seedSpots(zoneA, 'A', 10);
    await seedSpots(zoneB, 'B', 10);
    await seedSpots(zoneC, 'C', 8);

    await db.insert('shifts', {
      'code': 'MORNING',
      'name': 'Ca sang',
      'start_time': '06:00',
      'end_time': '14:00',
      'is_active': 1,
    });
    await db.insert('shifts', {
      'code': 'AFTERNOON',
      'name': 'Ca chieu',
      'start_time': '14:00',
      'end_time': '22:00',
      'is_active': 1,
    });
    await db.insert('shifts', {
      'code': 'NIGHT',
      'name': 'Ca dem',
      'start_time': '22:00',
      'end_time': '06:00',
      'is_active': 1,
    });

    // Xe demo của customer 0901234567 + 1 lượt đang đỗ tại A-01.
    final vehicleId = await db.insert('vehicles', {
      'license_plate': '51H-12345',
      'vehicle_type': 'car',
      'owner_name': 'Khach Demo',
      'owner_phone': '0901234567',
    });
    final spot = (await db.query(
      'parking_spots',
      where: 'zone_id = ?',
      whereArgs: [zoneA],
      limit: 1,
    ))
        .first;
    await db.update(
      'parking_spots',
      {'status': 'occupied'},
      where: 'id = ?',
      whereArgs: [spot['id']],
    );
    await db.insert('parking_sessions', {
      'ticket_code': 'T-DEMO-0001',
      'vehicle_id': vehicleId,
      'spot_id': spot['id'],
      'zone_id': zoneA,
      'check_in_at': '2026-11-10 08:00:00',
      'status': 'parked',
      'hourly_rate_applied': 20000,
      'daily_rate_applied': 150000,
      'pending_sync': 0,
    });
    await db.insert('monthly_passes', {
      'pass_code': 'MT-DEMO-0001',
      'vehicle_id': vehicleId,
      'zone_id': zoneA,
      'customer_name': 'Khach Demo',
      'customer_phone': '0901234567',
      'start_date': '2026-11-01',
      'end_date': '2026-11-30',
      'price': 4500000,
      'status': 'pending',
    });
  }

  /// Đếm hàng đợi đồng bộ (P2 sync thật; V1 chỉ đếm + hiển thị).
  Future<int> pendingCount() async {
    final d = await db;
    var total = 0;
    for (final t in [
      'parking_sessions',
      'payments',
      'reservations',
      'attendance'
    ]) {
      final r = await d.rawQuery(
        'SELECT COUNT(*) AS c FROM $t WHERE pending_sync = 1',
      );
      total += ((r.first['c'] as int?) ?? 0);
    }
    return total;
  }
}

/// Một tài khoản staff demo trong seed local (MO-006).
///
/// `password` là PLAINTEXT demo — khi seed/mirror sẽ lưu thành
/// `demo:<password>` (scheme local V1, xem [AuthRepo.login]).
/// Username + plaintext phải KHỚP với desktop để cùng credential login
/// được cả 2 app ở phạm vi local.
class DemoStaffSeed {
  const DemoStaffSeed({
    required this.username,
    required this.password,
    required this.fullName,
    required this.phone,
  });

  final String username;
  final String password;
  final String fullName;
  final String phone;
}

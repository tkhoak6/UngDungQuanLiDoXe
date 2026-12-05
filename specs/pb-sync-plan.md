# PB Sync Plan — Đồng bộ 2 chiều Desktop (SQLite) ↔ PocketBase (P2)

> BE-042 — khảo sát + thiết kế, KHÔNG implement. Nguồn server: LIST thật ngày 2026-12-05
> qua superuser tạm `tam@local.dev` (còn sống, auth 200, `/api/health` 200).
> Server có **36 collections** (12 đã map trong `specs/pb-server-map.json` + 24 còn lại nay đã LIST).
> Quy tắc: mọi khẳng định về server dưới đây đều từ LIST thật; không có mục nào "chưa verify".

---

## 1. Bảng đối chiếu local ↔ server

Hệ local (source of truth: `specs/schema.sql` + `src/main/db.ts` migrations v002–v014):
`roles, users, parking_zones, parking_spots, vehicles, monthly_passes, pass_refunds,
parking_sessions, payments, reservations, shifts, attendance`.

> Ghi chú thuật ngữ: local `parking_zones` ↔ server `zones`;
> local `parking_spots` ↔ server `parking_spots`; local `parking_sessions` ↔ server `parking_sessions`.

| # | Bảng local | Collection server | Tồn tại? | Khớp | Field local THIẾU trên server (giữ local-only / map vào đâu) | Field server BẮT BUỘC mà local thiếu (phải bổ sung khi push) |
|---|-----------|-------------------|----------|------|--------------------------------------------------------------|---------------------------------------------------------------|
| 1 | `roles` (admin/staff/guest/customer) | — | ❌ KHÔNG | — | Toàn bảng local-only. Server dùng `users.role` enum (`system_admin/parking_manager/staff/customer`). Không sync bảng này; chỉ map role lúc sync users. | — |
| 2 | `users` | `users` (`_pb_users_auth_`, type auth) | ✅ CÓ | username↔username, full_name↔name, phone↔phone, is_active↔status, role_id↔role (xem map §1.1) | Local-only: `password_hash`, `address`, `start_date`, `notes` (S1), `permissions` JSON 5 flags (S4), `must_change_password` (C1). Không push các cột này. | `email*` (dùng placeholder `<phone>@lot.local` — pattern đã có trong `pb-client.ts`), `organization?`, `assigned_lots?`, `employee_code?`, `position?`, `status` (active/inactive), `customer?` (link khi là khách), `role*` |
| 3 | `parking_zones` (code unique, name, vehicle_type_allowed car/motorbike/**both**, capacity, price_per_hour/day, is_active) | `zones` | ✅ CÓ | name↔name, capacity↔capacity, is_active↔status | Server **không có**: `code` (đẩy vào `floor_label` hoặc prefix `name`, giữ map id trong bảng `sync_state`), `price_per_hour`/`price_per_day` (server dùng collection `pricing_rules` — tạo rule tương ứng, không nhét vào zones), `vehicle_type_allowed='both'` (server enum đơn `motorbike/car/bicycle/e_bike/truck` — tách thành 2 rows hoặc chọn 1 + ghi chú; đề xuất §2.5) | `parking_lot*` (bắt buộc — lấy từ `pbLotFilter`/`requirePbParkingLot`), `vehicle_type*` (đơn), `status`, `sort_order?`, `floor_label?`, `is_covered?`, `has_ev_charging?`, `is_managed_spots?` |
| 4 | `parking_spots` (zone_id, spot_number unique/zone, status available/occupied/reserved/maintenance) | `parking_spots` | ✅ CÓ | zone_id↔zone, occupied/reserved/maintenance giữ nguyên, available↔empty (helper đã có trong `pb-client.ts`) | `spot_number` ↔ server `code*` (đổi tên field lúc map). Local không có `note`. | `parking_lot*` (suy từ zone), `zone*`, `code*`, `vehicle_type*` (suy từ zone.vehicle_type; zone `both` → 2 spots? thực tế quầy: lấy theo zone), `status*`. Server-only `current_session?` — pull về để hiển thị, không push trực tiếp (server tự set khi session tạo) |
| 5 | `vehicles` (license_plate unique, vehicle_type car/motorbike, owner_name, owner_phone) | `vehicles` | ✅ CÓ | license_plate↔license_plate, vehicle_type car/motorbike khớp (server thêm bicycle/e_bike/truck — pass-through) | `owner_name`/`owner_phone` → **không có cột tương ứng** — phải tạo/link row `customers` (full_name/phone) rồi gán `customer?` (xem §2.5). Local không có brand/model/color. | `parking_lot*`, `license_plate*`, `vehicle_type*`, `customer?`, `status?`, blacklist fields (local không có — pull về read-only, quầy chặn theo `is_blacklisted`) |
| 6 | `monthly_passes` (pass_code unique, vehicle_id, zone_id NULL, customer_name/phone TEXT, start/end_date, price, status pending/active/expired/cancelled/suspended, cancel_reason) | `monthly_passes` | ✅ CÓ | **Bài học BE-040 đã được giải quyết: server `status` HIỆN TẠI CÓ `pending`** — LIST thật 2026-12-05: `values=["active","expired","suspended","cancelled","pending"]`. Không còn thiếu pending. Map 1-1 cả 5 trạng thái. price/start/end khớp. | `pass_code` → server không có cột mã → đẩy vào `note` prefix `[LOCAL:<pass_code>]` + giữ map id trong `sync_state` (đề xuất §2.5). `customer_name/phone` TEXT → tạo/link `customers` rồi gán `customer*`. `zone_id` → server pass là lot-wide, không có zone → bỏ, ghi vào `note` nếu cần. `cancel_reason` → merge vào `note` prefix `[CANCEL:<lý do>]`. | `parking_lot*`, `customer*` (bắt buộc — khác local!), `vehicle*`, `license_plate*`, `vehicle_type*`, `payment_status?` (paid/unpaid/partial — suy từ payments), `payment_method?`, `pass_type?` (monthly/quarterly/yearly — suy từ duration), `contract?`, `access_card?`, `auto_renew?` |
| 7 | `parking_sessions` (ticket_code, vehicle_id, spot_id?, zone_id, monthly_pass_id?, check_in/out_at, status parked/completed/cancelled, hourly/daily_rate snapshot, total_fee, discount_amount/reason, created_by/closed_by) | `parking_sessions` (30+ fields) | ✅ CÓ | ticket_code↔ticket_code, check_in/out_at khớp, parked↔parking (helper đã có), completed/cancelled giữ nguyên, discount_amount↔discount_amount | `hourly_rate_applied`/`daily_rate_applied` → server không có → map vào `pricing_rule?` (tìm rule tương ứng) + `fee_breakdown` JSON (giữ snapshot). `total_fee` → `fee_amount` (+ `gross_fee` = total + discount). `discount_reason` → merge `note`. `created_by`→`check_in_by`, `closed_by`→`check_out_by`. `vehicle_id` bắt buộc ở local nhưng optional ở server — luôn tạo vehicle trước (thứ tự §2.4). | `parking_lot*`, `license_plate*` (denormalized — copy từ vehicle), `vehicle_type*`, `zone?`, `spot?` (relation parking_spots), `customer?`, `monthly_pass?`, `reservation?`, `payment_status?` (unpaid/paid/free), `payment_method?` (có thêm `monthly_pass` — local không có → map pass-paid sang đây), `check_in/out_shift?`, `is_lost_ticket?`, photo/gate/device fields (local không có — để null) |
| 8 | `payments` (session_id?/monthly_pass_id? ≥1, amount, method cash/transfer/card/e_wallet, paid_at, received_by, note, tendered/change_amount cash-only) | `payments` | ✅ CÓ | amount↔amount, paid_at↔paid_at, received_by↔received_by, note↔note | `transfer`→`bank_transfer`, `card`→`bank_transfer` + note suffix `card`, `e_wallet`→`momo` (helper `localPaymentMethodToPb` đã có trong `pb-client.ts` — tái dùng). `tendered_amount`/`change_amount` → server không có → merge vào `note` (`[ĐƯA:<n> THỐI:<n>]`) hoặc bỏ khi null. | `parking_lot*`, `method*` (`cash/vietqr/bank_transfer/momo` — không có `card`/`e_wallet`/`transfer`), `status*` (`paid/refunded/cancelled` — local không có → push mới = `paid`), `shift?` (link shift instance — cần resolve, xem §2.5), `transaction_ref?`, `gross_amount?`, `discount_amount?` |
| 9 | `reservations` (code R-..., user_id, vehicle_id?, license_plate, customer_phone, zone_id, spot_id?, date/start_time/end_time wall-clock local 24/24 + qua đêm, status pending/active-legacy/completed/cancelled/expired, expires_at) | `reservations` | ✅ CÓ (nhưng semantic khác) | pending→pending, cancelled→cancelled giữ nguyên; completed→`checked_in`, expired→`no_show` (helper `localReservationStatusToPb` đã có). license_plate khớp. zone/spot khớp. | Local `code` → server không có → prefix `note` `[LOCAL:<code>]`. `user_id` → `customer?`/`created_by?` (resolve user local → customer/server-user). `date/start_time/end_time/expires_at` (wall-clock rời) → gộp thành `reserved_from*`/`reserved_to*` datetime (công thức: `date + start_time`, qua đêm +1 ngày; xem §2.5). Quota ≤2 pending/customer + sweep `expires_at` là logic local-only. `active` legacy đã migrate-012 → không sync. | `parking_lot*`, `reserved_from*`/`reserved_to*`, `status*` (`pending/confirmed/checked_in/cancelled/no_show` — local `pending` giữ chỗ tương đương server `pending`; local không có `confirmed` — pull về map thành `pending`), `vehicle_type*` (suy từ vehicle/zone), `guest_name?`/`guest_phone?` (từ user/customer), `deposit_*?` (local không có — để null), `session?` (link khi check-in consume) |
| 10 | `shifts` (**định nghĩa ca**: MORNING/AFTERNOON/NIGHT, start/end 'HH:mm', is_active) | `shifts` (**phiên ca instance**: staff*, start_at*/end_at? datetime, status open/closed, opening/closing/expected_cash, totals, handover) | ⚠️ CÓ NHƯNG KHÁC GRAIN | Cùng tên, khác nghĩa: local = lịch ca cố định; server = từng phiên mở/đóng. Không map 1-1. Hướng giải quyết §2.5: local `shifts` giữ làm master lịch; mỗi lần chấm công mở ca → tạo 1 row server `shifts` (shift_name = code local, staff, start_at, opening_cash). | Local không có totals/handover/instance fields — tính lúc đóng ca. | `parking_lot*`, `staff*`, `start_at*`, `status*`, `shift_name?` (điền code local MORNING/...) |
| 11 | `attendance` (user_id, shift_id FK, work_date, check_in/out_at, opening_cash, closing_cash, handover_note, variance_note, status present/late/missing) | `attendance` | ✅ CÓ | work_date/check_in/out_at/opening/closing_cash/handover_note/status khớp 1-1. `shift_id` → `shift_code` enum (resolve qua bảng `shifts` local: id → code MORNING/AFTERNOON/NIGHT — server enum đúng 3 giá trị này, khớp hoàn toàn). user_id → `user*`. | `variance_note` (v014) → server không có → merge vào `handover_note` suffix `[LỆCH:<note>]` hoặc bỏ khi null. | `user*`, `shift_code*`, `work_date*`, `opening_cash*` (bắt buộc — local default 0, khớp) |
| 12 | `pass_refunds` (monthly_pass_id, amount, method, reason, refunded_at, created_by; append-only) | `refunds` | ⚠️ TƯƠNG ĐƯƠNG KHÁC SHAPE | amount↔amount, reason↔reason (bắt buộc cả 2 bên), refunded_at↔refunded_at. method local (cash/transfer/card/e_wallet) → server (cash/bank_transfer/original_method): transfer→bank_transfer, card/e_wallet→original_method. | Local không có `payment` link bắt buộc + workflow duyệt (`requested/approved/rejected/completed`). Push refund local → tạo `refunds` với `status='completed'`, `requested_by`/`approved_by` = staff thực hiện, `payment` = payment gốc của pass (tìm theo monthly_pass_id, mới nhất). `monthly_pass?`/`session?` điền trực tiếp. | `parking_lot*`, `payment*` (bắt buộc!), `status*`, `requested_by*`, `method?` |

### 1.1 Map enum/role đã có sẵn (tái dùng `src/main/pb-client.ts`)

- Role: `admin→system_admin`, `staff→staff`, `customer→customer`, `guest→null` (không có row server).
  Server→local: `system_admin/parking_manager→admin`, `staff→staff`, `customer→customer`.
- `parking_sessions.status`: `parked↔parking`, còn lại giữ nguyên.
- `parking_spots.status`: `available↔empty`, còn lại giữ nguyên.
- `reservations.status`: local `pending→pending`, `completed→checked_in`, `cancelled→cancelled`,
  `expired→no_show`; chiều về `confirmed→pending` (local không có confirmed).
- `payments.method`: `cash→cash`, `transfer→bank_transfer`, `card→bank_transfer` (+note `card`),
  `e_wallet→momo`.
- `monthly_passes.status`: 1-1 cả 5 giá trị (pending đã tồn tại trên server — BE-040 closed).

### 1.2 Collections server không đụng (giữ nguyên)

`organizations`, `parking_lots` (do system_admin cấp, desktop chỉ đọc `parking_lot` id),
`lot_settings`, `gates`, `devices`, `pricing_rules` (đọc để map giá), `promotions`, `contracts`,
`access_cards`, `monthly_pass_history`, `invoices`, `invoice_items`, `expenses`, `incidents`,
`services`, `service_orders`, `notifications`, `daily_summaries`, `activity_logs`,
`_mfas/_otps/_externalAuths/_authOrigins/_superusers`, `customers` (tạo/link khi cần, không sync full),
`refunds` (chỉ push từ `pass_refunds`, §1 #12).

---

## 2. Đề xuất kiến trúc

### 2.1 Nguyên tắc

1. **Local-first giữ nguyên**: SQLite là nguồn sự thật khi offline; mọi lỗi mạng/server-từ-chối
   đều fallback local (pattern hiện tại trong `pb-client.ts`/`auth.ts` — không đổi).
2. **Server là nguồn sự thật khi online đa thiết bị**: mobile + desktop dùng chung PocketBase;
   xung đột giải quyết bằng luật tường minh (§2.3), không im lặng mất dữ liệu.
3. **Không sửa schema local hiện tại** trừ 2 bảng sync mới (`sync_outbox`, `sync_state`).
   Không đổi response envelope, không đụng auth flow V1 (login/register đã chạy).
4. **Mọi collection server đều có `parking_lot*`** (trừ `users`/`organizations`) — mọi push/filter
   đều kèm lot id (`requirePbParkingLot`/`pbLotFilter` đã có).

### 2.2 Outbox pattern (push)

Bảng mới **`sync_outbox`** (migration mới, file-level backup như mọi migration):

```sql
CREATE TABLE IF NOT EXISTS sync_outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity      TEXT NOT NULL CHECK (entity IN (
    'users','zones','spots','vehicles','customers','passes','pass_refunds',
    'sessions','payments','reservations','shifts','attendance')),
  entity_id   INTEGER NOT NULL,          -- id local của row nguồn
  op          TEXT NOT NULL CHECK (op IN ('upsert','delete')),
  payload     TEXT NOT NULL DEFAULT '{}', -- JSON snapshot đã map sang shape server
  device_id   TEXT NOT NULL DEFAULT '',   -- định danh máy quầy (xem §2.3)
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at   TEXT NULL,                  -- NULL = chưa đẩy
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON sync_outbox(synced_at, id);
```

- Mọi write local thành công (trong cùng transaction với nghiệp vụ) → INSERT 1 row outbox
  (`synced_at` NULL). Worker nền (interval 15–30s, chỉ khi `pbGetStatus().online`) lấy batch
  theo `id` ASC, push lên server, đánh `synced_at` khi 201/204, tăng `attempts` + `last_error`
  khi lỗi (backoff: bỏ qua row lỗi >5 lần trong phiên, retry phiên sau).
- `device_id`: sinh 1 lần/máy (UUID lưu `app_config`), kèm mọi payload có hỗ trợ
  (`note` prefix `[DEV:<8 ký tự>]` cho collections không có cột device; sessions có `entry_device?`
  thì điền relation nếu đã map device, nếu chưa thì prefix note).
- Delete: local không xóa cứng nhiều bảng (vehicles/sessions/payments giữ lịch sử) nên `op='delete'`
  hiếm — chỉ dùng khi admin xóa zone/spot/user; server `deleteRule` hạn chế (staff không xóa pass)
  → worker map 403 thành `last_error` vĩnh viễn + cảnh báo, không retry vô hạn.

Bảng mới **`sync_state`** (con trỏ pull + map id):

```sql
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
```

### 2.3 Pull + conflict

- Pull: worker gọi `GET /api/collections/<name>?filter=updated >= "<last_pull>" && <pbLotFilter>&sort=updated`
  cho từng entity theo thứ tự §2.4; cập nhật `last_pull` = max `updated`; upsert local qua `sync_idmap`.
- **Luật conflict — Last-Write-Wins + device_id** (đề xuất):
  so sánh `updated` (server, autodate UTC) với `updated_at` local (chuyển về UTC để so).
  Bên nào mới hơn thắng; khi chênh < 60s (đồng hồ lệch) → **bản server thắng** (deterministic,
  tránh flip-flop giữa 2 máy), log vào `activity` local để đối soát.
  - Trade-off (ghi rõ): LWW đơn giản, không mất công merge field, phù hợp dữ liệu quầy
    (check-in/out là append, ít sửa cùng row). Nhược điểm: sửa đồng thời 2 máy trên cùng 1 row
    (vd: 2 thu ngân sửa note vé) → bản cũ mất. Chấp nhận vì tần suất thấp + có log;
    KHÔNG dùng vector-clock/CRDT (quá nặng cho SQLite + team hiện tại).
  - Ngoại lệ không LWW: `parking_spots.status` — trạng thái chỗ là **derived** từ sessions
    (occupied khi có session `parking`), nên worker **tái tính từ sessions** thay vì tin LWW;
    `payments`/`pass_refunds` append-only → không update, trùng thì bỏ qua theo idmap.
- `device_id` dùng để: (a) bỏ qua echo (row do chính máy đẩy lên khi pull về), (b) hiển thị
  "máy nào sửa cuối" ở màn đối soát, (c) phá hòa khi timestamp bằng nhau (device_id nhỏ thắng).

### 2.4 Thứ tự push/pull an toàn (reference trước, transaction sau)

```
PUSH (outbox worker, theo entity):
  1. zones → 2. spots (cần zone remote_id) → 3. customers/users → 4. vehicles (cần customer)
  5. passes (cần customer+vehicle) → 6. reservations (cần zone/spot, vehicle optional)
  7. sessions (cần vehicle/zone/spot/pass/reservation) → 8. payments (cần session/pass)
  9. pass_refunds→refunds (cần payment) → 10. shifts(instance)/attendance
PULL (ngược nhẹ để FK local đủ trước khi upsert con):
  zones → spots → customers → vehicles → passes → reservations → sessions → payments → refunds → shifts → attendance
```

- Trong 1 batch push, worker sắp xếp outbox rows theo thứ tự trên (không theo `id` thuần).
- Row thiếu dependency (chưa có remote_id cha) → để lại, retry batch sau (không chặn cả batch).

### 2.5 Các điểm map đặc biệt (quyết định thiết kế)

1. **`both` (zone 2 loại xe)**: server `vehicle_type` đơn → khi push zone `both`, tạo **2 rows server**
   (cùng name + suffix `[MOTO]`/`[OTO]`? hoặc 2 zones riêng) — đề xuất: tách 2 rows, giữ map
   `local_id → [remote_id1, remote_id2]` trong `sync_idmap` (cho phép 1-nhiều). Spots phân về row đúng loại xe.
2. **Giá vé (`price_per_hour/day`)**: không push vào `zones`; tạo 2 `pricing_rules`
   (hourly + daily_cap) cho lot. Desktop vẫn tính giá bằng logic local hiện tại (không đổi billing).
3. **`pass_code`/`reservation.code`**: server không có cột → prefix `note` + `sync_idmap` là nguồn map chính.
4. **Reservation datetime**: `reserved_from = date + ' ' + start_time`, `reserved_to = date + ' ' + end_time`
   (+1 ngày khi `end <= start` — qua đêm). `expires_at` local không có counterpart → bỏ (server không sweep;
   desktop vẫn sweep local).
5. **Shift instance**: mở ca (attendance check-in) → tạo row server `shifts`
   (`staff`, `start_at=now`, `opening_cash`, `shift_name=<code local>`, `status='open'`);
   đóng ca → PATCH `end_at/closing_cash/status='closed'` + totals. Pull: instance server từ máy khác
   → tạo attendance local tương ứng (user phải tồn tại — nếu chưa thì tạo user shell `is_active=0`? đề xuất:
   bỏ qua + cảnh báo, admin import user trước).
6. **Ảnh entry/exit**: local không có — V1 sync bỏ qua file (để null); mobile chụp ảnh → pull về bỏ qua
   (không lưu local, tránh phình DB).

> **Ghi chú triển khai BE-D2 (BE-044) — khác biệt so với §2.5 gốc:**
> - **`both` zones**: D1 `sync_idmap` PK = `(entity, local_id)` nên map **1:1** (chưa hỗ trợ 1-n của §2.5#1).
>   BE-D2 chọn phương án plan cho phép "chọn 1 + ghi chú": push **1 row server** `vehicle_type='motorbike'`
>   + `floor_label='<code>|BOTH'` để đối soát. Tách 2 rows cần nâng idmap 1-n (chưa làm — để phase sau).
> - **`price_per_hour/day`**: D2 **không** tạo `pricing_rules` (để D3/phase giá); `zones` chỉ push
>   name/vehicle_type/capacity/status/floor_label/sort_order.
> - **`pass_code`→`note`** đúng §2.5#3: `[LOCAL:<code>]` + `[CANCEL:<lý do>]` (khi hủy/từ chối) + `[DEV:xxxxxxxx]`.
> - **`customers`**: local **không có bảng** → worker tạo/link inline từ owner (vehicle) hoặc customer_name/phone
>   (pass). Khoá idmap tổng hợp: `vehicle.id` (dương) cho customer của xe; `-pass.id` (âm) cho customer của vé
>   (tránh trùng key dương của vehicle).
> - **`pass_refunds` KHÔNG push ở D2** (out-of-scope → D3 `refunds`); hủy vé vẫn enqueue `passes` upsert
>   (status/cancel_reason) nên vé vẫn đồng bộ.
> - **Check-in tạo xe mới KHÔNG hook** (defer D3 cùng sessions).
> - **403** → `last_error` prefix `[PERMANENT]`, batch sau lọc bỏ (không đổi schema). **Lỗi >5 lần/phiên**
>   đếm bằng `Map` module-level (reset khi restart), DB `attempts` vẫn tăng để đối soát.

---

## 3. Chia phase + rủi ro

### Phase BE-D1 — Nền sync (desktop trước, không đụng nghiệp vụ)

- Migration `sync_outbox` + `sync_state` + `sync_idmap`; `device_id` trong `app_config`;
  worker push/pull + IPC `sync:status`/`sync:now`; log file riêng.
- Chỉ sync **read-only pull** `zones/spots` (desktop khác lot không thấy dữ liệu nhau qua `pbLotFilter`).
- Rủi ro: thấp (không đổi write path). Rollback: tắt worker, xóa 3 bảng mới.

### Phase BE-D2 — Push reference data (zones/spots/vehicles/customers/passes)

- Hook INSERT outbox vào transaction tạo/sửa zone/spot/vehicle/pass/customer; worker push theo §2.4.
- Xử lý `both`, `pass_code→note`, `owner→customer`, `pending` (đã có sẵn — không cần fix BE-040 nữa).
- Rủi ro: trung bình — sai map `parking_lot` → lọt dữ liệu sang bãi khác (mitigate: `requirePbParkingLot`
  chặn push khi chưa cấu hình; test lot staging trước).

### Phase BE-D3 — Push transaction (sessions/payments/reservations/refunds)

- Outbox cho check-in/out, thu phí, đặt chỗ, hoàn vé; idempotency qua `sync_idmap`
  (mất mạng giữa chừng retry không tạo trùng — tra idmap trước khi POST).
- Rủi ro: cao — trùng thu phí / mất thanh toán. Mitigate: payments append-only + đối soát
  `expected_cash` cuối ca; worker dừng push payments khi phát hiện lệch và báo đỏ.
- **Kết quả triển khai BE-045 (D3):**
  - **Coalescing outbox**: 2 lần ghi cùng `(entity, entity_id)` khi row trước CHƯA đẩy
    (VD check-in `parked` → check-out `completed` trước khi worker chạy) → UPDATE payload
    row cũ thay vì thêm row mới (tránh retry đẩy lệch thứ tự làm server nhận trạng thái cũ).
  - **Payment append-only dedup**: không PATCH; trước create tra `sync_idmap`, nếu chưa có
    thì `find` theo tag note `[PAY:<dev8|local>:<localId>]` (mất response vẫn không thu trùng);
    lệch `amount` server → khoá ngay.
  - **Refund (`pass_refunds`→`refunds`)**: cần pass đã map + payment gốc (payment mới nhất
    của pass) đã map + user online (`requested_by`/`approved_by` bắt buộc server) → thiếu thì
    `deferred` (giữ pending, retry batch sau). Dedup tag `[REF:<dev8|local>:<localId>]`.
  - **Safety gate tiền**: 3 lỗi payment liên tiếp, lệch số tiền, hoặc 403 → khoá push nhóm
    `payments` (giữ row pending, KHÔNG xoá/undo local); `sync:status` trả
    `payment_blocked`/`payment_block_reason`.
  - **Thứ tự push**: `reservations` TRƯỚC `sessions` (session link được reservation đã map),
    `payments` TRƯỚC `pass_refunds` (refund resolve payment gốc) — sửa lại thứ tự literal.
  - **Sweep reservation** (`sweepExpiredReservations`) cũng enqueue `expired`→`no_show`
    (bọc try/catch, không làm fail sweep khi bảng sync chưa migrate).

### Phase BE-D4 — Shifts/attendance + conflict UI

- Shift instance 2 chiều + màn hình "xung đột sync" (hiện LWW log cho thu ngân kiểm).
- Rủi ro: trung bình — grain khác nhau (§1 #10) dễ hiểu nhầm số liệu ca. Mitigate: số liệu báo cáo
  vẫn tính từ SQLite local; server chỉ để share.

### Phase MOB-1 — Mobile (sau khi BE-D1→D3 xong trên desktop)

- Mobile đọc/ghi trực tiếp PocketBase (không qua SQLite desktop); dùng cùng map enum §1.1.
- Mobile KHÔNG tạo `pricing_rules`/sửa `zones` (read-only reference); chỉ tạo sessions/reservations/payments.
- Rủi ro: trung bình — auth `users` + `assigned_lots` rule phức tạp (customer chỉ thấy lot mình).
  Mitigate: test role customer/staff trên lot staging; mobile login dùng cùng `pbRoleToLocal`.

### Ma trận rủi ro tổng

| Rủi ro | Phase | Mức | Giảm thiểu |
|--------|-------|-----|------------|
| Lọt dữ liệu sang bãi khác (sai `parking_lot`) | D2/D3 | Cao | Chặn push khi chưa cấu hình lot; filter mọi pull; test lot staging |
| Trùng/mất payment khi retry | D3 | Cao | Append-only + idmap idempotency + dừng khi lệch đối soát |
| Mất note/lý do khi merge field (cancel/variance/tendered) | D2/D3 | Trung bình | Prefix chuẩn `[LOCAL:/CANCEL:/LỆCH:/ĐƯA:]`, không cắt chuỗi âm thầm |
| Đồng hồ lệch → LWW sai | D1 | Trung bình | Ngưỡng 60s + server thắng + log đối soát |
| Shift grain khác → sai số ca | D4 | Trung bình | Báo cáo từ local; server chỉ share |
| Superuser tạm hết hạn/mất | D1 | Thấp | Đã verify còn sống 2026-12-05; xin superuser riêng cho sync trước D2 |

---

## Phụ lục — bằng chứng LIST thật (2026-12-05)

- `GET /api/health` → 200 `API is healthy`.
- `POST /api/collections/_superusers/auth-with-password` (`tam@local.dev`) → 200.
- `GET /api/collections?perPage=50` → 200, **36 collections**:
  `_mfas, _otps, _externalAuths, _authOrigins, _superusers, users, organizations, parking_lots,
  lot_settings, gates, zones, parking_spots, devices, pricing_rules, promotions, customers, contracts,
  vehicles, access_cards, monthly_passes, monthly_pass_history, shifts, parking_sessions, reservations,
  payments, refunds, invoices, invoice_items, expenses, incidents, services, service_orders,
  notifications, daily_summaries, activity_logs, attendance`.
- `GET /api/collections/<tên>` từng collection §1 → field/enum/relation như bảng trên
  (đặc biệt `monthly_passes.status` **đã gồm `pending**`, `attendance` tồn tại độc lập id `pbc_9142083765`,
  `refunds` tách khỏi `payments`).
- Không thực hiện bất kỳ POST/PATCH/DELETE nào lên server trong quá trình khảo sát.

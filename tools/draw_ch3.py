# -*- coding: utf-8 -*-
"""Ve Hinh 3.1 - 3.4 cho bao cao Do an 1."""
from PIL import Image, ImageDraw, ImageFont

INK = (15, 23, 42)
MUT = (100, 116, 139)
BLUE, BLUE_BG = (22, 119, 255), (234, 242, 255)
GREEN, GREEN_BG = (22, 163, 74), (234, 251, 239)
PURP, PURP_BG = (124, 58, 237), (241, 234, 254)
AMBER, AMBER_BG = (217, 119, 6), (254, 243, 199)
FB = "C:/Windows/Fonts/arialbd.ttf"
FR = "C:/Windows/Fonts/arial.ttf"
OUT = "C:/Users/Tran Minh Luan/Downloads/"


def F(bold, size):
    return ImageFont.truetype(FB if bold else FR, size)


def new(w, h):
    im = Image.new("RGB", (w, h), (255, 255, 255))
    return im, ImageDraw.Draw(im)


def box(d, x0, y0, x1, y1, line, fill, w=3, r=14):
    d.rounded_rectangle([x0, y0, x1, y1], radius=r, outline=line, width=w, fill=fill)


def txt_c(d, x0, x1, y, s, f, color=INK):
    bb = d.textbbox((0, 0), s, font=f)
    d.text(((x0 + x1 - (bb[2] - bb[0])) / 2 - bb[0], y), s, font=f, fill=color)


def actor(d, cx, y, label, fnt):
    d.ellipse([cx - 16, y, cx + 16, y + 32], outline=INK, width=3)
    d.line([cx, y + 32, cx, y + 78], fill=INK, width=3)
    d.line([cx - 24, y + 50, cx + 24, y + 50], fill=INK, width=3)
    d.line([cx, y + 78, cx - 20, y + 116], fill=INK, width=3)
    d.line([cx, y + 78, cx + 20, y + 116], fill=INK, width=3)
    txt_c(d, cx - 110, cx + 110, y + 120, label, fnt)


def ellipse(d, x0, y0, x1, y1, label, fnt, line=BLUE, fill=BLUE_BG):
    d.ellipse([x0, y0, x1, y1], outline=line, width=3, fill=fill)
    txt_c(d, x0, x1, y0 + (y1 - y0) / 2 - 13, label, fnt)


def link(d, x0, y0, x1, y1, color=(180, 190, 205)):
    d.line([x0, y0, x1, y1], fill=color, width=2)


# ================= 3.1 Use case tong quat =================
UC = [
    ("UC-01", "Đăng nhập/đăng xuất"), ("UC-02", "Xem sơ đồ chỗ trống"),
    ("UC-03", "Check-in xe"), ("UC-04", "Check-out + thu phí"),
    ("UC-05", "Quét vé QR"), ("UC-06", "ANPR biển số"),
    ("UC-07", "Bán/gia hạn vé"), ("UC-08", "Duyệt/hủy vé"),
    ("UC-09", "Đăng ký + đặt chỗ"), ("UC-10", "Xem vé QR của tôi"),
    ("UC-11", "Chấm công"), ("UC-12", "Bàn giao két"),
    ("UC-13", "Báo cáo M1"), ("UC-14", "Cấu hình M2"),
    ("UC-15", "Backup/restore"), ("UC-16", "Users + phân quyền"),
    ("UC-17", "Thông báo E1–E4"), ("UC-18", "Khóa QR"),
]
USE = {"Guest": {2}, "Customer": {1, 2, 9, 10, 17}, "Staff": {1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 17, 18},
       "Admin": {1, 2, 13, 14, 15, 16}}
im, d = new(1600, 980)
fT, fA, fU = F(True, 30), F(True, 22), F(False, 18)
txt_c(d, 0, 1600, 24, "HỆ THỐNG QUẢN LÝ ĐỖ XE", fT, BLUE)
d.rounded_rectangle([330, 90, 1270, 900], radius=18, outline=MUT, width=3)
cols, ew, eh, gx = 3, 290, 62, 18
xs = [345, 653, 961]
ys = [150 + i * (62 + 30) for i in range(6)]
for i, (code, name) in enumerate(UC):
    c, r = i % 3, i // 3
    ellipse(d, xs[c], ys[r], xs[c] + ew, ys[r] + eh, "%s: %s" % (code, name), fU)
actor(d, 150, 420, "Guest", fA)
actor(d, 150, 640, "Khách hàng", fA)
actor(d, 1450, 420, "Nhân viên", fA)
actor(d, 1450, 640, "Admin", fA)
mp = {"Guest": 450, "Khách hàng": 670, "Nhân viên": 450, "Admin": 670}
for aname, idxs in (("Guest", USE["Guest"]), ("Khách hàng", USE["Customer"]),
                    ("Nhân viên", USE["Staff"]), ("Admin", USE["Admin"])):
    left = aname in ("Guest", "Khách hàng")
    ax = 185 if left else 1415
    for k in idxs:
        c, r = (k - 1) % 3, (k - 1) // 3
        ex = xs[c] if left else xs[c] + ew
        link(d, ax, mp[aname], ex, ys[r] + eh / 2)
im.save(OUT + "Hinh-3.1-UseCase-TongQuat.png")

# ================= 3.2 Use case chi tiet =================
im, d = new(1600, 980)
txt_c(d, 0, 1600, 24, "PHÂN HỆ QUẦY VÀ PHÂN HỆ QUẢN TRỊ", fT, BLUE)
box(d, 60, 100, 1000, 880, BLUE, BLUE_BG)
txt_c(d, 60, 1000, 120, "PHÂN HỆ QUẦY (Nhân viên)", F(True, 24), BLUE)
quay = ["UC-03: Check-in xe", "UC-04: Check-out + thu phí", "UC-05: Quét vé QR",
        "UC-06: ANPR biển số", "UC-07: Bán/gia hạn vé", "UC-08: Duyệt/hủy vé",
        "UC-11: Chấm công", "UC-12: Bàn giao két", "UC-17: Thông báo E1–E4", "UC-18: Khóa QR"]
for i, t in enumerate(quay):
    c, r = i % 2, i // 2
    ellipse(d, 100 + c * 440, 180 + r * 132, 100 + c * 440 + 410, 180 + r * 132 + 66, t, fU)
actor(d, 130, 430, "Nhân viên", fA)
box(d, 1060, 100, 1540, 880, PURP, PURP_BG)
txt_c(d, 1060, 1540, 120, "PHÂN HỆ QUẢN TRỊ (Admin)", F(True, 24), PURP)
adm = ["UC-13: Báo cáo M1", "UC-14: Cấu hình M2", "UC-15: Backup/restore", "UC-16: Users + phân quyền"]
for i, t in enumerate(adm):
    ellipse(d, 1090, 200 + i * 150, 1510, 200 + i * 150 + 66, t, fU, PURP, PURP_BG)
actor(d, 130, 430, "Nhân viên", fA)
for r in range(5):
    link(d, 165, 460, 100, 180 + r * 132 + 33)
    link(d, 165, 460, 540, 180 + r * 132 + 33)
actor(d, 1470, 430, "Admin", fA)
for i in range(4):
    link(d, 1435, 460, 1510, 200 + i * 150 + 33)
im.save(OUT + "Hinh-3.2-UseCase-Quay-Quantri.png")

# ================= 3.3 Class diagram =================
CLS = [
    ("User", ["username, password_hash", "role_id, permissions[5]", "phone, must_change"], ["N-1 Role", "1-N Session/Payment"]),
    ("Vehicle", ["license_plate (UQ)", "vehicle_type, owner_*"], ["1-N Session/Pass"]),
    ("ParkingSession", ["ticket_code (UQ)", "check_in/out_at, total_fee", "discount_*, status"], ["N-1 Vehicle/Zone/Spot/Pass"]),
    ("MonthlyPass", ["pass_code (UQ)", "start/end_date, price", "status, cancel_reason"], ["N-1 Vehicle/Zone"]),
    ("Reservation", ["code (UQ), date/start/end", "status, expires_at"], ["N-1 User/Vehicle/Zone/Spot"]),
    ("ParkingZone/Spot", ["code, capacity, giá giờ/ngày", "spot_number, status"], ["Zone 1-N Spot"]),
    ("Shift/Attendance", ["code/start/end (Shift)", "work_date, opening/closing", "variance_note"], ["Shift 1-N Attendance"]),
    ("Payment/PassRefund", ["amount, method", "tendered/change, reason"], ["N-1 Session/Pass/User"]),
]
im, d = new(1600, 1380)
txt_c(d, 0, 1600, 24, "SƠ ĐỒ LỚP (CLASS DIAGRAM)", fT, BLUE)
fN, fAt = F(True, 22), F(False, 19)
for i, (name, attrs, rels) in enumerate(CLS):
    c, r = i % 2, i // 2
    x0, y0 = 60 + c * 770, 100 + r * 320
    x1, y1 = x0 + 730, y0 + 290
    box(d, x0, y0, x1, y1, BLUE, (255, 255, 255))
    d.rectangle([x0, y0, x1, y0 + 48], fill=BLUE_BG, outline=None)
    txt_c(d, x0, x1, y0 + 10, name, fN, BLUE)
    for j, a in enumerate(attrs):
        d.text((x0 + 18, y0 + 62 + j * 32), "• " + a, font=fAt, fill=INK)
    d.line([x0 + 12, y0 + 62 + len(attrs) * 32 + 4, x1 - 12, y0 + 62 + len(attrs) * 32 + 4], fill=(200, 210, 225), width=2)
    for j, s in enumerate(rels):
        d.text((x0 + 18, y0 + 70 + len(attrs) * 32 + j * 30), "«" + s + "»", font=fAt, fill=MUT)
im.save(OUT + "Hinh-3.3-Class-Diagram.png")

# ================= 3.4 ERD =================
TBL = [
    ("roles", ["id PK", "name UQ"], []),
    ("users", ["id PK", "username UQ", "password_hash", "phone UQ", "role_id FK → roles", "permissions, must_change"], []),
    ("parking_zones", ["id PK", "code UQ, name", "capacity, giá giờ/ngày", "vehicle_type_allowed"], []),
    ("parking_spots", ["id PK", "zone_id FK → zones", "spot_number, status"], []),
    ("vehicles", ["id PK", "license_plate UQ", "vehicle_type, owner_phone"], []),
    ("monthly_passes", ["id PK", "pass_code UQ", "vehicle_id FK", "zone_id FK (NULL)", "start/end_date, price, status"], []),
    ("parking_sessions", ["id PK", "ticket_code UQ", "vehicle_id FK, spot_id FK", "zone_id FK, pass_id FK", "in/out_at, fee, discount", "status"], []),
    ("payments", ["id PK", "session_id FK, pass_id FK", "amount, method", "tendered/change, received_by FK"], []),
    ("reservations", ["id PK", "code UQ", "user_id FK, vehicle_id FK", "zone_id FK, spot_id FK", "date/start/end, status"], []),
    ("shifts", ["id PK", "code UQ, name", "start/end"], []),
    ("attendance", ["id PK", "user_id FK, shift_id FK", "work_date, in/out", "opening/closing_cash, note"], []),
    ("pass_refunds", ["id PK", "pass_id FK", "amount, method, reason", "created_by FK"], []),
]
im, d = new(1600, 1560)
txt_c(d, 0, 1600, 24, "LƯỢC ĐỒ QUAN HỆ CƠ SỞ DỮ LIỆU (ERD)", fT, BLUE)
fH, fC = F(True, 21), F(False, 18)
pos = {}
for i, (name, cols, _) in enumerate(TBL):
    c, r = i % 3, i // 3
    x0, y0 = 40 + c * 515, 100 + r * 360
    x1 = x0 + 480
    h = 52 + len(cols) * 30 + 12
    y1 = y0 + h
    pos[name] = (x0, y0, x1, y1)
    box(d, x0, y0, x1, y1, PURP, (255, 255, 255))
    d.rectangle([x0, y0, x1, y0 + 46], fill=PURP_BG, outline=None)
    txt_c(d, x0, x1, y0 + 9, name, fH, PURP)
    for j, col in enumerate(cols):
        bb = "PK" in col
        d.text((x0 + 14, y0 + 54 + j * 30), ("▸ " if bb else "  ") + col, font=F(True, 18) if bb else fC, fill=INK)
rels = [(("roles", 2), ("users", 0), "1", "N"), (("parking_zones", 2), ("parking_spots", 0), "1", "N"),
        (("vehicles", 2), ("parking_sessions", 0), "1", "N"), (("parking_zones", 3), ("parking_sessions", 1), "1", "N"),
        (("monthly_passes", 2), ("parking_sessions", 2), "1", "N"), (("parking_sessions", 2), ("payments", 0), "1", "N"),
        (("users", 2), ("reservations", 0), "1", "N"), (("vehicles", 3), ("reservations", 1), "1", "N"),
        (("monthly_passes", 3), ("pass_refunds", 0), "1", "N"), (("shifts", 2), ("attendance", 0), "1", "N"),
        (("vehicles", 1), ("monthly_passes", 0), "1", "N"), (("parking_zones", 1), ("monthly_passes", 1), "1", "N")]
for (t1, e1), (t2, e2), l1, l2 in rels:
    x0, y0, x1, y1 = pos[t1]
    a0, b0, a1, b1 = pos[t2]
    p1 = ((x0 + x1) / 2, y0 if e1 == 0 else (y1 if e1 == 3 else (x0 if e1 == 1 else x1)),
          y0 if False else None)
    # don gian: noi tam canh theo edge (0 tren,1 trai,2 phai,3 duoi)
    def edge(b, e):
        x0, y0, x1, y1 = b
        return {0: ((x0 + x1) / 2, y0), 1: (x0, (y0 + y1) / 2), 2: (x1, (y0 + y1) / 2), 3: ((x0 + x1) / 2, y1)}[e]
    q1, q2 = edge(pos[t1], e1), edge(pos[t2], e2)
    d.line([q1[0], q1[1], q2[0], q2[1]], fill=(150, 160, 180), width=2)
    d.text((q1[0] + 4, q1[1] - 22), l1, font=F(True, 18), fill=PURP)
    d.text((q2[0] + 4, q2[1] - 22), l2, font=F(True, 18), fill=PURP)
im.save(OUT + "Hinh-3.4-ERD.png")
print("saved 4 figs")

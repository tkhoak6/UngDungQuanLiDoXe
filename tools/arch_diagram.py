# -*- coding: utf-8 -*-
"""Ve Hinh 2.1: So do kien truc tong the he thong quan ly do xe."""
from PIL import Image, ImageDraw, ImageFont

W, H = 1600, 1050
BG = (255, 255, 255)
INK = (15, 23, 42)
MUT = (71, 85, 105)
BLUE, BLUE_BG = (22, 119, 255), (234, 242, 255)
GREEN, GREEN_BG = (22, 163, 74), (234, 251, 239)
PURP, PURP_BG = (124, 58, 237), (241, 234, 254)
GRAY, GRAY_BG = (100, 116, 139), (248, 250, 252)
AMBER = (217, 119, 6)

FB = "C:/Windows/Fonts/arialbd.ttf"
FR = "C:/Windows/Fonts/arial.ttf"


def font(bold, size):
    return ImageFont.truetype(FB if bold else FR, size)


img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)


def box(x0, y0, x1, y1, line, fill, w=4, r=22):
    d.rounded_rectangle([x0, y0, x1, y1], radius=r, outline=line, width=w, fill=fill)


def centered(x0, x1, y, text, f, color=INK):
    bb = d.textbbox((0, 0), text, font=f)
    d.text(((x0 + x1 - (bb[2] - bb[0])) / 2 - bb[0], y), text, font=f, fill=color)


def arrow(x0, y0, x1, y1, color=MUT, w=4, both=True):
    d.line([x0, y0, x1, y1], fill=color, width=w)
    import math
    ang = math.atan2(y1 - y0, x1 - x0)
    L = 18
    for (px, py, a) in ((x1, y1, ang), (x0, y0, ang + math.pi) if both else ()):
        d.polygon([(px, py),
                   (px - L * math.cos(a - 0.42), py - L * math.sin(a - 0.42)),
                   (px - L * math.cos(a + 0.42), py - L * math.sin(a + 0.42))],
                  fill=color)


def dash(x0, y0, x1, y1, color=GRAY, w=3, seg=14, gap=10):
    import math
    dist = math.hypot(x1 - x0, y1 - y0)
    n = max(1, int(dist / (seg + gap)))
    for i in range(n):
        t0, t1 = i / n, min(1.0, (i * (seg + gap) + seg) / dist)
        d.line([x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0,
                x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1], fill=color, width=w)


FB34, FR24, FR22, FB26 = font(True, 34), font(False, 24), font(False, 22), font(True, 26)

# ---- 3 cot chinh ----
box(60, 60, 560, 640, BLUE, BLUE_BG)
centered(60, 560, 84, "DESKTOP — Tại quầy (Windows)", FB26, BLUE)
for i, t in enumerate(["Electron + React 18 + TypeScript",
                       "SQLite local (better-sqlite3) — local-first",
                       "Check-in/out • Vé tháng • Báo cáo",
                       "Backup/restore • VietQR • Hóa đơn K80"]):
    centered(60, 560, 150 + i * 52, t, FR24)

box(640, 60, 1140, 640, GREEN, GREEN_BG)
centered(640, 1140, 84, "MOBILE — Hiện trường (Android)", FB26, GREEN)
for i, t in enumerate(["Flutter + Dart (offline-first)",
                       "SQLite mirror trên máy",
                       "Đặt chỗ • QR vé • ANPR đọc biển số",
                       "Thông báo E1–E4 • Ghi nhớ đăng nhập"]):
    centered(640, 1140, 150 + i * 52, t, FR24)

box(1220, 60, 1540, 640, PURP, PURP_BG)
w = 320
for i, t in enumerate(["SERVER TRUNG TÂM", "PocketBase", "mqaue7.bot-keep.xyz",
                       "Auth (email/username)", "Users • parking_lots",
                       "attendance", "Đồng bộ 2 chiều (P2)"]):
    f = FB26 if i == 0 else FR22
    c = PURP if i == 0 else INK
    centered(1220, 1540, 84 + i * 52, t, f, c)

# ---- mui ten ----
arrow(560, 250, 1220, 250, BLUE, both=True)   # desktop <-> server
arrow(1140, 420, 1220, 420, GREEN, both=True)  # mobile <-> server
arrow_label_0 = "Online-first"
bb0 = d.textbbox((0, 0), arrow_label_0, font=FR22)
cx = (560 + 1220) / 2
d.text((cx - (bb0[2] - bb0[0]) / 2, 262), arrow_label_0, font=FR22, fill=BLUE)
arrow_label_1 = "Đăng nhập → mirror local"
arrow_label_2 = "Rớt mạng → fallback local"
bb1 = d.textbbox((0, 0), arrow_label_1, font=FR22)
bb2 = d.textbbox((0, 0), arrow_label_2, font=FR22)
cx = (560 + 1220) / 2
d.text((cx - (bb1[2] - bb1[0]) / 2, 292), arrow_label_1, font=FR22, fill=BLUE)
d.text((cx - (bb2[2] - bb2[0]) / 2, 322), arrow_label_2, font=FR22, fill=BLUE)
d.text((830, 438), "Best-effort sync", font=FR22, fill=GREEN)

# ---- dich vu ngoai ----
centered(60, 1540, 700, "DỊCH VỤ NGOÀI", FB26, MUT)
ext = [(60, 560, "ML Kit on-device", "Đọc biển số, không upload ảnh"),
       (640, 1140, "VietQR / Ngân hàng", "QR chuyển khoản đúng số tiền"),
       (1220, 1540, "Máy in nhiệt K80", "In hóa đơn 80mm")]
for x0, x1, t1, t2 in ext:
    box(x0, 748, x1, 940, GRAY, GRAY_BG)
    centered(x0, x1, 772, t1, FB26)
    centered(x0, x1, 826, t2, FR22)
dash(310, 748, 310, 640, AMBER)
dash(890, 748, 890, 640, AMBER)
dash(1380, 748, 890, 640, AMBER)

d.text((60, 968), "Ghi chú: Desktop và Mobile hoạt động độc lập khi mất mạng (local-first).", font=FR22, fill=MUT)

img.save("D:/hinh-2-1-kien-truc.png")
print("saved", img.size)

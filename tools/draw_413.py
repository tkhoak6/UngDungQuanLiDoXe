# -*- coding: utf-8 -*-
"""Hinh 4.13: mockup app mobile khach hang + ve QR (dung theo code that)."""
from PIL import Image, ImageDraw, ImageFont
import random

INK = (15, 23, 42); MUT = (100, 116, 139); BLUE = (22, 119, 255)
BG = (245, 247, 250); CARD = (255, 255, 255); GREEN = (22, 163, 74)
FB = "C:/Windows/Fonts/arialbd.ttf"; FR = "C:/Windows/Fonts/arial.ttf"
def F(b, s): return ImageFont.truetype(FB if b else FR, s)

W, H = 1500, 1050
im = Image.new("RGB", (W, H), (255, 255, 255)); d = ImageDraw.Draw(im)

# ---- phone frame ----
PX, PY, PW, PH = 90, 60, 430, 900
d.rounded_rectangle([PX, PY, PX + PW, PY + PH], radius=54, outline=(15, 23, 42), width=10, fill=(255, 255, 255))
d.rounded_rectangle([PX + 14, PY + 14, PX + PW - 14, PY + PH - 14], radius=42, outline=(225, 231, 239), width=2, fill=BG)
SX, SY, SW = PX + 14, PY + 14, PW - 28
def cx(x0, x1, y, s, f, c=INK):
    bb = d.textbbox((0, 0), s, font=f); d.text(((x0 + x1 - (bb[2] - bb[0])) / 2 - bb[0], y), s, font=f, fill=c)

# status bar
d.text((SX + 24, SY + 12), "9:41", font=F(True, 20), fill=INK)
d.text((SX + SW - 110, SY + 12), "4G  ▂▄▆  85%", font=F(False, 18), fill=INK)
# app bar
d.rectangle([SX, SY + 48, SX + SW, SY + 104], fill=(255, 255, 255))
d.text((SX + 24, SY + 60), "Vé", font=F(True, 26), fill=INK)
# card ve dang dung
CX0, CY0, CX1 = SX + 20, SY + 122, SX + SW - 20
d.rounded_rectangle([CX0, CY0, CX1, CY0 + 120], radius=18, fill=CARD, outline=(225, 231, 239), width=2)
d.text((CX0 + 18, CY0 + 14), "Vé đang dùng", font=F(True, 22), fill=INK)
d.rounded_rectangle([CX1 - 118, CY0 + 14, CX1 - 18, CY0 + 46], radius=16, fill=(234, 251, 239))
cx(CX1 - 118, CX1 - 18, CY0 + 18, "● Còn hạn", F(True, 17), GREEN)
d.text((CX0 + 18, CY0 + 50), "MT-2026-0001 · 51H-12345", font=F(True, 21), fill=INK)
d.text((CX0 + 18, CY0 + 82), "Khu A · Ô Tô  |  01/12 → 31/12/2026", font=F(False, 19), fill=MUT)
# QR box
QX0, QY0, QX1 = CX0, CY0 + 140, CX1
d.rounded_rectangle([QX0, QY0, QX1, QY0 + 300], radius=18, fill=CARD, outline=(225, 231, 239), width=2)
d.text((QX0 + 18, QY0 + 12), "Mã QR vé của bạn", font=F(True, 21), fill=INK)
d.text((QX0 + 18, QY0 + 42), "Đưa cho quầy quét lúc ra/vào", font=F(False, 18), fill=MUT)
# fake QR matrix (minh hoa)
random.seed(7)
QS, N, M = 150, 25, 6
qx = (QX0 + QX1) / 2 - QS / 2; qy = QY0 + 82
d.rectangle([qx - 10, qy - 10, qx + QS + 10, qy + QS + 10], fill=(255, 255, 255), outline=(225, 231, 239), width=2)
def finder(fx, fy):
    s = M * 7
    d.rectangle([fx, fy, fx + s, fy + s], fill=INK)
    d.rectangle([fx + M, fy + M, fx + s - M, fy + s - M], fill=(255, 255, 255))
    d.rectangle([fx + 2 * M, fy + 2 * M, fx + s - 2 * M, fy + s - 2 * M], fill=INK)
for i in range(N):
    for j in range(N):
        if random.random() < 0.45:
            d.rectangle([qx + i * M, qy + j * M, qx + (i + 1) * M, qy + (j + 1) * M], fill=INK)
finder(qx, qy); finder(qx + QS - 7 * M, qy); finder(qx, qy + QS - 7 * M)
d.text((QX0 + 18, QY0 + 252), "P1.MT-2026-0001.51H12345.[ký HMAC]", font=F(False, 17), fill=MUT)
# nut sao chep
BX0, BY0, BX1 = QX0, QY0 + 318, QX1
d.rounded_rectangle([BX0, BY0, BX1, BY0 + 52], radius=14, fill=BLUE)
cx(BX0, BX1, BY0 + 13, "Sao chép mã", F(True, 21), (255, 255, 255))
# bottom nav
NY = SY + (PH - 28) - 78
d.rectangle([SX, NY, SX + SW, SY + PH - 28], fill=(255, 255, 255), outline=(225, 231, 239), width=2)
tabs = ["Sơ đồ", "Đặt chỗ", "Xe tôi", "Vé", "Cá nhân"]
tw = SW / 5
for i, t in enumerate(tabs):
    sel = (t == "Vé")
    cx(SX + i * tw, SX + (i + 1) * tw, NY + 10, "●" if sel else "○", F(True, 20), BLUE if sel else MUT)
    cx(SX + i * tw, SX + (i + 1) * tw, NY + 36, t, F(True, 17), BLUE if sel else MUT)

# ---- chu thich phai ----
NX = PX + PW + 70
d.text((NX, 120), "App mobile — Khách hàng", font=F(True, 34), fill=BLUE)
notes = [("1. Tab “Vé” (1 trong 5 tabs", "Sơ đồ · Đặt chỗ · Xe tôi · Vé · Cá nhân)"),
         ("2. Thẻ “Vé đang dùng”", "mã vé + biển số + khu + hạn dùng"),
         ("3. Mã QR cá nhân", "khách đưa cho quầy quét lúc ra/vào;"),
         ("", "mỗi vé chỉ đúng 1 xe đã đăng ký"),
         ("4. Hết hạn/pending", "báo rõ trạng thái, nút đăng ký vé mới")]
y = 210
for a, b in notes:
    if a: d.text((NX, y), a, font=F(True, 24), fill=INK); y += 38
    d.text((NX + (24 if a else 0), y), b, font=F(False, 23), fill=MUT); y += 44
d.text((NX, 760), "Dữ liệu chữ khớp 100% code thật", font=F(False, 22), fill=MUT)
d.text((NX, 800), "(app_bar, destinations, Section A/B", font=F(False, 22), fill=MUT)
d.text((NX, 840), "customer_more.dart, app.dart).", font=F(False, 22), fill=MUT)

im.save("C:/Users/Tran Minh Luan/Downloads/Hinh-4.13-Mobile-Khach-QR.png")
print("saved")

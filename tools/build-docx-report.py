# -*- coding: utf-8 -*-
"""Build Đồ án 1 .docx (bản mới) — chạy: python tools/build-docx-report.py"""
import datetime
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

TARGET = r"C:\Users\Tran Minh Luan\Downloads\ĐỒ ÁN 1 (KTPM2411014-KTPM2411025) - BẢN MỚI.docx"
FONT = "Times New Roman"
SIZE = 13

doc = Document()

# ---- base style ----
normal = doc.styles["Normal"]
normal.font.name = FONT
normal.font.size = Pt(SIZE)
normal.element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
for i in range(1, 10):
    hs = doc.styles[f"Heading {i}"]
    hs.font.name = FONT
    hs.font.color.rgb = RGBColor(0, 0, 0)

sec = doc.sections[0]
sec.top_margin = Cm(2.5); sec.bottom_margin = Cm(2.5)
sec.left_margin = Cm(3); sec.right_margin = Cm(2)

def para(text="", bold=False, italic=False, size=SIZE, align=None, style=None, space_after=6):
    p = doc.add_paragraph(style=style)
    r = p.add_run(text)
    r.font.name = FONT; r.font.size = Pt(size); r.bold = bold; r.italic = italic
    r.font._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
    if align is not None: p.alignment = align
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.line_spacing = 1.3
    return p

def h1(t): return para(t, bold=True, size=14, style="Heading 1")
def h2(t): return para(t, bold=True, size=13, style="Heading 2")
def h3(t): return para(t, bold=True, size=13, style="Heading 3")
def body(t): return para(t)
def bullet(t, level=0):
    p = doc.add_paragraph(style="List Bullet")
    p.clear(); r = p.add_run(t)
    r.font.name = FONT; r.font.size = Pt(SIZE)
    r.font._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
    return p
def center(t, bold=False, size=SIZE, italic=False):
    return para(t, bold=bold, size=size, italic=italic, align=WD_ALIGN_PARAGRAPH.CENTER)
def add_table(headers, rows):
    tb = doc.add_table(rows=1, cols=len(headers))
    tb.style = "Table Grid"; tb.alignment = WD_TABLE_ALIGNMENT.CENTER
    for j, htxt in enumerate(headers):
        c = tb.rows[0].cells[j]; c.text = ""
        r = c.paragraphs[0].add_run(htxt); r.bold = True
        r.font.name = FONT; r.font.size = Pt(12)
    for row in rows:
        cells = tb.add_row().cells
        for j, v in enumerate(row):
            cells[j].text = ""; r = cells[j].paragraphs[0].add_run(str(v))
            r.font.name = FONT; r.font.size = Pt(12)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return tb
def fig(num, title):
    p = para(f"[Hình {num}: {title} — Sinh viên tự chụp màn hình và dán ảnh vào khung này]", italic=True, align=WD_ALIGN_PARAGRAPH.CENTER)
    box = doc.add_table(rows=1, cols=1); box.style = "Table Grid"
    cell = box.rows[0].cells[0]
    cell.width = Cm(15)
    rp = cell.paragraphs[0]; rp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    rr = rp.add_run(f"(Khung ảnh {num} — kích thước gợi ý 15 × 8 cm)")
    rr.font.name = FONT; rr.font.size = Pt(11); rr.italic = True
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
def page_break():
    doc.add_paragraph().add_run().add_break(docx.enum.text.WD_BREAK.PAGE)
import docx.enum.text

C = WD_ALIGN_PARAGRAPH.CENTER

# ================= BÌA =================
for _ in range(2): doc.add_paragraph()
center("TRƯỜNG ĐẠI HỌC KỸ THUẬT – CÔNG NGHỆ CẦN THƠ", bold=True, size=14)
center("KHOA CÔNG NGHỆ THÔNG TIN", bold=True, size=14)
center("–––––––o0o–––––––", size=13)
doc.add_paragraph()
center("ĐỒ ÁN KỸ THUẬT PHẦN MỀM 1", bold=True, size=18)
doc.add_paragraph()
center("XÂY DỰNG ỨNG DỤNG QUẢN LÝ ĐỖ XE", bold=True, size=16)
doc.add_paragraph(); doc.add_paragraph()
center("Giảng viên hướng dẫn: ThS. Lê Thanh Vinh", size=13)
center("Sinh viên thực hiện:", size=13)
center("1. Nguyễn Phúc Duy — MSSV KTPM2411014", size=13)
center("2. Trần Minh Khoa — MSSV KTPM2411025", size=13)
for _ in range(3): doc.add_paragraph()
center("Cần Thơ, tháng 12 năm 2026", italic=True, size=13)
page_break()

# ================= LỜI CAM ĐOAN =================
h1("LỜI CAM ĐOAN")
body("Tôi xin cam đoan đề tài “Xây dựng ứng dụng quản lý đỗ xe” được tiến hành công khai, là công trình nghiên cứu dựa trên sự nỗ lực của bản thân tôi và cộng sự trong thời gian qua.")
body("Các số liệu và kết quả nghiên cứu của đề tài là trung thực, không sao chép hoặc sử dụng kết quả của đề tài nghiên cứu nào tương tự. Mọi sự giúp đỡ cho việc xây dựng cơ sở lý thuyết đều được trích dẫn nguồn đầy đủ. Các đoạn mã, hình ảnh giao diện và số liệu vận hành trong báo cáo này đều được trích từ kho mã nguồn của nhóm (xe desktop Electron + mobile Flutter + server PocketBase) tại thời điểm tháng 12/2026, phiên bản 0.4.0.")
body("Tôi xin chịu hoàn toàn trách nhiệm nếu có sự không trung thực trong thông tin sử dụng trong công trình nghiên cứu này.")
doc.add_paragraph()
para("Cần Thơ, ngày 03 tháng 12 năm 2026", italic=True, align=2)
para("Tác giả đề tài", bold=True, align=2)
doc.add_paragraph(); doc.add_paragraph()
para("Nguyễn Phúc Duy & Trần Minh Khoa", bold=True, align=2)
page_break()

# ================= LỜI CẢM ƠN =================
h1("LỜI CẢM ƠN")
body("Trong suốt quá trình học tập, nghiên cứu và hoàn thành Đồ án 1 với đề tài “Xây dựng ứng dụng quản lý đỗ xe”, em đã nhận được rất nhiều sự quan tâm, hỗ trợ và hướng dẫn tận tình từ quý thầy cô cùng bạn bè.")
body("Lời đầu tiên, em xin gửi lời cảm ơn chân thành và sâu sắc nhất đến Thầy Lê Thanh Vinh — giảng viên đã trực tiếp hướng dẫn và đồng hành cùng em trong suốt thời gian thực hiện đề tài. Nhờ những định hướng về kiến trúc client–server, quy trình phân tích thiết kế và kỷ luật kiểm chứng số liệu, nhóm đã hoàn thành được sản phẩm chạy thật: desktop local-first tại quầy, mobile Android cho khách/nhân viên hiện trường và server PocketBase trung tâm.")
body("Em cũng xin gửi lời cảm ơn đến Ban Giám hiệu cùng toàn thể quý thầy cô trong Khoa Công nghệ Thông tin đã tạo dựng môi trường học tập chất lượng, truyền đạt cho em hệ thống kiến thức nền tảng về công nghệ phần mềm, cơ sở dữ liệu và lập trình di động.")
body("Mặc dù đã nỗ lực hết mình để nghiên cứu, phân tích và xây dựng hệ thống một cách chỉn chu nhất, nhưng do giới hạn về mặt thời gian cũng như kinh nghiệm thực tiễn, bài báo cáo và sản phẩm chắc chắn vẫn còn thiếu sót. Em rất mong nhận được ý kiến đóng góp của thầy để tiếp tục hoàn thiện ở Đồ án 2.")
body("Một lần nữa, em xin chân thành cảm ơn thầy. Kính chúc thầy luôn dồi dào sức khỏe, hạnh phúc và gặt hái được nhiều thành công hơn nữa trong sự nghiệp giảng dạy và nghiên cứu khoa học.")
para("Cần Thơ, ngày 03 tháng 12 năm 2026", italic=True, align=2)
para("Sinh viên thực hiện", bold=True, align=2)
para("Nguyễn Phúc Duy & Trần Minh Khoa", bold=True, align=2)
page_break()

# ================= MỤC LỤC (tĩnh) =================
h1("MỤC LỤC")
for line in [
    "LỜI CAM ĐOAN", "LỜI CẢM ƠN", "MỤC LỤC", "DANH MỤC HÌNH ẢNH", "DANH MỤC BẢNG BIỂU",
    "Chương 1. ĐẶT VẤN ĐỀ", "Chương 2. CƠ SỞ LÝ THUYẾT", "Chương 3. THIẾT KẾ HỆ THỐNG",
    "Chương 4. KẾT QUẢ ĐẠT ĐƯỢC", "Chương 5. KẾT LUẬN VÀ HƯỚNG PHÁT TRIỂN",
    "TÀI LIỆU THAM KHẢO", "PHỤ LỤC",
]:
    bullet(line)
body("(Ghi chú: sau khi dán ảnh Chương 4, sinh viên bấm References → Update Table để MS Word sinh số trang tự động.)")
page_break()

h1("DANH MỤC HÌNH ẢNH")
for f in [
    ("Hình 4.1", "Đăng nhập desktop + remember-me + đăng xuất avatar"),
    ("Hình 4.2", "Check-in xe vãng lai (auto-pick chỗ trống)"),
    ("Hình 4.3", "Check-out, tính phí, hóa đơn K80 và VietQR"),
    ("Hình 4.4", "Quét QR vé lúc check-out (fallback nhập tay)"),
    ("Hình 4.5", "Nhập biển số bằng ANPR (ML Kit on-device)"),
    ("Hình 4.6", "Vé tháng: bán, gia hạn, xác nhận vé pending"),
    ("Hình 4.7", "Đặt chỗ 24/7 qua đêm của khách hàng"),
    ("Hình 4.8", "Chấm công vào/ra ca + bàn giao két (đối soát lệch)"),
    ("Hình 4.9", "Báo cáo doanh thu + chi tiết giao dịch (M1)"),
    ("Hình 4.10", "Cấu hình bãi xe + máy chủ PocketBase (M2)"),
    ("Hình 4.11", "Backup/restore CSDL (M3)"),
    ("Hình 4.12", "Sơ đồ chỗ trống (guest read-only, refresh 30s)"),
    ("Hình 4.13", "Mobile customer: 5 tabs + vé QR của tôi"),
    ("Hình 4.14", "Mobile staff: 4 tabs + quét QR + ANPR"),
    ("Hình 4.15", "Thông báo local 4 sự kiện (E1–E4)"),
]:
    body(f"{f[0]}. {f[1]}")
page_break()

h1("DANH MỤC BẢNG BIỂU")
for t in [
    ("Bảng 2.1", "Công nghệ sử dụng (có thật trong package.json / pubspec.yaml)"),
    ("Bảng 3.1", "Danh sách 30 yêu cầu chức năng (kiểm chứng từ IPC + specs)"),
    ("Bảng 3.2", "Mô tả actor hệ thống"),
    ("Bảng 3.3", "Danh sách use case chính (UC-01 … UC-18)"),
    ("Bảng 3.4", "Mô tả lớp thực thể chính"),
    ("Bảng 3.5", "Danh sách bảng CSDL (tóm tắt — chi tiết xem Phụ lục)"),
    ("Bảng 4.1", "Kết quả kiểm thử tính phí (10 case Vitest fee-calculator)"),
]:
    body(f"{t[0]}. {t[1]}")
page_break()

# ================= CHƯƠNG 1 =================
h1("Chương 1. ĐẶT VẤN ĐỀ")
h2("1.1. Lý do chọn đề tài")
body("Quản lý bãi đỗ xe quy mô vừa và nhỏ hiện nay vẫn phổ biến dùng vé giấy và sổ ghi chép rời rạc. Cách làm này dễ gây ùn tắc giờ cao điểm, thất lạc thông tin phương tiện, sai sót khi tính phí theo giờ/ngày và thiếu dữ liệu thống kê tức thời cho chủ bãi. Khi số lượng xe máy, ô tô tăng nhanh tại khu đô thị, nhu cầu một hệ thống ghi nhận tự động, tính phí minh bạch, tra cứu chỗ trống trực quan và đối soát ca rõ ràng trở nên cấp thiết.")
body("Các giải pháp thương mại sẵn có thường đi kèm phần cứng đắt tiền (barrier, camera LPR cố định, server riêng) và phí thuê bao, không phù hợp bãi nhỏ. Đề tài đề xuất giải pháp thuần phần mềm, chi phí thấp: tận dụng máy tính Windows sẵn có tại quầy (desktop), điện thoại Android của khách và nhân viên (mobile), đồng bộ qua một server PocketBase thuê ngoài giá rẻ. Điểm khác biệt là kiến trúc local-first: mất mạng hệ thống vẫn vận hành tại quầy, có mạng thì đăng nhập online và đối soát tập trung. Vé QR ký HMAC-SHA256 chống làm giả và đọc biển số on-device bằng ML Kit giúp tự động hóa khâu nhập liệu mà không gửi ảnh lên mạng.")
h2("1.2. Mục tiêu đề tài")
bullet("Xây dựng ứng dụng desktop (Windows) cho quầy: check-in/out, tính phí tự động, vé tháng, đặt chỗ, chấm công, báo cáo, backup/restore.")
bullet("Xây dựng ứng dụng mobile (Android) cho khách hàng (xem sơ đồ, đặt chỗ, vé của tôi) và nhân viên hiện trường (quét QR, ANPR, chấm công).")
bullet("Vận hành server PocketBase trung tâm cho đăng nhập online-first và quản trị nhiều bãi.")
bullet("Áp dụng QR ký số HMAC-SHA256, ANPR on-device và thông báo local 4 sự kiện vào nghiệp vụ thật.")
h2("1.3. Phạm vi đề tài")
bullet("Phạm vi nghiệp vụ: một bãi xe (mở rộng nhiều bãi ở tầng server), 4 vai trò admin/staff/customer/guest; thanh toán ghi nhận tại quầy (tiền mặt/chuyển khoản qua VietQR/thẻ/ví), không xử lý trừ tiền online.")
bullet("Phạm vi kỹ thuật: desktop Electron 33 + React 18 + TypeScript + SQLite (better-sqlite3); mobile Flutter (Dart); server PocketBase tại https://mqaue7.bot-keep.xyz; bản 0.4.0, APK ~115 MB.")
bullet("Ngoài phạm vi (dành cho Đồ án 2/P2): đồng bộ dữ liệu hai chiều đầy đủ, FCM remote push, cổng thanh toán trực tuyến, barrier tự động.")
h2("1.4. Bố cục báo cáo")
body("Báo cáo gồm 5 chương: Chương 1 đặt vấn đề; Chương 2 trình bày cơ sở lý thuyết và công nghệ đã dùng; Chương 3 thiết kế hệ thống (yêu cầu, use case, class, CSDL); Chương 4 kết quả đạt được theo từng vai trò kèm khung ảnh minh chứng; Chương 5 kết luận, hạn chế và hướng phát triển; cuối cùng là tài liệu tham khảo và phụ lục chi tiết CSDL.")
page_break()

# ================= CHƯƠNG 2 =================
h1("Chương 2. CƠ SỞ LÝ THUYẾT")
h2("2.1. Kiến trúc tổng thể")
body("Hệ thống theo kiến trúc client–server: hai client (desktop Windows tại quầy và mobile Android hiện trường) kết nối về server PocketBase trung tâm. Mặc định vận hành local-first: desktop đọc/ghi SQLite máy cục bộ (better-sqlite3, WAL), mobile dùng SQLite mirror (sqflite); khi có mạng, đăng nhập đi online-first qua PocketBase (thành công thì mirror về local, rớt mạng tự fallback local). Server hiện quản lý 2 bãi (trong đó bãi chính BX-HCM-01 “Bãi xe Hòa Bình”, lot id 4fxhu2zxfd7k) và 6 tài khoản (admin/mai/hung/an/ha/luan). Toàn bộ giao dịch tiền (check-out) chạy trong 1 transaction: UPDATE session + UPDATE spot + INSERT payment.")
h2("2.2. Công nghệ, thư viện đã sử dụng (có thật trong mã nguồn)")
body("Bảng dưới chỉ liệt kê công nghệ có mặt thật trong package.json (desktop), mobile/pubspec.yaml và mã nguồn — không kể công nghệ chỉ đọc tham khảo.")
add_table(["Nhóm", "Công nghệ / thư viện", "Phiên bản & vai trò"],
[
 ["Desktop", "Electron + better-sqlite3", "Electron 33; DB local-first, IPC qua preload"],
 ["UI desktop", "React + Vite + TypeScript + lucide-react", "React 18.3.1; Vite 5; TS 5.6; icons lucide-react 1.58"],
 ["Logic vé/QR", "node:crypto (HMAC-SHA256) + qrcode", "Ký/verify vé QR; qrcode 1.5.4 render mã"],
 ["Online", "PocketBase JS SDK (pocketbase)", "0.28.2 desktop / 0.25.3 mobile; auth online-first"],
 ["Thông báo desktop", "Electron Notification + scheduler main-process", "Toast Windows; scheduler E1–E4, quiet-hours 22:00–06:00"],
 ["Remember-me", "Token CSPRNG 32 byte + SHA-256 (sessions.json)", "Hạn 30 ngày, single-use xoay vòng; sai 5 lần khóa 60s"],
 ["Mobile", "Flutter + Dart (Riverpod, GoRouter)", "SDK Dart ≥3.4; applicationId vn.baixe.parkingmobile"],
 ["Mobile QR", "qr_flutter + mobile_scanner", "qr_flutter 4.1.0 render; mobile_scanner 7.5.0 quét"],
 ["Mobile ANPR", "camera + google_mlkit_text_recognition", "Đọc biển số on-device, không gửi ảnh lên mạng"],
 ["Mobile local", "sqflite + flutter_secure_storage + shared_preferences", "Mirror local; lưu khóa QR trong Keystore"],
 ["Mobile notify", "flutter_local_notifications + workmanager", "Thông báo local 4 sự kiện, chưa dùng FCM"],
 ["Kiểm thử", "Vitest + tsc --noEmit", "fee-calculator 10 case; typecheck toàn dự án"],
 ["Đóng gói", "electron-builder (NSIS) / Gradle", "Installer per-user chưa ký; APK release ~115 MB (tắt R8 do JDK 25)"],
])
body("Bảng 2.1. Công nghệ sử dụng — đối chiếu package.json v0.4.0 và mobile/pubspec.yaml.")
h2("2.3. Thuật toán và mô hình nghiệp vụ")
h3("2.3.1. Tính phí gửi xe")
body("Công thức chốt ở backend (fee-calculator.ts, khớp api-contract §8): số phút = out − in; nếu ≤ grace (mặc định 30 phút, cấu hình fee_grace_minutes) thì miễn phí 0đ; ngược lại giờ = ceil(phút/60); nếu qua đêm hoặc giờ ≥ ngưỡng ngày (mặc định 12h, fee_day_threshold_hours) thì áp giá ngày, ngược lại giờ × giá giờ; tổng = max(0, phí − giảm giá). Xe gắn vé tháng còn hiệu lực tại lúc vào được miễn cả lượt (total = 0), kể cả vé hết hạn giữa chừng lúc ra; vé đã hủy/khóa thì mất ưu đãi. Gói vé tháng 1/3/6/12 tháng, gói 12 tháng giảm 10%.")
h3("2.3.2. Vé QR ký HMAC-SHA256")
body("Payload: P1.<ticket_code>.<PLATE_NORM>.<IN_TS>.<SIG>, trong đó SIG = base64url(HMAC-SHA256(key, “P1.<ticket>.<plate>.<ts>”)). Khóa 256-bit sinh một lần bằng crypto.randomBytes(32), lưu trong app-config.json cạnh DB (khóa qr_hmac_key_b64), không hardcode, không log. Thiết bị nhân viên lấy khóa một lần sau đăng nhập (IPC auth:qr-key) và cất trong Android Keystore. Chống dùng lại dựa vào trạng thái vé trong DB (status = 'parked'), không dựa vào QR.")
h3("2.3.3. ANPR đọc biển số on-device")
body("Mobile dùng Google ML Kit Text Recognition ngay trên máy: chụp thủ công → màn xác nhận/sửa → ghép biển 2 dòng → submit. Phân loại lỗi rõ: model chưa tải / không thấy chữ / thấy chữ nhưng không khớp biển (hiện text đọc được để dùng hoặc sửa); có đèn flash hỗ trợ ban đêm. Không có ảnh biển số nào rời khỏi thiết bị.")
h3("2.3.4. Thông báo local 4 sự kiện (V1, chưa cần Firebase)")
body("E1 vé tháng sắp hết hạn (D-3/D-0, tối đa 2 push/vé); E2 giữ chỗ trước 20 phút; E3 bãi đầy (banner in-app + toast nhân viên, cooldown 15 phút/khu); E4 ca chưa chốt khi hết ca 30 phút. Quiet-hours 22:00–06:00: E1 hoãn tới 06:05, E2 phát silent. Bấm thông báo nhảy đúng tab kèm highlight dòng liên quan (deep-link notify:deep-link). FCM remote push là P2.")
page_break()

# ================= CHƯƠNG 3 =================
h1("Chương 3. THIẾT KẾ HỆ THỐNG")
h2("3.1. Mô tả hệ thống")
body("Hệ thống phục vụ một bãi xe có quầy thu ngân (desktop), khách gửi xe (mobile/guest) và chủ bãi (admin). Luồng cốt lõi: xe vào → check-in (chọn khu, auto-pick chỗ trống, in vé QR) → xe ra → check-out (quét QR hoặc nhập tay, ANPR hỗ trợ nhập biển, tính phí, in hóa đơn khổ K80, thu tiền mặt/VietQR) → chốt ca, đối soát két, xem báo cáo. Vé tháng phục vụ khách quen; đặt chỗ 24/7 (kể cả qua đêm) phục vụ khách đặt trước; chấm công và bàn giao két kiểm soát nội bộ.")
h2("3.2. Yêu cầu chức năng (đã kiểm chứng)")
body("Báo cáo cũ ghi “26 yêu cầu chức năng”. Nhóm đã kiểm chứng lại toàn bộ IPC trong src/shared/types.ts, api-contract.md và các spec (parking-app, customer-area, staff-area, management-area, mobile-app, notifications, qr-anpr, payment-upgrade): con số đúng ở bản 0.4.0 là 30 yêu cầu chức năng, chênh lệch do bản cũ chưa tách các tính năng mới (vé QR, ANPR, thông báo E1–E4, remember-me, VietQR, đối soát két). Bảng 3.1 liệt kê đầy đủ.")
add_table(["Mã", "Yêu cầu chức năng", "Vai trò"],
[
 ["FR-01", "Đăng nhập (local + online-first PocketBase, fallback offline)", "All (login)"],
 ["FR-02", "Ghi nhớ đăng nhập + đăng xuất (token 30 ngày, xoay vòng)", "All"],
 ["FR-03", "Xem sơ đồ chỗ trống read-only, tự refresh 30s", "Guest/Customer"],
 ["FR-04", "Tự đăng ký khách hàng bằng SĐT VN 10 số", "Customer"],
 ["FR-05", "Check-in xe (auto-pick chỗ trống, dùng mã giữ chỗ)", "Staff/Admin"],
 ["FR-06", "Check-out + tính phí tự động (grace 30p, ngưỡng ngày 12h)", "Staff/Admin"],
 ["FR-07", "Giảm giá khi check-out kèm lý do bắt buộc", "Staff/Admin"],
 ["FR-08", "Thu tiền đa phương thức + tiền khách đưa/tiền thối (cash)", "Staff/Admin"],
 ["FR-09", "Hóa đơn khổ K80 + mã VietQR (EMVCo build sẵn từ backend)", "Staff/Admin"],
 ["FR-10", "Vé QR ký HMAC-SHA256 (ký/verify, chống dùng lại bằng DB)", "Staff/Customer"],
 ["FR-11", "Nhập biển số bằng ANPR on-device (ML Kit + màn xác nhận)", "Staff"],
 ["FR-12", "Bán vé tháng (gói 1/3/6/12, gói 12 giảm 10%)", "Staff/Admin"],
 ["FR-13", "Gia hạn vé tháng (nối tiếp từ ngày hết hạn)", "Staff/Admin"],
 ["FR-14", "Xác nhận/từ chối vé pending + hủy vé kèm lý do & hoàn tiền", "Staff/Admin"],
 ["FR-15", "Khách xem vé tháng của mình + đăng ký vé pending", "Customer"],
 ["FR-16", "Đặt chỗ 24/7 qua đêm (giữ ~20p, quota 2 chỗ pending)", "Customer"],
 ["FR-17", "Xác nhận/hủy đặt chỗ tại quầy (tra mã R-…)", "Staff/Admin"],
 ["FR-18", "Quản lý khu vực/chỗ đỗ/giá (CRUD, bật-tắt khu)", "Admin"],
 ["FR-19", "Quản lý users + phân quyền 5 flags/staff", "Admin"],
 ["FR-20", "Chấm công vào/ra ca + ca đêm qua ngày", "Staff/Admin"],
 ["FR-21", "Bàn giao két + đối soát lệch (variance_note bắt buộc khi lệch)", "Staff/Admin"],
 ["FR-22", "Báo cáo doanh thu + chi tiết giao dịch M1", "Admin (+ca mình)"],
 ["FR-23", "Cấu hình bãi xe + máy chủ PocketBase M2", "Admin"],
 ["FR-24", "Backup/restore CSDL M3 (auto 03:00 giữ 7 bản)", "Admin"],
 ["FR-25", "Thông báo local E1 vé sắp hết hạn", "Customer/Staff"],
 ["FR-26", "Thông báo local E2 giữ chỗ + E3 bãi đầy + E4 ca chưa chốt", "Customer/Staff"],
 ["FR-27", "Đổi mật khẩu mặc định bắt buộc + tự sửa hồ sơ", "All"],
 ["FR-28", "Mobile customer 5 tabs (Sơ đồ/Đặt chỗ/Vé/Thông báo/Tôi)", "Customer"],
 ["FR-29", "Mobile staff 4 tabs + khóa QR trong Keystore", "Staff"],
 ["FR-30", "Nhật ký hoạt động + hiệu suất nhân viên", "Admin"],
])
body("Bảng 3.1. Danh sách 30 yêu cầu chức năng bản 0.4.0.")
h2("3.3. Sơ đồ use case")
body("Actor hệ thống gồm 4 vai trò (Bảng 3.2). Sơ đồ UML tổng quát và chi tiết được vẽ bằng Draw.io từ bảng đặc tả dưới đây (file ảnh do sinh viên xuất từ Draw.io và dán vào phụ lục — không bịa ảnh UML trong báo cáo).")
add_table(["Actor", "Mô tả"], [
 ["Admin", "Chủ bãi / quản lý: toàn quyền cấu hình, users, báo cáo, backup."],
 ["Nhân viên (Staff)", "Thu ngân/quầy: check-in/out, vé tháng, đặt chỗ, chấm công."],
 ["Khách hàng (Customer)", "Có tài khoản SĐT: đặt chỗ, xem vé của mình, nhận E1/E2."],
 ["Khách vãng lai (Guest)", "Không đăng nhập: chỉ xem sơ đồ chỗ trống read-only."],
])
body("Bảng 3.2. Actor hệ thống.")
add_table(["Mã", "Use case", "Actor", "Mô tả ngắn"], [
 ["UC-01", "Đăng nhập/đăng xuất + remember-me", "All", "Online-first, fallback local; token 30 ngày."],
 ["UC-02", "Xem sơ đồ chỗ trống", "All", "Grid theo khu, refresh 30s; guest ẩn biển số."],
 ["UC-03", "Check-in xe", "Staff", "Auto-pick chỗ; dùng mã R-…; upsert xe."],
 ["UC-04", "Check-out + thu phí", "Staff", "Preview phí, giảm giá có lý do, đa phương thức."],
 ["UC-05", "Quét vé QR lúc check-out", "Staff", "Verify HMAC offline; fallback nhập tay."],
 ["UC-06", "Nhập biển bằng ANPR", "Staff", "ML Kit on-device + màn xác nhận."],
 ["UC-07", "Bán/gia hạn vé tháng", "Staff", "Gói 1–12 tháng; chống vé chồng."],
 ["UC-08", "Duyệt vé pending / hủy vé", "Staff", "Thu tiền + hoàn tiền có lý do."],
 ["UC-09", "Đăng ký + đặt chỗ 24/7", "Customer", "Quota 2 pending; giữ ~20p; qua đêm."],
 ["UC-10", "Xem vé QR của tôi", "Customer", "QR vé đang đỗ; vé cũ chỉ còn text."],
 ["UC-11", "Chấm công vào/ra ca", "Staff", "Ca sáng/chiều/đêm; chốt bù badge."],
 ["UC-12", "Bàn giao két, đối soát", "Staff", "Lệch két bắt buộc giải trình ≥10 ký tự."],
 ["UC-13", "Báo cáo doanh thu M1", "Admin", "Theo ngày/khu/loại vé; xuất Excel/PDF."],
 ["UC-14", "Cấu hình bãi + server M2", "Admin", "Giá, grace, ngưỡng ngày, VietQR, pb_url."],
 ["UC-15", "Backup/restore M3", "Admin", "Chặn khi còn xe đỗ; auto 03:00 giữ 7 bản."],
 ["UC-16", "Quản lý users + phân quyền", "Admin", "5 flags/staff; must-change-password."],
 ["UC-17", "Nhận thông báo E1–E4", "Staff/Customer", "Local push + deep-link đúng tab."],
 ["UC-18", "Quản lý khóa QR thiết bị", "Staff", "Lấy khóa sau login, lưu Keystore."],
])
body("Bảng 3.3. Use case chính (rút gọn từ 30 FR). Sơ đồ UML vẽ bằng Draw.io theo bảng này, dán ảnh vào đây:")
fig("3.1", "Sơ đồ use case tổng quát")
h2("3.4. Sơ đồ lớp (class)")
body("Các lớp thực thể chính ánh xạ trực tiếp bảng CSDL (Bảng 3.4). Sơ đồ UML lớp vẽ bằng Draw.io theo bảng mô tả dưới, quan hệ: User 1—N Session/Payment; Vehicle 1—N Session/Pass; Zone 1—N Spot/Session; Reservation N—1 User/Zone/Spot; Attendance N—1 User/Shift.")
add_table(["Lớp", "Thuộc tính chính", "Quan hệ"], [
 ["User", "username, password_hash, role_id, permissions(5 flags)", "N—1 Role; 1—N Session/Payment/Attendance"],
 ["Vehicle", "license_plate (UNIQUE), vehicle_type, owner_*", "1—N Session/Pass"],
 ["ParkingSession", "ticket_code, check_in/out_at, total_fee, discount_*", "N—1 Vehicle/Zone/Spot/Pass"],
 ["MonthlyPass", "pass_code, start/end_date, price, status, cancel_reason", "N—1 Vehicle/Zone"],
 ["Reservation", "code, date/start/end_time, status, expires_at", "N—1 User/Vehicle/Zone/Spot"],
 ["ParkingZone / Spot", "code, capacity, giá giờ/ngày; spot_number, status", "Zone 1—N Spot"],
 ["Shift / Attendance", "code/start/end; work_date, opening/closing_cash", "Shift 1—N Attendance"],
 ["Payment / PassRefund", "amount, method, tendered/change; refund reason", "N—1 Session/Pass/User"],
])
body("Bảng 3.4. Lớp thực thể chính. Sơ đồ UML lớp vẽ bằng Draw.io theo bảng này.")
h2("3.5. Thiết kế cơ sở dữ liệu")
body("CSDL SQLite gồm 10 bảng + 4 view (Bảng 3.5). Lược đồ Diagram xuất từ DB Browser for SQLite và dán ảnh vào đây (sinh viên tự xuất, không bịa). Chi tiết từng cột xem Phụ lục.")
add_table(["Bảng / View", "Mục đích"], [
 ["roles / users", "4 vai trò + tài khoản (bcrypt, permissions 5 flags)"],
 ["parking_zones / parking_spots", "Khu vực + ô đỗ vật lý (status)"],
 ["vehicles", "Xe định danh bằng biển số"],
 ["parking_sessions", "Lượt gửi + snapshot giá + giảm giá có lý do"],
 ["monthly_passes / pass_refunds", "Vé tháng + bút toán hoàn/hủy"],
 ["reservations", "Giữ chỗ 24/7 qua đêm + sweep hết hạn"],
 ["shifts / attendance", "Ca + chấm công + bàn giao két"],
 ["payments (append-only)", "Giao dịch thu (không UPDATE/DELETE)"],
 ["views: v_zone_availability, v_revenue_daily, v_sessions_daily, v_spot_map", "Sơ đồ trống, doanh thu, lượt xe, bản đồ ô"],
])
body("Bảng 3.5. Danh sách bảng CSDL (tóm tắt).")
fig("3.2", "Lược đồ Diagram CSDL (xuất từ DB Browser, dán ảnh vào đây)")
page_break()

# ================= CHƯƠNG 4 =================
h1("Chương 4. KẾT QUẢ ĐẠT ĐƯỢC")
body("Chương này trình bày kết quả theo từng vai trò. Mỗi mục gồm: các bước thực hiện → khung ảnh minh chứng (sinh viên tự chụp màn hình thật và dán vào) → 2–3 câu phân tích dưới ảnh. Toàn bộ ảnh trong chương là placeholder có đánh số cố định từ Hình 4.1 đến Hình 4.15.")
h2("4.1. Vai trò Admin")
h3("4.1.1. Đăng nhập, đổi mật khẩu mặc định, phân quyền")
body("Bước: mở app → nhập admin/Admin@123 → hệ thống bắt đổi mật khẩu mặc định (must_change_password) → Users → gán 5 flags cho từng staff → staff bị thu quyền nhận lỗi FORBIDDEN rõ ràng.")
fig("4.1", "Đăng nhập desktop, remember-me, nút đăng xuất ở avatar")
body("Phân tích: luồng bắt đổi mật khẩu mặc định chặn tài khoản demo bị lợi dụng; phân quyền 5 flags cho phép khóa từng chức năng (checkin, pass_sale, report_self, profile_self, reservation) mà không cần tạo role mới.")
h3("4.1.2. Báo cáo doanh thu + chi tiết giao dịch (M1)")
body("Bước: Báo cáo → chọn khoảng ngày/khu/loại vé → xem KPI tổng, bảng theo ngày, xuất Excel/PDF; tab chi tiết tra ticket/pass/biển số (LIKE đã escape ký tự đặc biệt).")
fig("4.9", "Báo cáo doanh thu và chi tiết giao dịch")
body("Phân tích: aggregate dùng lại 2 view v_revenue_daily và v_sessions_daily nên số liệu bảng và biểu đồ luôn khớp; tìm kiếm escape %, _, \\ nên không bị trả cả bảng khi gõ ký tự đặc biệt.")
h3("4.1.3. Cấu hình bãi xe + máy chủ (M2)")
body("Bước: Quản lý → Cấu hình → sửa tên/logo/giá/grace 30p/ngưỡng 12h/VietQR (BIN + STK + chủ TK) → nhập pb_url, bấm Kiểm tra (hiện độ trễ), Lưu; badge Online/Local hiển thị trạng thái.")
fig("4.10", "Cấu hình bãi xe và máy chủ PocketBase")
body("Phân tích: mọi ngưỡng tính phí đọc từ config này nên đổi giá không cần sửa code; bật VietQR bị chặn khi thiếu BIN/STK/chủ TK, tránh quầy hiện mã QR nhận tiền sai.")
h3("4.1.4. Backup/restore CSDL (M3)")
body("Bước: backup:now → checkpoint WAL + copy file (ghi last_backup_at); auto-job 03:00 giữ 7 bản parking-YYYYMMDD-HHmm.db; restore validate header + integrity_check + chặn khi còn xe đỗ (HAS_PARKED_VEHICLES).")
fig("4.11", "Backup và restore CSDL")
body("Phân tích: chặn restore khi còn xe parked tránh mất vé đang đỗ; auto-backup pre-restore bảo đảm luôn có đường lui trước khi chép đè.")
h2("4.2. Vai trò Nhân viên (quầy)")
h3("4.2.1. Check-in xe vãng lai")
body("Bước: Check-in → nhập biển số (gõ tay hoặc ANPR) → chọn khu còn chỗ → để trống ô để auto-pick → In vé QR. Check-in bằng mã R-… yêu cầu SĐT chủ xe khớp snapshot lúc đặt.")
fig("4.2", "Check-in xe vãng lai, auto-pick chỗ trống")
body("Phân tích: auto-pick giảm thao tác quầy giờ cao điểm; sinh mã COUNT-trong-transaction + retry 5 lần chống trùng mã khi 2 quầy bấm cùng lúc.")
h3("4.2.2. Check-out, tính phí, hóa đơn K80, VietQR")
body("Bước: Check-out → nhập mã vé (hoặc quét QR) → xem preview phí → nhập giảm giá (bắt buộc lý do) → thu tiền (cash nhập tiền khách đưa, hiện tiền thối; chuyển khoản hiện VietQR) → in hóa đơn K80. Gọi lại 2 lần cùng mã không thu 2 lần (idempotent, trả receipt cũ + ALREADY_CHECKED_OUT).")
fig("4.3", "Check-out, tính phí, hóa đơn K80 và VietQR")
body("Phân tích: phí do backend chốt theo grace 30p/ngưỡng 12h nên quầy không tự tính sai; tiền thối chỉ áp dụng cash, các phương thức khác ép NULL để đối soát sạch.")
fig("4.4", "Quét QR vé lúc check-out")
body("Phân tích: verify chữ ký HMAC offline tại quầy nên mất mạng vẫn xác thực được; QR sai/giả/hết hiệu lực báo lỗi tại chỗ kèm fallback nhập tay.")
fig("4.5", "Nhập biển số bằng ANPR on-device")
body("Phân tích: ML Kit chạy on-device nên ảnh biển số không rời khỏi máy; luôn có màn xác nhận/sửa trước submit nên lỗi nhận dạng không lọt vào DB.")
h3("4.2.3. Vé tháng và đặt chỗ tại quầy")
body("Bước: Vé tháng → bán (chọn gói, gói 12 tháng −10%) / gia hạn nối tiếp / xác nhận vé pending khi thu tiền / hủy kèm lý do (+ hoàn tiền qua bảng pass_refunds). Đặt chỗ → tab reservations:today tra mã R-… → xác nhận (consume khi check-in) / hủy bất kỳ mã nào.")
fig("4.6", "Bán, gia hạn và xác nhận vé tháng")
body("Phân tích: chặn vé chồng cả active lẫn pending cùng xe + scope khu nên không bán trùng; hủy vé active đã thu bắt buộc lý do + phương thức/số tiền hoàn, giữ payments append-only.")
fig("4.7", "Xác nhận đặt chỗ tại quầy")
body("Phân tích: đặt chỗ 24/7 qua đêm (migration 008 nới CHECK) khớp nhu cầu giữ xe đêm; sweep hết hạn (expires = giờ kết thúc + 20p) tự trả ô về available.")
h3("4.2.4. Chấm công và bàn giao két")
body("Bước: Chấm công → Vào ca (opening_cash, prefill từ closing ca trước) → Ra ca (closing_cash bắt buộc; lệch két bắt buộc variance_note ≥10 ký tự) → xem doanh thu ca theo 4 phương thức. Ca đêm 22:00–06:00 tính work_date = ngày bắt đầu.")
fig("4.8", "Chấm công và bàn giao két")
body("Phân tích: chốt ca khóa cứng (gọi lại trả ALREADY_CLOSED, không mở lại cho staff) nên két không bị sửa sau đối soát; doanh thu ca tính theo kỳ thực tế [check_in, chốt] nên chốt bù vẫn đủ số.")
h2("4.3. Vai trò Khách hàng và Khách vãng lai")
body("Bước (guest): mở app không đăng nhập → xem sơ đồ chỗ trống read-only, tự refresh 30s (ẩn biển số khi chưa login). Bước (customer): đăng ký SĐT VN 10 số → đăng nhập → đặt chỗ 24/7 (tối đa 2 pending) → xem vé/QR của tôi → nhận E1/E2.")
fig("4.12", "Sơ đồ chỗ trống guest")
body("Phân tích: guest thấy trạng thái ô mà không thấy biển số xe người khác, cân bằng tiện ích và riêng tư; poll 30s kèm crossfade nhẹ nên không chớp màn hình kiosk.")
fig("4.13", "Mobile customer 5 tabs và vé QR của tôi")
body("Phân tích: QR vé của khách ký y hệt vé quầy (mine-only qua owner_phone) nên quét tại quầy vẫn xác thực được; vé đã check-out chỉ còn text, tránh quét nhầm vé cũ.")
h2("4.4. Mobile nhân viên hiện trường")
body("Bước: đăng nhập staff01 → 4 tabs → quét QR vé bằng camera → ANPR biển số → chấm công → màn Khóa QR (lấy khóa HMAC vào Keystore). Admin bị chặn trên mobile (dùng desktop).")
fig("4.14", "Mobile staff: quét QR, ANPR, chấm công")
body("Phân tích: khóa QR nằm trong Keystore nên mất máy không lộ khóa ký; staff hiện trường xử lý được vé mà không cần về quầy.")
h2("4.5. Thông báo 4 sự kiện")
body("Bước: Quản lý → An toàn → bấm Gửi thử từng sự kiện E1–E4 → kiểm tra toast/banner + bấm thông báo nhảy đúng tab (deep-link).")
fig("4.15", "Thông báo local E1–E4 và deep-link")
body("Phân tích: chống spam theo từng sự kiện (E1 tối đa 2/vé, E3 cooldown 15p/khu) nên người dùng không bị nhồi thông báo; quiet-hours bảo vệ giấc ngủ ca đêm.")
h2("4.6. Kết quả kiểm thử")
body("Bảng 4.1 tóm tắt 10 case kiểm thử tự động của fee-calculator (vitest) — chạy bằng npm run verify:fee. Toàn dự án typecheck sạch (tsc --noEmit).")
add_table(["Case", "Kịch bản", "Kết quả mong đợi"], [
 ["1–2", "≤30 phút (grace) / đúng 30 phút", "Miễn phí 0đ"],
 ["3", "31 phút", "Làm tròn 1 giờ"],
 ["4", "Qua đêm", "Áp giá ngày"],
 ["5", "≥12 giờ", "Áp giá ngày"],
 ["6", "Vé tháng còn hạn lúc vào", "Miễn cả lượt (0đ)"],
 ["7", "Vé hủy/khóa giữa chừng", "Mất ưu đãi, thu thường"],
 ["8", "Giảm giá > tổng phí", "Tổng = 0 (max)"],
 ["9–10", "Check-out trùng 2 lần / tiền thiếu", "Idempotent + lỗi rõ"],
])
body("Bảng 4.1. Kiểm thử tính phí (10 case).")
page_break()

# ================= CHƯƠNG 5 =================
h1("Chương 5. KẾT LUẬN VÀ HƯỚNG PHÁT TRIỂN")
h2("5.1. Kết luận")
body("Đề tài đã hoàn thành mục tiêu: hệ thống quản lý đỗ xe client–server vận hành thật ở bản 0.4.0 — desktop Electron local-first tại quầy, mobile Flutter cho khách/nhân viên, server PocketBase trung tâm (2 bãi, 6 user). Toàn bộ 30 yêu cầu chức năng (FR-01…FR-30) đã triển khai: check-in/out + tính phí (miễn phí ≤30p, ngưỡng ngày 12h) + VietQR + hóa đơn K80 + chốt ca đối soát; vé tháng pending/duyệt; đặt chỗ 24/7 qua đêm; chấm công + bàn giao két; báo cáo; backup/restore; vé QR HMAC-SHA256; ANPR ML Kit on-device; thông báo local 4 sự kiện; remember-me; 4 vai trò phân quyền.")
h2("5.2. Hạn chế (ghi trung thực)")
bullet("Đồng bộ dữ liệu hai chiều mới ở P2: hiện server mới nối ở tầng đăng nhập (online-first + mirror), giá/cấu hình bãi vẫn lấy từ local.")
bullet("Thông báo remote qua FCM là P2: hiện tại chỉ có thông báo local (V1), máy khác nhau chưa đẩy qua mạng.")
bullet("users.createRule đang public trên server demo, mật khẩu demo yếu và installer chưa ký số (SmartScreen báo Unknown publisher) — phải khắc phục trước khi vận hành thật.")
bullet("APK release ~115 MB do tắt R8/minify (lỗi R8 trên JDK 25); mới chỉ bật desugaring — cần nâng JDK và bật lại R8 để giảm dung lượng.")
h2("5.3. Hướng phát triển (Đồ án 2)")
bullet("P2 đồng bộ 2 chiều: hàng đợi offline + xung đột last-write-wins có kiểm soát; đối soát đa quầy thời gian thực.")
bullet("FCM remote push thay scheduler local; ký số installer (code signing) + siết createRule + chính sách mật khẩu mạnh.")
bullet("Bật lại R8/shrinkResources sau khi nâng JDK; tách flavor bãi xe; thêm cổng thanh toán trực tuyến và barrier tự động.")
page_break()

h1("TÀI LIỆU THAM KHẢO")
body("TÀI LIỆU TIẾNG VIỆT")
bullet("Giáo trình Công nghệ phần mềm — phân tích thiết kế hướng use case, mô hình ERD.")
bullet("Tài liệu PocketBase (bản dịch/vietnamese blog) — collections, auth rules, realtime.")
body("TÀI LIỆU TIẾNG ANH")
bullet("Electron Docs v33 — Main/Renderer, IPC, Notification. https://www.electronjs.org/docs")
bullet("React 18 Docs — Components, Hooks. https://react.dev")
bullet("PocketBase Docs — Auth, Collections API, JS SDK v0.28. https://pocketbase.io/docs")
bullet("Google ML Kit — Text Recognition v2 (on-device). https://developers.google.com/ml-kit/vision/text-recognition")
bullet("Flutter Docs — Riverpod, GoRouter, sqflite, flutter_local_notifications. https://docs.flutter.dev")
bullet("HMAC-SHA256 (RFC 2104) / VietQR–EMVCo QR specification (NAPAS).")
page_break()

h1("PHỤ LỤC: CHI TIẾT CSDL (specs/schema.sql + migrations 002–014)")
body("Bảng chi tiết cột chính từng bảng (dồn từ Chương 3 theo yêu cầu). Nguồn: specs/schema.sql và migrations 002–014; views truy vấn trực tiếp như bảng.")
add_table(["Bảng", "Cột chính (kiểu — ghi chú)"], [
 ["roles", "id, name (admin/staff/guest/customer), description"],
 ["users", "username UNIQUE, password_hash (bcrypt), full_name, phone UNIQUE NULL, address/start_date/notes (v005), permissions JSON 5 flags (v007), role_id FK, is_active, must_change_password (v010)"],
 ["parking_zones", "code UNIQUE, name, vehicle_type_allowed, capacity, price_per_hour/day, is_active"],
 ["parking_spots", "zone_id FK CASCADE, spot_number (UNIQUE theo zone), status"],
 ["vehicles", "license_plate UNIQUE (UPPERCASE), vehicle_type, owner_name/phone"],
 ["monthly_passes", "pass_code UNIQUE, vehicle_id FK, zone_id NULL, customer_*, start/end_date, price, status (+pending v003), cancel_reason (v011)"],
 ["pass_refunds", "monthly_pass_id FK, amount, payment_method, reason (v011)"],
 ["parking_sessions", "ticket_code UNIQUE, vehicle/spot/zone/pass FK, check_in/out_at, snapshot giá, total_fee, discount_amount + discount_reason (v009)"],
 ["payments", "session_id/pass_id (≥1 NOT NULL), amount, method, paid_at, received_by, note, tendered/change_amount (v014, cash only)"],
 ["reservations", "code UNIQUE, user_id/vehicle/zone/spot FK, license_plate, customer_phone, date/start/end_time (24/7 qua đêm v008), status, expires_at"],
 ["shifts", "code UNIQUE (MORNING/AFTERNOON/NIGHT), name, start/end_time"],
 ["attendance", "user/shift FK, work_date (ngày bắt đầu ca), check_in/out_at, opening/closing_cash, handover_note, variance_note ≥10 ký tự khi lệch (v014), status"],
 ["views", "v_zone_availability, v_revenue_daily, v_sessions_daily, v_spot_map (+ẩn biển số với guest)"],
])
body("Server PocketBase: 2 bãi (BX-HCM-01 Bãi xe Hòa Bình lot 4fxhu2zxfd7k + 1 bãi phụ), 6 user (admin/mai/hung/an/ha/luan); collection attendance có field username; monthly_passes.status thêm pending. Sync nghiệp vụ 2 chiều là P2.")

# ---- verify ----
paras = len(doc.paragraphs)
tables = len(doc.tables)
doc.save(TARGET)
print("SAVED OK")
print(f"PARAS: {paras} TABLES: {tables}")

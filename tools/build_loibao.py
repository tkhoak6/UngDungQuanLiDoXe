# -*- coding: utf-8 -*-
"""Tao file Word: Loi bao cao bao ve Do an 1 (kich ban noi + demo + Q&A)."""
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

OUT = (r"C:\Users\Tran Minh Luan\Downloads"
       r"\Loi-bao-cao-bao-ve-Do-an-1.docx")
d = Document()
st = d.styles["Normal"]
st.font.name = "Times New Roman"
st.font.size = Pt(13)

def title(t):
    p = d.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(t); r.bold = True; r.font.size = Pt(16)

def h1(t):
    p = d.add_heading(t, level=1)
    for r in p.runs: r.font.size = Pt(14)

def h2(t):
    p = d.add_heading(t, level=2)
    for r in p.runs: r.font.size = Pt(13)

def para(t, bold=False, italic=False):
    p = d.add_paragraph()
    r = p.add_run(t); r.bold = bold; r.italic = italic
    return p

def bullets(items):
    for it in items:
        d.add_paragraph(it, style="List Bullet")

def note(t):
    p = d.add_paragraph(); r = p.add_run(t); r.italic = True
    r.font.color.rgb = RGBColor(0x66, 0x66, 0x66)

title("LỜI BÁO CÁO BẢO VỆ ĐỒ ÁN 1")
p = d.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("Đề tài: Xây dựng ứng dụng quản lý đỗ xe — Nhóm: Nguyễn Phúc Duy & Trần Minh Khoa")
r.font.size = Pt(13)
note("Thời lượng gợi ý: 7–10 phút thuyết trình + 5 phút demo + trả lời phản biện. In 1 bản mang theo hôm bảo vệ.")

h1("1. Mở đầu (khoảng 1 phút — đọc chậm, nhìn hội đồng)")
para("“Kính thưa thầy cô và các bạn. Em là Nguyễn Phúc Duy / Trần Minh Khoa, nhóm thực hiện đồ án 1 với đề tài "
     "‘Xây dựng ứng dụng quản lý đỗ xe’. Đề tài xuất phát từ thực tế: nhiều bãi xe quy mô vừa và nhỏ vẫn quản lý "
     "bằng vé giấy và sổ ghi chép — dễ ùn tắc giờ cao điểm, thất lạc thông tin, tính phí sai và không có số liệu "
     "thống kê. Nhóm em xây dựng một hệ thống gồm app desktop cho quầy thu ngân, app mobile cho khách và nhân viên "
     "hiện trường, cùng một máy chủ trung tâm. Sau đây em xin trình bày mục tiêu, cách hệ thống chạy, và demo trực tiếp.”")

h1("2. Mục tiêu và phạm vi (khoảng 1 phút)")
bullets([
    "Mục tiêu: thay vé giấy bằng vé điện tử có mã QR ký số; tự động tính phí theo giờ/ngày; cho khách đặt chỗ trước qua điện thoại; quản lý vé tháng, ca trực và doanh thu trên một màn hình.",
    "Phạm vi đã làm: 30 yêu cầu chức năng trên 2 nền tảng (desktop Windows + mobile Android), máy chủ PocketBase trung tâm, chạy được offline (mất mạng vẫn thu phí bình thường).",
    "Ngoài phạm vi (nói thật ngay từ đầu): đồng bộ dữ liệu 2 chiều hoàn chỉnh và thông báo đẩy qua Firebase là hướng phát triển (chương 5 báo cáo).",
])

h1("3. Kịch bản demo trực tiếp (khoảng 5 phút — làm đúng thứ tự này)")
h2("3.1. Khách vãng lai — xem sơ đồ chỗ trống (30 giây)")
bullets([
    "Mở app, không đăng nhập, bấm ‘Vào xem chỗ trống (Khách)’.",
    "Chỉ ra: sơ đồ theo khu A/B/C còn bao nhiêu chỗ, biển số xe đang đỗ được ẩn với khách ẩn danh, đồng hồ chạy live, dữ liệu tự làm mới 30 giây.",
])
h2("3.2. Nhân viên — check-in và thu phí (2 phút)")
bullets([
    "Đăng nhập staff01. Vào Check-in, nhập biển số xe test (ví dụ 51F-12345), hệ thống tự chọn chỗ trống.",
    "Bấm Thu phí: chỉ ra phí tự tính (miễn phí nếu gửi dưới 30 phút), chọn thanh toán Chuyển khoản → bấm ‘Hiện QR thu tiền’ cho khách quét VietQR đúng số tiền.",
    "Giảm giá 1 trường hợp để cho thấy ô lý do bắt buộc + in hóa đơn khổ K80.",
])
h2("3.3. Khách hàng — đặt chỗ và vé QR (1,5 phút)")
bullets([
    "Đăng nhập tài khoản khách 0912345678. Vào Đặt chỗ: chọn khu, biển số (nút quét ANPR nếu muốn khoe), giữ chỗ 2 giờ.",
    "Mở tab Vé tháng → bấm ‘Hiện QR vé’ của 1 vé: giải thích payload ký HMAC-SHA256, quầy quét là xác thực offline được, không cần mạng.",
])
h2("3.4. Chủ bãi (admin) — báo cáo và sao lưu (1 phút)")
bullets([
    "Mở Dashboard: tổng chỗ trống, xe đang đỗ, doanh thu hôm nay (số liệu thật từ CSDL, không bịa).",
    "Mở Báo cáo nâng cao: lọc theo phương thức, xuất Excel; mở An toàn: bấm ‘Sao lưu ngay’.",
])
note("Nếu mạng hội trường yếu: nhấn mạnh app chạy offline hoàn toàn ở quầy — rút dây mạng demo vẫn thu phí được (đây là điểm mạnh nhất của đồ án).")

h1("4. Kiến trúc và công nghệ (khoảng 1 phút — chỉ nêu tên, không đọc slide)")
bullets([
    "Kiến trúc client–server, local-first: desktop Electron + React + SQLite; mobile Flutter; máy chủ PocketBase.",
    "Điểm kỹ thuật đáng nói: QR ký HMAC-SHA256 xác thực offline; ANPR đọc biển số ngay trên máy bằng ML Kit, không gửi ảnh đi đâu; thông báo local 4 sự kiện (vé sắp hết, giữ chỗ, bãi đầy, ca chưa chốt); mật khẩu mã hóa bcrypt; token ghi nhớ xoay vòng.",
])

h1("5. Hạn chế và hướng phát triển (nói trước khi bị hỏi — khoảng 1 phút)")
bullets([
    "Đồng bộ dữ liệu 2 chiều giữa các quầy mới ở mức đăng nhập, chưa full — hướng P2.",
    "Thông báo mới là local, chưa qua Firebase — hướng P2.",
    "Đăng ký tài khoản công khai nên vẫn cần siết quyền ở máy chủ trước khi vận hành thật.",
    "APK còn nặng (~115 MB) do tắt tối ưu mã nguồn để build được — sẽ bật lại khi có máy build ổn định.",
])

h1("6. Kết (30 giây)")
para("“Hệ thống đã chạy được end-to-end cho một bãi xe thật: từ giữ chỗ, check-in, thu phí, vé tháng đến báo cáo và sao lưu. "
     "Em xin cảm ơn thầy Lê Thanh Vinh đã hướng dẫn, cảm ơn hội đồng đã lắng nghe. Em sẵn sàng trả lời câu hỏi.”")

h1("7. Câu hỏi phản biện thường gặp và gợi ý trả lời")
qa = [
    ("Mất mạng thì sao? Có mất dữ liệu không?",
     "App quầy chạy local-first: SQLite nằm trên máy, thu phí/in hóa đơn bình thường; có mạng thì đăng nhập online và đồng bộ lại. Không mất dữ liệu vì mọi giao dịch ghi CSDL local trước."),
    ("QR vé làm giả được không?",
     "Không dùng được: payload ký HMAC-SHA256 bằng khóa 256-bit chỉ máy chủ/quầy biết; quầy verify chữ ký + trạng thái vé trong CSDL nên vé chụp màn hình cũng vô dụng. Khóa lưu trong Android Keystore ở mobile."),
    ("Hai quầy check-in cùng lúc có trùng mã vé không?",
     "Mã sinh trong transaction có retry khi đụng UNIQUE (đã test 2 quầy cùng lúc); mã trùng thì bên sau tự sinh lại, không rớt lỗi."),
    ("ANPR chụp đêm, biển 2 dòng có đọc được không?",
     "ML Kit on-device đọc được biển 2 dòng nhờ ghép dòng kề; đêm thiếu sáng thì app có nút bật flash + cho sửa tay sau khi đọc; ảnh xóa ngay sau khi đọc, không upload."),
    ("Sao APK nặng 115 MB?",
     "Do tắt R8/minify vì JDK 25 lỗi R8 — trade-off để build được trên máy nhóm; bật lại khi toolchain ổn định sẽ còn khoảng một nửa."),
    ("Phân quyền thế nào? Nhân viên có xem được doanh thu không?",
     "5 cờ quyền (checkin, pass_sale, report_self, profile_self, reservation); nhân viên mất cờ report_self thì vẫn xem được sơ đồ chỗ trống nhưng không thấy doanh thu."),
    ("Đổi mật khẩu/đổi SĐT thì phiên cũ ra sao?",
     "Đổi mật khẩu thu hồi toàn bộ token nhớ trên các máy khác; đổi SĐT phải ra quầy (khóa link xe với SĐT để chống gian lận vé)."),
    ("Backup/restore có an toàn không? Khôi phục nhầm thì sao?",
     "Khôi phục bị chặn khi còn xe đang đỗ; trước khi khôi phục app tự sao lưu bản hiện tại; dialog hiện rõ số xe + số vé sẽ mất để xác nhận."),
    ("Khác gì so với dùng Excel/sổ giấy?",
     "Tự động tính phí + tiền thối, vé QR chống gian lận, khách tự đặt chỗ từ xa, báo cáo theo thời gian thực, và toàn bộ lịch sử truy vết được."),
    ("Phần nào em tự làm, phần nào dùng thư viện?",
     "Luật tính phí, ký/verify QR, scheduler thông báo, đồng bộ online-first là code của nhóm; UI dùng Nuxt UI/shadcn, ML Kit, workmanager là thư viện — chi tiết ở Bảng 2.1 báo cáo."),
]
for i, (q, a) in enumerate(qa, 1):
    para("Câu %d: %s" % (i, q), bold=True)
    para("Gợi ý: %s" % a)

h1("8. Checklist ngày bảo vệ")
bullets([
    "Sạc đầy laptop + điện thoại demo; mang sạc dự phòng.",
    "Cài sẵn bản 0.4.0 trên máy + APK mới nhất trên điện thoại; đăng nhập thử cả admin/staff/khách trước giờ G.",
    "Chuẩn bị 1 video quay sẵn full luồng demo (phòng hội trường mất mạng/mất điện).",
    "Seed sẵn: 1 xe đang đỗ, 1 vé sắp hết hạn (để E1 bắn), 1 giữ chỗ sắp tới giờ (để E2 bắn).",
    "In 1 bản lời báo cáo này + 1 bản tóm tắt 1 trang để trên bàn.",
    "Tắt thông báo Windows/mở Do Not Disturb trước khi chiếu.",
])
d.save(OUT)
print("saved")

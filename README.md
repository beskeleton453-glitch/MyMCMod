# FloatBox Pro — Cửa sổ nổi đa nhiệm siêu nhẹ (Build bằng GitHub Actions)

Dự án Android **Kotlin + WebView Overlay Engine** siêu nhẹ, hoạt động giống **Floating Apps**: tạo bong bóng nổi nhỏ gọn (tự động nép mờ vào mép màn hình sau **10 giây** không chạm), menu popup đẹp, mở không giới hạn cửa sổ nổi (kéo di chuyển, co giãn góc phải dưới, thu gọn, phóng to, chỉnh độ mờ), tích hợp **55+ ứng dụng & game**, **Terminal chạy lệnh shell**, **Code Studio tự tạo app bằng HTML/CSS/JS**, và **hệ thống nhập tệp `.zip` / `.apk` / `.txt` / `.html` / `.js`**.

## 1. Cách Build file APK tự động bằng GitHub Actions (Không cần Android Studio)

1. Giải nén `FloatBoxPro-Android-GitHub.zip`.
2. Tạo một Repository mới trên GitHub (để Public hoặc Private đều được).
3. Tải **toàn bộ nội dung bên trong thư mục `FloatBoxPro/`** lên nhánh `main` (đảm bảo giữ nguyên thư mục `.github/workflows/build.yml`).
4. Vào tab **Actions** trên GitHub → chọn workflow **Build FloatBox Pro APK** (hoặc nó sẽ tự chạy ngay khi push code).
5. Chờ khoảng 2–4 phút hoàn tất → mở lần chạy mới nhất → kéo xuống mục **Artifacts** → tải **`FloatBoxPro-APK`** về máy và giải nén lấy file `FloatBoxPro-v1.0-debug.apk` để cài đặt.

## 2. Toàn bộ tính năng đã tích hợp (55+ module hoàn chỉnh)

- **Bong bóng & Menu nổi thông minh**:
  - Kích thước gọn (mặc định 44dp, tùy chỉnh 32–64dp).
  - **Tự động nép gọn & làm mờ vào cạnh màn hình sau 10 giây** không chạm (có thể chỉnh 0–30 giây hoặc tắt).
  - Menu nổi chia tab: **Tất cả**, **Công cụ**, **Đang mở**, **Code/ZIP**, **Game** kèm ô tìm kiếm tức thì.
  - Cửa sổ nổi: kéo thanh tiêu đề để di chuyển, kéo góc dưới phải để co giãn, chỉnh độ mờ `◐`, thu gọn `—`, phóng to `▢`, đóng `✕`.
- **Công cụ mạnh mới thêm**:
  - **Terminal**: chạy lệnh `/system/bin/sh` trực tiếp, hỗ trợ `cd`, lịch sử lệnh, chip lệnh nhanh (`pwd`, `ls -la`, `id`, `uname -a`, `df -h`, `free -h`, `getprop`, `pm list packages -3`, `ip addr`).
  - **Tạo bằng Code (Code Studio)**: viết HTML/CSS/JS và lưu thành cửa sổ nổi riêng trong menu.
  - **Nhập ZIP / APK / TXT / HTML / JS**: tự giải nén plugin `.zip` (hỗ trợ `manifest.json` + `index.html`), phân tích thông tin/quyền `.apk` + cài đặt nhanh, mở trực tiếp `.txt`/`.md`/`.json`, biến `.html`/`.js` thành applet nổi.
- **Nhóm Năng suất (16 app)**: Ghi chú, Thêm ghi chú, Các danh sách, Sửa văn bản, Đoạn văn bản, Xem tài liệu, Máy tính khoa học, Dịch, Lịch, Đồng hồ (giờ thế giới), Bấm giờ, Đếm ngược, Pomodoro, Máy đếm tay, Dấu trang, Theo dõi thời gian.
- **Nhóm Web, Media & Tiện ích (25+ app)**: YouTube (`m.youtube.com`), Trình duyệt, Tìm kiếm, Chơi nhạc, Phát video, Xem ảnh, Vẽ (xuất PNG), Cổ phiếu/Crypto, La bàn, Thước đo, Mã QR, Tạo mật khẩu, Biểu tượng cảm xúc, Súc sắc & Đồng xu, Chọn ngẫu nhiên, Công cụ Dev (JSON/Base64/URL/UUID), Trình duyệt tệp, Thông tin hệ thống (RAM/Pin/Bộ nhớ/Mạng thật), Trình khởi chạy app trên máy, Đèn pin thật (`CameraManager`), Âm lượng thật (`AudioManager`), Bộ lọc ánh sáng xanh toàn màn hình, Trình quay số, Danh bạ.
- **12 Game chơi ngay**: Con rắn, Dò mìn, 2048, Sudoku, Blockiro, Bouncing, Brick Breaker, Ghi nhớ, Reversi, Solitaire, Ô màu, Phản xạ.

## 3. API Bridge cho Plugin / Code Studio (`window.FloatBox`)

```js
FloatBox.toast("Xin chào")
FloatBox.vibrate(40)
FloatBox.copy("text")
FloatBox.paste()
FloatBox.shell("ls -la")          // trả về JSON { output, cwd, code }
FloatBox.setTorch(true)           // bật/tắt đèn pin
FloatBox.getVolumes()             // đọc âm lượng các kênh
FloatBox.setVolume("music", 8)
FloatBox.setBlueLightFilter(true, 30, 70)
FloatBox.getSystemInfo()          // trả về JSON thông tin máy thật
FloatBox.saveData("key", "value")
FloatBox.loadData("key")
FloatBox.openApp("terminal", "Terminal")
FloatBox.openUrl("https://github.com")
FloatBox.pickFile()
FloatBox.closeWindow()
```

### Cấu trúc file `.zip` plugin gợi ý
```text
my-plugin.zip
├── manifest.json   # { "name": "Tên App", "icon": "⚡", "color": "#38BDF8" }
└── index.html      # Giao diện & code JS dùng window.FloatBox
```

## 4. Quyền ứng dụng & Lưu ý
- Bắt buộc cấp quyền **Hiển thị trên ứng dụng khác** (`SYSTEM_ALERT_WINDOW`) để mở cửa sổ nổi.
- Các quyền phụ (Thông báo, Camera cho đèn pin, Danh bạ) là tùy chọn — app sẽ hoạt động bình thường kể cả khi chưa cấp.
- Lưu ý trên Android: vì app dùng cơ chế Overlay WebView + JavaScriptInterface nhẹ, lệnh `Terminal` chạy dưới quyền shell thường của ứng dụng (không cần root).

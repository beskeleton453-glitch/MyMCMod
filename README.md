# RBL AFK Lite (Android)

Ứng dụng Android mã nguồn mở lấy cảm hứng từ **Roblox Account Manager** trên PC, viết bằng Kotlin thuần + ViewBinding (không dùng Compose nặng) để **siêu nhẹ, tốn rất ít RAM (~20–40 MB)**, tối ưu giao diện tối OLED và hỗ trợ **build file APK tự động bằng GitHub Actions**.

## Tính năng chính
- **Quản lý nhiều tài khoản Roblox**: Thêm bằng cookie `.ROBLOSECURITY` hoặc đăng nhập trực tiếp qua **Login Web** (dữ liệu lưu mã hóa AES-256 trên máy qua `EncryptedSharedPreferences`, không gửi đi server bên thứ ba).
- **Chọn game cần treo**: Nhập `Place ID` mặc định hoặc riêng cho từng tài khoản, hỗ trợ cả **link Private Server**.
- **Hỗ trợ treo nhiều acc qua bản clone**: Cho phép cấu hình `Package Name` riêng cho từng tài khoản (ví dụ `com.roblox.client`, `com.roblox.clienb`, v.v.).
- **Tự động kiểm tra & Rejoin siêu nhẹ**: Dịch vụ chạy nền (`ForegroundService`) kiểm tra trạng thái `InGame` qua API công khai của Roblox theo chu kỳ tùy chỉnh (mặc định 90 giây). Nếu tài khoản bị văng game, app sẽ tự mở lại đúng game và có độ trễ xen kẽ (4.5 giây) để tránh giật lag / nóng máy.
- **Tối ưu nhiệt & pin**: Chế độ **Tối màn** (giảm độ sáng tối thiểu + giữ màn hình sáng) và hiển thị dung lượng RAM trống trực tiếp.

## Lưu ý kỹ thuật quan trọng về RAM & nhiệt độ
App **RBL AFK Lite** chỉ làm nhiệm vụ quản lý, đăng nhập, theo dõi trạng thái và tự mở lại game nên bản thân nó cực nhẹ. Tuy nhiên, mỗi cửa sổ **game Roblox 3D** thật khi chạy trên điện thoại vẫn do engine của Roblox xử lý nên vẫn tốn RAM và gây nóng máy nếu treo quá nhiều acc cùng lúc. Để giảm nóng lag tốt nhất:
1. Hạ đồ họa trong Roblox xuống **1 vạch** (Manual).
2. Giảm độ phân giải màn hình / bật chế độ tiết kiệm pin của máy.
3. Nếu điện thoại RAM thấp (< 6GB), chỉ nên treo 1–2 acc cục bộ; muốn treo nhiều acc 24/7 không nóng máy thì nên kết hợp **Cloud Phone** hoặc treo trên PC.

## Cách build file APK bằng GitHub Actions (Không cần Android Studio)
1. Giải nén file zip này.
2. Tạo một Repository mới trên GitHub (ví dụ `rbl-afk-lite`).
3. Upload toàn bộ các tệp và thư mục bên trong (bao gồm cả thư mục `.github/workflows/build-apk.yml`) lên nhánh `main`.
4. Vào tab **Actions** trên GitHub → chọn workflow **Build Android APK** → chờ khoảng 2–4 phút.
5. Khi chạy xong (dấu tích xanh), cuộn xuống mục **Artifacts** và tải về **RobloxAFKManager-debug-apk** (bên trong có file `app-debug.apk` để cài lên điện thoại Android).

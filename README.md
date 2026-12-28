# Nexus AI Studio — Android APK & GitHub Pages

Dự án này đã được cấu hình sẵn để **GitHub Actions tự động biên dịch file `app-debug.apk`** cài trực tiếp lên điện thoại Android (không cần Android Studio, không cần tự cài `gradlew`).

## Cách lấy file `.apk`

1. Giải nén file zip này và đẩy toàn bộ lên repo GitHub của bạn (nhánh `main`).
2. Vào tab **Actions** trên GitHub → chọn workflow **Build Android APK**.
3. Đợi chạy xong (khoảng 1–2 phút), kéo xuống mục **Artifacts** rồi tải **`Nexus-AI-Studio-APK`** về.
4. Giải nén lấy file `app-debug.apk` và cài lên điện thoại Android.

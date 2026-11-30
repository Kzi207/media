| Method | Endpoint | Thành công | Mô tả |
|---|---|---|---|
| GET | `/api` | 200 JSON | Danh sách API |
| GET | `/api/health` | 200 JSON | Kiểm tra kết nối Drive |
| POST | `/api/folders` | 200 JSON | Tạo hoặc lấy lại thư mục con |
| GET | `/api/folders?folder=...` | 200 JSON array | Liệt kê thư mục con trực tiếp |
| POST | `/api/upload` | 201 JSON | Tải ảnh lên thư mục |
| GET | `/api/gallery?folder=...` | 200 JSON array | Liệt kê ảnh trực tiếp trong thư mục |
| GET | `/api/gallery?all=true` | 200 JSON array | Liệt kê ảnh trong tất cả thư mục |
| GET | `/api/folders?all=true` | 200 JSON array | Liệt kê tất cả thư mục nhiều cấp |
| GET | `/folder/filename` | 200 binary | Stream ảnh theo đường dẫn, hỗ trợ nhiều cấp |
| GET | `/api/images/:id` | 200 binary | Stream ảnh theo ID |
| GET | `/api/images/:id/info` | 200 JSON | Metadata ảnh |
| GET | `/api/download/:id` | 200 binary | Tải ảnh về máy |
| DELETE | `/api/images/:id` | 200 JSON | Chuyển ảnh vào thùng rác |
## Bảo mật truy cập

- Trình duyệt đăng nhập tại `/login.html` bằng tài khoản trong `tk` / `mk`; phiên đăng nhập tồn tại 12 giờ trong cookie HttpOnly.
- Ứng dụng gọi API gửi khóa qua header `X-API-Key` (giá trị trong `api_key`).
- Web backend/server-to-server có thể dùng header `X-Web-API-Key` (giá trị trong `api_key_web`). Không nhúng khóa này vào HTML hoặc JavaScript chạy trên trình duyệt.
- Không truyền khóa qua URL hoặc query string.
- Server giới hạn 120 request/phút/IP và khóa IP 15 phút sau 10 lần xác thực sai.
- Cần đặt web sau HTTPS/reverse proxy; không công khai Basic Auth qua HTTP.

## Chạy ứng dụng

Phải chạy bằng Node.js để các endpoint `/api/*` và đăng nhập hoạt động:

```powershell
node server.js
```

Sau đó mở `http://localhost:3000`. Không mở trực tiếp file HTML và không dùng Live Server/static hosting; các cách đó sẽ trả HTTP 405 cho `POST /api/login`.

## PostgreSQL / Neon

Ứng dụng đọc chuỗi kết nối từ `DATABASE_URL` trong `.env` và tự tạo schema khi khởi động:

- `app_users`: tài khoản đăng nhập (mật khẩu được băm bằng scrypt).
- `app_sessions`: phiên đăng nhập, chỉ lưu SHA-256 của session token.
- `drive_folders`: metadata thư mục Google Drive.
- `drive_images`: metadata ảnh và trạng thái xóa.
- `audit_logs`: lịch sử đăng nhập, tạo thư mục, upload và xóa ảnh.

Nội dung ảnh vẫn được lưu trên Google Drive; PostgreSQL chỉ lưu thông tin quản lý.

## Triển khai Vercel

Dự án có `vercel.json` và `api/index.js` để chạy Express dưới dạng Vercel Serverless Function. Trên Vercel, thêm đầy đủ các Environment Variables sau cho Production và Preview:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN`
- `GOOGLE_REDIRECT_URI`
- `GOOGLE_FOLDER_ID`
- `DATABASE_URL`
- `tk`
- `mk`
- `api_key`
- `api_key_web`
- `PUBLIC_BASE_URL` (URL domain chính, ví dụ `https://media.example.com`; có thể bỏ qua nếu dùng domain Vercel mặc định)

Không tải `.env` lên Git. Sau khi thêm hoặc thay đổi biến môi trường, Redeploy dự án.


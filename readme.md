| Method | Endpoint | Thành công | Mô tả |
|---|---|---|---|
| GET | `/api` | 200 JSON | Danh sách API |
| GET | `/api/health` | 200 JSON | Kiểm tra kết nối Drive |
| POST | `/api/folders` | 200 JSON | Tạo hoặc lấy lại thư mục con |
| GET | `/api/folders?folder=...` | 200 JSON array | Liệt kê thư mục con trực tiếp |
| POST | `/api/upload` | 201 JSON | Tải ảnh lên thư mục |
| GET | `/api/gallery?folder=...` | 200 JSON array | Liệt kê ảnh trực tiếp trong thư mục |
| GET | `/folder/filename` | 200 binary | Stream ảnh theo đường dẫn, hỗ trợ nhiều cấp |
| GET | `/api/images/:id` | 200 binary | Stream ảnh theo ID |
| GET | `/api/images/:id/info` | 200 JSON | Metadata ảnh |
| GET | `/api/download/:id` | 200 binary | Tải ảnh về máy |
| DELETE | `/api/images/:id` | 200 JSON | Chuyển ảnh vào thùng rác |
## Bảo mật truy cập

- Trình duyệt đăng nhập tại `/login.html` bằng tài khoản trong `tk` / `mk`; phiên đăng nhập tồn tại 12 giờ trong cookie HttpOnly.
- Ứng dụng gọi API gửi khóa qua header `X-API-Key` (giá trị trong `api_key`).
- Không truyền khóa qua URL hoặc query string.
- Server giới hạn 120 request/phút/IP và khóa IP 15 phút sau 10 lần xác thực sai.
- Cần đặt web sau HTTPS/reverse proxy; không công khai Basic Auth qua HTTP.


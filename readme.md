| Method | Endpoint | Thành công | Mô tả |
|---|---|---|---|
| GET | `/api` | 200 JSON | Danh sách API |
| GET | `/api/health` | 200 JSON | Kiểm tra kết nối Drive |
| POST | `/api/folders` | 200 JSON | Tạo hoặc lấy lại thư mục con |
| GET | `/api/folders?folder=...` | 200 JSON array | Liệt kê thư mục con trực tiếp |
| POST | `/api/upload` | 201 JSON | Tải mọi loại tệp lên thư mục; bắt buộc `X-API-Key` |
| GET | `/api/gallery?folder=...` | 200 JSON array | Liệt kê ảnh trực tiếp trong thư mục |
| GET | `/api/gallery?all=true` | 200 JSON array | Liệt kê ảnh trong tất cả thư mục |
| GET | `/api/folders?all=true` | 200 JSON array | Liệt kê tất cả thư mục nhiều cấp |
| GET | `/api/files/:id` | 200 binary | Stream mọi loại tệp theo ID |
| GET | `/api/files/:id/info` | 200 JSON | Metadata tệp |
| GET | `/api/images/:id` | 200 binary | Stream ảnh theo ID |
| GET | `/api/images/:id/info` | 200 JSON | Metadata ảnh |
| GET | `/api/download/:id` | 200 binary | Tải tệp về máy |
| DELETE | `/api/images/:id` | 200 JSON | Chuyển ảnh vào thùng rác |
| DELETE | `/api/files/:id` | 200 JSON | Chuyển tệp vào thùng rác |
## Bảo mật truy cập

- Tất cả endpoint `/api/*` yêu cầu header `X-API-Key`.
- Không truyền khóa qua URL hoặc query string.
- Server giới hạn 120 request/phút/IP.

## API key

API key hiện tại:

```text
api-key-web-cua-cua
```

Gửi key trong header của mọi request:

```http
X-API-Key: api-key-web-cua-cua
```

Ví dụ kiểm tra kết nối:

```bash
curl "http://localhost:3000/api/health" \
  -H "X-API-Key: api-key-web-cua-cua"
```

Nếu thiếu hoặc sai key, API trả về `401 Unauthorized`:

```json
{
  "success": false,
  "error": "Yêu cầu X-API-Key hợp lệ."
}
```

Biến môi trường tương ứng trong `.env`:

```dotenv
api_key=api-key-web-cua-cua
```

## Chạy ứng dụng

Phải chạy bằng Node.js để các endpoint `/api/*` hoạt động:

```powershell
node server.js
```

Sau đó mở `http://localhost:3000` để xem trang chủ từ `index..html` với title `media` và favicon chân dung. Ảnh riêng vẫn có tại `/home-image`; thông tin API nằm tại `/api` và trạng thái kết nối tại `/api/health`.

Khi phát triển, dùng chế độ tự khởi động lại sau mỗi lần sửa mã:

```powershell
npm run dev
```

Nhấn `Ctrl+C` để dừng. Production và Vercel vẫn sử dụng `npm start`.

### Upload mọi loại tệp

Gửi `multipart/form-data` với trường `file`; trường `folder` là tùy chọn. Tối đa 25 MB khi chạy trực tiếp (nền tảng triển khai có thể áp dụng giới hạn thấp hơn):

```bash
curl -X POST "http://localhost:3000/api/upload" \
  -H "X-API-Key: api-key-web-cua-cua" \
  -F "folder=documents/2026" \
  -F "file=@report.pdf"
```

Client cũ gửi trường `image` vẫn được hỗ trợ. Phản hồi có `fileUrl`, `downloadUrl`, `mimeType`, `size` và `isImage`.

## PostgreSQL / Neon

Ứng dụng đọc chuỗi kết nối từ `DATABASE_URL` trong `.env` và tự tạo schema khi khởi động:

- `drive_folders`: metadata thư mục Google Drive.
- `drive_images`: metadata ảnh và trạng thái xóa.
- `drive_files`: metadata mọi loại tệp và trạng thái xóa.
- `audit_logs`: lịch sử tạo thư mục, upload và xóa tệp/ảnh.

Nội dung ảnh vẫn được lưu trên Google Drive; PostgreSQL chỉ lưu thông tin quản lý.

## Triển khai Vercel

Dự án có `vercel.json` và `api/index.js` để chạy Express dưới dạng Vercel Serverless Function. Trên Vercel, thêm đầy đủ các Environment Variables sau cho Production và Preview:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REFRESH_TOKEN`
- `GOOGLE_REDIRECT_URI`
- `GOOGLE_FOLDER_ID`
- `HOME_IMAGE_ID` (ID ảnh Google Drive hiển thị tại `/`)
- `DATABASE_URL`
- `api_key`
- `PUBLIC_BASE_URL` (URL domain chính, ví dụ `https://media.example.com`; có thể bỏ qua nếu dùng domain Vercel mặc định)

Không tải `.env` lên Git. Sau khi thêm hoặc thay đổi biến môi trường, Redeploy dự án.





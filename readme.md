# Google Drive Storage API

REST API viết bằng Node.js và Express để upload, quản lý và phân phối file qua Google Drive. API hỗ trợ bốn vùng lưu trữ cố định cho minh chứng, avatar, file dùng chung và file web; metadata quản lý được lưu trong PostgreSQL.

Upload v1 sử dụng streaming trực tiếp từ client qua server tới Google Drive, phù hợp với video và file dung lượng lớn mà không cần giữ toàn bộ nội dung trong RAM.

Tài liệu API đầy đủ: [API_V1.md](API_V1.md).

API console trên server: `/docs`.

## Tính năng chính

- Upload video, ảnh, PDF, Word, Excel, PowerPoint, ZIP và các loại file khác.
- Upload streaming trực tiếp lên Google Drive.
- Bốn folder Drive độc lập: minh chứng, avatar, file dùng chung và file web.
- Tạo cây thư mục con nhiều cấp trong từng nhóm.
- Upload theo `folderId` hoặc đường dẫn folder.
- Lấy metadata theo ID hoặc lấy toàn bộ file trong từng nhóm.
- Stream nội dung inline và download file.
- Hỗ trợ HTTP Range, `206 Partial Content` và `HEAD` để tua video.
- Chuyển file vào thùng rác Google Drive.
- Xác thực bằng `X-API-Key` hoặc query `apikey`.
- API key thường và API key quản trị với giới hạn khác nhau.
- Rate limit theo IP.
- CORS có thể cấu hình theo domain.
- PostgreSQL lưu metadata và audit log.
- Chạy local hoặc triển khai dưới dạng Vercel Serverless Function.

## Kiến trúc

```text
Client
  │
  ├── multipart streaming ──> Express API ──> Google Drive
  │                               │
  │                               └─────────> PostgreSQL
  │                                             ├── metadata
  │                                             └── audit log
  │
  └── stream/download <────── Express API <──── Google Drive
```

Google Drive lưu nội dung file. PostgreSQL chỉ lưu thông tin quản lý như ID, tên, MIME type, kích thước, folder, thời điểm upload/xóa và lịch sử thao tác.

## Công nghệ

- Node.js và CommonJS.
- Express 5.
- Google Drive API v3 qua `googleapis`.
- OAuth 2.0 với refresh token.
- PostgreSQL qua `pg`.
- `busboy` cho upload streaming v1.
- `multer` cho endpoint upload tương thích cũ.

## Yêu cầu

- Node.js 18 trở lên.
- Một PostgreSQL database, ví dụ Neon.
- Google OAuth client có quyền truy cập Google Drive.
- Google OAuth refresh token.
- Quyền đọc và ghi trên thư mục cha cùng bốn folder v1.

## Cài đặt

```powershell
npm install
```

Tạo file `.env` tại thư mục gốc dự án. File này đã được khai báo trong `.gitignore` và không được commit lên Git.

```dotenv
PORT=3000
HOST=0.0.0.0
PUBLIC_BASE_URL=http://localhost:3000

api_key=CHANGE_TO_A_LONG_RANDOM_KEY
api_key_admin=CHANGE_TO_A_DIFFERENT_ADMIN_KEY

GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=YOUR_GOOGLE_CLIENT_SECRET
GOOGLE_REFRESH_TOKEN=YOUR_GOOGLE_REFRESH_TOKEN
GOOGLE_REDIRECT_URI=https://developers.google.com/oauthplayground

GOOGLE_FOLDER_ID=1xoLHu5ggrjg-uIMp_1MnNOIETM1IDjUs
GOOGLE_MINHCHUNG_FOLDER_ID=1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB
GOOGLE_AVATAR_FOLDER_ID=1VtnJCi_nQJyuGmHz6suLIw8bvOUGP_CR
GOOGLE_FILE_FOLDER_ID=1tQy-fTHuBPS2sFWbo6yF606IrqHeI_Rl
GOOGLE_WEB_FOLDER_ID=1fMZSPwlNoQ_Dwovfok1l-HPsI7HjPC8Q

HOME_IMAGE_ID=YOUR_GOOGLE_DRIVE_IMAGE_ID
DATABASE_URL=postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require

CORS_ORIGINS=*
UPLOAD_STREAM_BUFFER_BYTES=1048576
JSON_BODY_LIMIT=100mb
```

### Biến môi trường bắt buộc

| Biến | Mục đích |
|---|---|
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | Refresh token có quyền Google Drive |
| `HOME_IMAGE_ID` | ID ảnh được ứng dụng sử dụng cho giao diện hiện tại |
| `DATABASE_URL` | Chuỗi kết nối PostgreSQL |
| `api_key` | API key thường |

### Biến môi trường tùy chọn

| Biến | Mặc định | Mục đích |
|---|---|---|
| `PORT` | `3000` | Cổng HTTP |
| `HOST` | `0.0.0.0` | Địa chỉ lắng nghe |
| `PUBLIC_BASE_URL` | URL local hoặc Vercel | Base URL dùng tạo link stream/download |
| `api_key_admin` | Không có | Khóa quản trị cho file lớn và bỏ rate limit |
| `GOOGLE_REDIRECT_URI` | Google OAuth Playground | OAuth redirect URI |
| `GOOGLE_FOLDER_ID` | Folder cha mặc định | Folder quản lý root `KZII` |
| `GOOGLE_*_FOLDER_ID` | ID trong mã nguồn | Ghi đè folder của từng nhóm v1 |
| `CORS_ORIGINS` | `*` | Danh sách origin, phân tách bằng dấu phẩy |
| `UPLOAD_STREAM_BUFFER_BYTES` | `1048576` | Buffer streaming, giới hạn 64 KiB đến 8 MiB |

## Chạy ứng dụng

Production hoặc chạy thông thường:

```powershell
npm start
```

Chế độ phát triển tự khởi động lại khi sửa file:

```powershell
npm run dev
```

Sau khi server sẵn sàng:

```text
Website:     http://localhost:3000
API index:   http://localhost:3000/api
Health:      http://localhost:3000/api/health
API console: http://localhost:3000/docs
```

Mọi endpoint `/api` đều yêu cầu API key, kể cả `/api` và `/api/health`.

## Xác thực

Cách khuyến nghị:

```http
X-API-Key: YOUR_API_KEY
```

API cũng hỗ trợ query string:

```text
?apikey=YOUR_API_KEY
```

Không dùng API key thật trong mã nguồn frontend công khai. Query string có thể xuất hiện trong lịch sử trình duyệt, access log và công cụ phân tích; ưu tiên header khi client hỗ trợ.

Riêng URL stream công khai `/api/v1/{group}/stream/{FILE_ID}` không yêu cầu API key và không làm lộ khóa.

## Nhóm lưu trữ v1

| Nhóm | Định dạng | Upload | Lấy toàn bộ |
|---|---|---|---|
| Minh chứng | Mọi loại file | `POST /api/v1/minhchung/upload` | `GET /api/v1/get/minhchung/all` |
| Avatar | JPEG, PNG, WEBP | `POST /api/v1/avatar/upload` | `GET /api/v1/get/avatar/all` |
| File dùng chung | Mọi loại file | `POST /api/v1/file/upload` | `GET /api/v1/get/file/all` |
| File web | Mọi loại file | `POST /api/v1/web/upload` | `GET /api/v1/get/web/all` |

Alias cũ `POST /api/v1/minhchung/avatar` vẫn được hỗ trợ cho upload avatar.

Các API minh chứng, file và web nhận video, ảnh, PDF, Word, Excel, PowerPoint, file nén và các định dạng khác. Avatar kiểm tra nội dung thật của file và chỉ chấp nhận JPEG, PNG hoặc WEBP.

## Endpoint v1

Mỗi nhóm có cùng bộ thao tác. Thay `{group}` bằng `minhchung`, `avatar`, `file` hoặc `web`.

| Method | Endpoint | Chức năng |
|---|---|---|
| POST | `/api/v1/{group}/create?folder=PATH` | Tạo folder một hoặc nhiều cấp |
| POST | Endpoint upload của nhóm | Upload một file |
| GET | `/api/v1/{group}/get?id=FILE_ID` | Lấy metadata một file |
| GET | `/api/v1/get/{group}/all` | Lấy toàn bộ metadata trong nhóm |
| GET/HEAD | `/api/v1/{group}/stream/FILE_ID` | Stream công khai, hỗ trợ tua video |
| GET | `/api/v1/{group}/download?id=FILE_ID` | Download file |
| DELETE | `/api/v1/{group}/delete?id=FILE_ID` | Chuyển file vào thùng rác |

Upload minh chứng dùng `/api/v1/minhchung/upload`; upload avatar dùng `/api/v1/avatar/upload`; upload file và web lần lượt dùng `/api/v1/file/upload` và `/api/v1/web/upload`.

Frontend cũ có thể tiếp tục dùng `POST /api/media-storage?group=file&folder=website%2Fcontent`.
Endpoint này nhận multipart với trường `file` và chọn nhóm từ `group`. Khi file lớn hơn 4,5 MB,
hãy gọi trực tiếp trên domain media (ví dụ `https://media.khanhduy.id.vn/api/media-storage`),
không proxy request qua Vercel Function.

API `/all` quét đệ quy toàn bộ folder con và mỗi item trả đúng `folderId`, `folderPath` cùng `storagePath`.

Metadata file ảnh có thêm `ai`, `aiKnown`, `aiStatus`, `aiSource` và `aiEvidence`. Hệ thống quét
marker C2PA/IPTC/XMP và tên phần mềm AI trong luồng upload. File cũ chưa quét sẽ trả
`ai: null`, `aiKnown: false`; `ai: false` chỉ có nghĩa là đã quét nhưng không tìm thấy marker.

## Tạo thư mục và upload theo folder

Tạo một hoặc nhiều cấp thư mục:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/create?folder=2026/hoc-ky-1" \
  -H "X-API-Key: YOUR_API_KEY"
```

Phản hồi trả `folderId` và đường dẫn:

```json
{
  "success": true,
  "folderId": "GOOGLE_DRIVE_FOLDER_ID",
  "folderName": "hoc-ky-1",
  "folderPath": "/2026/hoc-ky-1",
  "storagePath": "/minhchung/2026/hoc-ky-1"
}
```

Upload vào đúng thư mục vừa tạo:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload?folderId=GOOGLE_DRIVE_FOLDER_ID" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

Cũng có thể dùng đường dẫn đã tồn tại:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload?folder=2026%2Fhoc-ky-1" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

Nếu không truyền `folderId` hoặc `folder`, file được lưu vào folder gốc của nhóm.

Server chỉ chấp nhận `folderId` thuộc cây của đúng nhóm. Đường dẫn hỗ trợ tối đa 20 cấp. Hiện chưa có endpoint xóa hoặc đổi tên folder.

## Ví dụ sử dụng

### Kiểm tra health

```bash
curl "http://localhost:3000/api/health" \
  -H "X-API-Key: YOUR_API_KEY"
```

### Upload PDF minh chứng

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

### Upload video

```bash
curl -X POST "http://localhost:3000/api/v1/web/upload" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@video.mp4"
```

### Lấy toàn bộ file web

```bash
curl "http://localhost:3000/api/v1/get/web/all" \
  -H "X-API-Key: YOUR_API_KEY"
```

### Lấy metadata một file

```bash
curl "http://localhost:3000/api/v1/file/get?id=GOOGLE_DRIVE_FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY"
```

### Download file

```bash
curl -L "http://localhost:3000/api/v1/file/download?id=GOOGLE_DRIVE_FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY" \
  --output downloaded-file
```

### Xóa file

```bash
curl -X DELETE "http://localhost:3000/api/v1/file/delete?id=GOOGLE_DRIVE_FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY"
```

Xóa chỉ chuyển file vào thùng rác Google Drive, không xóa vĩnh viễn.

## Phản hồi upload

```json
{
  "success": true,
  "upload": {
    "mode": "stream",
    "durationMs": 3277,
    "averageMbps": 12.4,
    "bufferBytes": 1048576
  },
  "id": "GOOGLE_DRIVE_FILE_ID",
  "name": "minh-chung.pdf",
  "storageName": "Minh chứng",
  "storageFolderId": "GOOGLE_DRIVE_STORAGE_FOLDER_ID",
  "folderId": "GOOGLE_DRIVE_FOLDER_ID",
  "folderName": "hoc-ky-1",
  "folderPath": "/2026/hoc-ky-1",
  "storagePath": "/minhchung/2026/hoc-ky-1",
  "mimeType": "application/pdf",
  "sizeBytes": "1048576",
  "streamId": "GOOGLE_DRIVE_FILE_ID",
  "streamUrl": "https://media.example.com/api/v1/minhchung/stream/GOOGLE_DRIVE_FILE_ID",
  "downloadUrl": "https://media.example.com/api/v1/minhchung/download?id=..."
}
```

Metadata đầy đủ bao gồm tên, ID, folder, MIME type, kích thước, chiều rộng/cao và tỉ lệ ảnh, link stream/download, thời gian tạo/cập nhật và credit KZI.

`streamUrl` có thể chia sẻ trực tiếp mà không lộ API key. Ai có link đều xem được file; muốn thu hồi link, hãy chuyển file vào thùng rác hoặc ra ngoài cây thư mục của nhóm.

Stream hỗ trợ `Range`, trả `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range` và `Content-Length`. Có thể dùng trực tiếp với trình phát HTML:

```html
<video
  src="https://media.example.com/api/v1/web/stream/GOOGLE_DRIVE_FILE_ID"
  controls
  preload="metadata"
></video>
```

## Giới hạn

| Loại khóa | Upload tối đa mỗi file | Rate limit |
|---|---:|---:|
| API key thường | 2 GiB/file | 120 request/phút/IP |
| API key quản trị | 2 GiB/file | Không giới hạn bởi ứng dụng |

Mỗi request v1 chỉ upload một file. Nếu tên đã có trong thư mục đích, API giữ nguyên tệp cũ và chọn số nhỏ nhất còn trống, ví dụ `ảnh.jpg`, `ảnh (1).jpg`, `ảnh (2).jpg`. Trường `fileName` trả về tên thực tế đã lưu.

Giới hạn của nền tảng triển khai hoặc reverse proxy có thể thấp hơn giới hạn của ứng dụng.

## Cấu trúc lỗi

```json
{
  "success": false,
  "error": "Mô tả lỗi"
}
```

| Status | Trường hợp thường gặp |
|---:|---|
| `400` | Request, ID, tên file hoặc multipart không hợp lệ |
| `401` | Thiếu hoặc sai API key |
| `403` | Không có quyền hoặc CORS từ chối |
| `404` | Không tìm thấy file/folder hoặc ID sai nhóm |
| `409` | Xung đột khi tạo hoặc tìm thư mục |
| `413` | File vượt giới hạn dung lượng |
| `415` | Avatar không phải JPEG, PNG hoặc WEBP hợp lệ |
| `429` | Vượt rate limit |
| `500` | Lỗi PostgreSQL, Google Drive hoặc server |

## PostgreSQL

Server tự tạo các bảng sau khi khởi động:

- `drive_folders`: folder ID và đường dẫn trong root `KZII`.
- `drive_images`: metadata ảnh và thời điểm xóa.
- `drive_files`: metadata mọi loại file và thời điểm xóa.
- `audit_logs`: lịch sử tạo folder, upload và xóa.

Nội dung nhị phân không được lưu trong PostgreSQL.

## Endpoint tương thích cũ

Các endpoint dưới đây quản lý cây thư mục trong root `KZII`:

| Method | Endpoint | Chức năng |
|---|---|---|
| POST | `/api/folders` | Tạo folder nhiều cấp |
| GET | `/api/folders` | Liệt kê folder |
| POST | `/api/upload` | Upload vào đường dẫn folder |
| GET | `/api/gallery` | Liệt kê ảnh |
| GET | `/api/files/:id/info` | Metadata file |
| GET | `/api/files/:id` | Stream file |
| GET | `/api/images/:id/info` | Metadata ảnh |
| GET | `/api/images/:id` | Stream ảnh |
| GET | `/api/download/:id` | Download file |
| DELETE | `/api/files/:id` | Xóa file |
| DELETE | `/api/images/:id` | Xóa ảnh |

Tích hợp mới nên dùng API v1 khi dữ liệu thuộc một trong bốn nhóm cố định.

## Triển khai Vercel

Dự án có sẵn `vercel.json` và entry point `api/index.js`.

1. Import repository vào Vercel.
2. Thêm toàn bộ biến môi trường cần thiết cho Production và Preview.
3. Đặt `PUBLIC_BASE_URL` thành domain HTTPS chính thức.
4. Redeploy sau mỗi lần thay đổi biến môi trường.

Vercel và các nền tảng serverless có giới hạn request body riêng. Nếu cần upload video hoặc file rất lớn, nên chạy Express trên VPS/container hoặc dùng cơ chế upload trực tiếp/resumable phù hợp với hạ tầng.

## Bảo mật production

- Dùng API key dài, ngẫu nhiên và khác nhau cho key thường/admin.
- Ưu tiên `X-API-Key`; hạn chế truyền key trong URL.
- Đặt `CORS_ORIGINS` thành danh sách domain cụ thể thay vì `*`.
- Không commit `.env`, refresh token, database URL hoặc API key.
- Chỉ cấp quyền Google Drive cần thiết cho tài khoản OAuth.
- Dùng HTTPS cho `PUBLIC_BASE_URL`.
- Theo dõi `audit_logs` và giới hạn truy cập database.
- Định kỳ xoay API key và OAuth token.

## Cấu trúc dự án

```text
.
├── api/
│   └── index.js          # Entry point Vercel
├── API_V1.md             # Tài liệu API chi tiết
├── api-docs.html         # API console trên trình duyệt
├── server.js             # Express, Drive, PostgreSQL và route
├── package.json
├── vercel.json
└── .env                  # Biến môi trường local, không commit
```

## Xử lý sự cố

### Server báo thiếu biến môi trường

Kiểm tra `.env` có đủ `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `HOME_IMAGE_ID`, `DATABASE_URL` và `api_key`.

### Không thể ghi vào folder Drive

Đảm bảo tài khoản tạo refresh token có quyền Editor trên folder cha và cả bốn folder v1. Kiểm tra lại folder ID trong `.env`.

### Cổng 3000 vẫn trả API cũ

Dừng tiến trình Node cũ bằng `Ctrl+C`, sau đó chạy lại:

```powershell
npm start
```

`JSON_BODY_LIMIT` chỉ áp dụng cho request JSON (mặc định `100mb`). Upload file phải dùng
`multipart/form-data` qua các endpoint `/api/v1/.../upload`; cách này stream trực tiếp lên
Google Drive và vẫn hỗ trợ tối đa 2 GiB cho mỗi file. Không chuyển ảnh lớn thành base64 JSON.

`vercel.json` đã bật `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` cho giới hạn thử nghiệm 20 MiB của
Vercel. Tùy chọn này cần Node.js Functions với Fluid Compute và gói Performance 4 GB; nó không
nâng giới hạn lên 2 GiB. File lớn hơn nên gửi thẳng tới domain media/Render.

### Upload trả 413

File đã vượt 2 GiB hoặc vượt giới hạn của nền tảng triển khai/proxy/serverless. Cả API key thường và API key quản trị đều có giới hạn ứng dụng 2 GiB mỗi file.

Ảnh JPEG 11,45 MiB như ảnh độ phân giải cao vẫn nằm trong giới hạn ứng dụng. Nếu ảnh này vẫn bị
413 trên domain production, hãy redeploy phiên bản mới và kiểm tra proxy/Render; nếu request gửi
dạng JSON thì đổi sang `multipart/form-data`.

### Trình duyệt báo lỗi CORS

Thêm origin frontend vào `CORS_ORIGINS`, phân tách nhiều origin bằng dấu phẩy và restart server.

### Tải lên báo lỗi nhưng tệp đã có trên Drive

Nếu API báo lỗi ghi thông tin nhưng trả về `fileId` và `fileName`, tệp đã được lưu trên Drive. Hãy kiểm tra trước khi tải lại để tránh tạo bản sao.

## Tài liệu

- [Đặc tả API đầy đủ](API_V1.md)
- API console: `/docs`
- API index: `/api`

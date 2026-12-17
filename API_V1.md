# Google Drive Storage API v1

API cung cấp upload, đọc metadata, liệt kê, stream, download và xóa file trên Google Drive. Dữ liệu được chia thành bốn nhóm cố định: minh chứng, avatar, file dùng chung và file dành riêng cho web.

Phiên bản tài liệu này mô tả API có hỗ trợ cây thư mục con, upload theo `folderId` hoặc đường dẫn và liệt kê file đệ quy trong từng nhóm.

Base URL khi chạy local:

```text
http://media.khanhduy.id.vn
```

Trang kiểm thử tương tác:

```text
http://media.khanhduy.id.vn/docs
```

## Bắt đầu nhanh

Kiểm tra kết nối bằng API key trong header:

```bash
curl "http://localhost:3000/api/health" \
  -H "X-API-Key: YOUR_API_KEY"
```

Upload một tệp minh chứng:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

Lấy toàn bộ metadata minh chứng:

```bash
curl "http://localhost:3000/api/v1/get/minhchung/all" \
  -H "X-API-Key: YOUR_API_KEY"
```

## Xác thực

Mọi endpoint `/api` và `/api/*` đều yêu cầu API key. Có hai cách truyền khóa.

### Header được khuyến nghị

```http
X-API-Key: YOUR_API_KEY
```

Header tránh để khóa xuất hiện trong URL, lịch sử trình duyệt và access log.

### Query string

```text
?apikey=YOUR_API_KEY
```

Ví dụ:

```bash
curl "http://localhost:3000/api/health?apikey=YOUR_API_KEY"
```

Server chấp nhận khóa thường từ `api_key` và, nếu được cấu hình, khóa quản trị từ `api_key_admin`. Cả hai loại khóa đều được upload tối đa 2 GiB cho mỗi file; khóa quản trị không bị giới hạn bởi rate limiter của ứng dụng.

Nếu thiếu hoặc sai khóa:

```http
HTTP/1.1 401 Unauthorized
Content-Type: application/json
```

```json
{
  "success": false,
  "error": "Yêu cầu apikey hoặc header X-API-Key hợp lệ."
}
```

`streamUrl` là link công khai theo ID riêng của file và không chứa API key. `downloadUrl` cũng không nhúng key nhưng endpoint download vẫn yêu cầu xác thực bằng header hoặc query.

## Nhóm lưu trữ

| Nhóm | Tên dùng trong URL | Loại file | Google Drive folder mặc định |
|---|---|---|---|
| Minh chứng | `minhchung` | Mọi loại file | `1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB` |
| Avatar | `avatar` | JPEG, PNG, WEBP | `1VtnJCi_nQJyuGmHz6suLIw8bvOUGP_CR` |
| File dùng chung | `file` | Mọi loại file | `1tQy-fTHuBPS2sFWbo6yF606IrqHeI_Rl` |
| File web | `web` | Mọi loại file | `1fMZSPwlNoQ_Dwovfok1l-HPsI7HjPC8Q` |

Mỗi nhóm v1 là một cây thư mục độc lập. API chỉ thao tác với file và folder nằm trong cây của đúng nhóm; ID thuộc nhóm khác hoặc file đã nằm trong thùng rác sẽ không được trả về.

Nhóm minh chứng, file dùng chung và file web không dùng whitelist phần mở rộng. Một số định dạng thường dùng:

- Video: MP4, MOV, AVI, MKV, WEBM.
- Ảnh: JPG, JPEG, PNG, WEBP, GIF, SVG và các định dạng khác.
- Tài liệu: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, TXT, CSV.
- Tệp nén và dữ liệu: ZIP, RAR, 7Z, JSON, XML và các định dạng khác.

MIME type của các nhóm này được lấy từ phần `multipart/form-data` do client gửi. Riêng avatar vẫn kiểm tra chữ ký nội dung và chỉ chấp nhận JPEG, PNG hoặc WEBP hợp lệ.

## Quy ước upload

Upload sử dụng `multipart/form-data`. Các tên trường file được hỗ trợ:

`JSON_BODY_LIMIT` (mặc định `100mb`) chỉ áp dụng cho request JSON như tạo folder. Không gửi
file lớn dưới dạng base64 JSON; hãy dùng multipart để upload được stream trực tiếp lên Drive.

Khi deploy trên Vercel, `vercel.json` bật tùy chọn thử nghiệm 20 MiB. Tùy chọn này cần Node.js
Functions, Fluid Compute và gói Performance 4 GB; giới hạn 2 GiB chỉ áp dụng khi request đi
trực tiếp tới máy chủ media, không đi qua Vercel Function.

### Endpoint tương thích cho frontend cũ

`POST /api/media-storage?group=file&folder=website%2Fcontent` là alias của endpoint upload v1.
Giá trị `group` có thể là `minhchung`, `avatar`, `file` hoặc `web`; file gửi trong trường
`file`. Với file lớn, gọi trực tiếp domain media thay vì gửi multipart qua Vercel Function.

- `file`
- `image`
- `anh`
- `ảnh`
- `avatar`

Mỗi request chỉ được gửi một file. Tên file không được rỗng, không được là `.` hoặc `..`, và không được chứa `/`, `\` hoặc ký tự điều khiển.

| Loại API key | Dung lượng tối đa mỗi file | Rate limit |
|---|---:|---:|
| `api_key` | 2 GiB | 120 request/phút/IP |
| `api_key_admin` | 2 GiB | Không giới hạn bởi rate limiter của ứng dụng |

Upload v1 truyền streaming trực tiếp từ request sang Google Drive. Server không giữ toàn bộ file trong RAM. Buffer mặc định là 1 MiB và có thể cấu hình trong khoảng 64 KiB đến 8 MiB.

Nếu tên đã có trong thư mục đích, API giữ nguyên tệp cũ và chọn số nhỏ nhất còn trống, ví dụ `ảnh.jpg`, `ảnh (1).jpg`, `ảnh (2).jpg`. Trường `fileName` trả về tên thực tế đã lưu.

## Cấu trúc metadata v1

Upload thành công, lấy metadata theo ID và mỗi phần tử của API lấy toàn bộ đều sử dụng các trường sau.

| Trường | Kiểu | Ý nghĩa |
|---|---|---|
| `success` | boolean | Trạng thái request; chỉ xuất hiện ở phản hồi cấp cao |
| `id` | string | Google Drive file ID |
| `fileId` | string | Alias của `id` |
| `name` | string | Tên file trên Drive |
| `fileName` | string | Alias của `name` |
| `storage` | string | Khóa nhóm: `minhchung`, `avatar`, `file` hoặc `web` |
| `storageName` | string | Tên hiển thị của nhóm lưu trữ |
| `storageFolderId` | string | ID folder gốc của nhóm |
| `folderId` | string | ID folder thực tế đang chứa file |
| `folderName` | string | Tên folder thực tế đang chứa file |
| `folderPath` | string | Đường dẫn tương đối trong nhóm, ví dụ `/2026/hoc-ky-1` |
| `storagePath` | string | Đường dẫn gồm tên nhóm, ví dụ `/minhchung/2026/hoc-ky-1` |
| `folderUrl` | string | URL mở folder thực tế trên Google Drive |
| `mimeType` | string | MIME type của file |
| `size` | string hoặc null | Kích thước byte do Google Drive trả về |
| `sizeBytes` | string hoặc null | Alias rõ nghĩa của `size` |
| `sizeText` | string hoặc null | Dung lượng đã định dạng, ví dụ `1.25 MB` |
| `width` | number hoặc null | Chiều rộng ảnh theo pixel |
| `height` | number hoặc null | Chiều cao ảnh theo pixel |
| `aspectRatio` | string hoặc null | Tỉ lệ rút gọn, ví dụ `16:9` |
| `aspectRatioValue` | number hoặc null | Giá trị `width / height`, làm tròn bốn chữ số |
| `ai` | boolean hoặc null | `true` khi phát hiện dấu hiệu AI; `false` khi đã quét nhưng không phát hiện; `null` khi chưa kiểm tra |
| `aiKnown` | boolean | Cho biết giá trị `ai` đã được kiểm tra hay chưa |
| `aiStatus` | string | `indicated`, `not_detected`, `not_checked` hoặc `not_applicable` |
| `aiSource` | string hoặc null | Nguồn dấu hiệu: `C2PA`, `C2PA/IPTC`, `metadata`, `software` |
| `aiEvidence` | string hoặc null | Chuỗi metadata đã phát hiện |
| `streamId` | string | ID duy nhất dùng trong URL stream công khai |
| `streamUrl` | string | URL stream công khai, không chứa API key |
| `downloadUrl` | string | URL download không nhúng key; request vẫn phải xác thực |
| `createdTime` | string hoặc null | Thời điểm tạo theo ISO 8601 |
| `modifiedTime` | string hoặc null | Thời điểm cập nhật theo ISO 8601 |
| `cre` | string | Giá trị credit `KZI` |
| `credit` | string | Giá trị credit `KZI` |

`width`, `height` và tỉ lệ có thể là `null` đối với file không phải ảnh hoặc khi Google Drive chưa hoàn tất xử lý metadata ảnh.

Trường `ai` chỉ phát hiện khai báo C2PA/IPTC/XMP hoặc tên phần mềm AI trong metadata. `ai: false`
không chứng minh chắc chắn ảnh không qua AI nếu metadata đã bị xóa.

Ví dụ metadata:

```json
{
  "success": true,
  "id": "1AbCdEfGhIjKlMn",
  "fileId": "1AbCdEfGhIjKlMn",
  "name": "minh-chung.png",
  "fileName": "minh-chung.png",
  "storage": "minhchung",
  "storageName": "Minh chứng",
  "storageFolderId": "1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB",
  "folderId": "1FolderAbCdEfGhIj",
  "folderName": "hoc-ky-1",
  "folderPath": "/2026/hoc-ky-1",
  "storagePath": "/minhchung/2026/hoc-ky-1",
  "folderUrl": "https://drive.google.com/drive/folders/1FolderAbCdEfGhIj",
  "mimeType": "image/png",
  "size": "245760",
  "sizeBytes": "245760",
  "sizeText": "240 KB",
  "width": 1920,
  "height": 1080,
  "aspectRatio": "16:9",
  "aspectRatioValue": 1.7778,
  "streamId": "1AbCdEfGhIjKlMn",
  "streamUrl": "http://localhost:3000/api/v1/minhchung/stream/1AbCdEfGhIjKlMn",
  "downloadUrl": "http://localhost:3000/api/v1/minhchung/download?id=1AbCdEfGhIjKlMn",
  "createdTime": "2026-12-01T08:30:00.000Z",
  "modifiedTime": "2026-12-01T08:30:00.000Z",
  "cre": "KZI",
  "credit": "KZI"
}
```

# Endpoint API v1

## Tạo thư mục

| Nhóm | Method | Endpoint khuyến nghị |
|---|---|---|
| Minh chứng | POST | `/api/v1/minhchung/create?folder=PATH` |
| Avatar | POST | `/api/v1/avatar/create?folder=PATH` |
| File dùng chung | POST | `/api/v1/file/create?folder=PATH` |
| File web | POST | `/api/v1/web/create?folder=PATH` |

`folder` là đường dẫn tương đối tính từ folder gốc của nhóm. API hỗ trợ nhiều cấp và tự tạo các cấp chưa tồn tại.

Quy tắc đường dẫn:

- Tối đa 20 cấp thư mục.
- Dấu `/` phân tách các cấp, ví dụ `2026/hoc-ky-1`.
- Không chấp nhận tên rỗng, `.`, `..`, dấu `\` hoặc ký tự điều khiển.
- Tên `api` ở cấp đầu tiên được dành riêng.
- Nếu một file đã dùng cùng tên tại vị trí cần tạo folder, API trả `409 Conflict`.

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/create?folder=2026/hoc-ky-1" \
  -H "X-API-Key: YOUR_API_KEY"
```

Có thể gửi đường dẫn bằng JSON thay cho query:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/create" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"folder":"2026/hoc-ky-1"}'
```

Alias tương thích với cú pháp `folder=` trong path cũng được hỗ trợ:

```text
POST /api/v1/minhchung/create/folder=2026%2Fhoc-ky-1
```

Nên dùng query hoặc JSON vì dễ mã hóa dấu cách, dấu `/` và tiếng Việt chính xác hơn.

Phản hồi:

```json
{
  "success": true,
  "id": "1FolderAbCdEfGhIj",
  "folderId": "1FolderAbCdEfGhIj",
  "folderName": "hoc-ky-1",
  "folderPath": "/2026/hoc-ky-1",
  "storagePath": "/minhchung/2026/hoc-ky-1",
  "storage": "minhchung",
  "storageName": "Minh chứng",
  "storageFolderId": "1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB",
  "folderUrl": "https://drive.google.com/drive/folders/1FolderAbCdEfGhIj"
}
```

Nếu đường dẫn đã tồn tại, API trả lại cùng `folderId`; không tạo folder trùng tên.

Hiện API chưa có endpoint xóa hoặc đổi tên folder. Có thể quản lý folder trực tiếp trên Google Drive; file đã nằm trong folder bị chuyển ra ngoài cây nhóm sẽ không còn được API v1 chấp nhận.

## Upload file

### Danh sách endpoint

| Nhóm | Method | Endpoint |
|---|---|---|
| Minh chứng | POST | `/api/v1/minhchung/upload` |
| Avatar | POST | `/api/v1/minhchung/avatar` |
| Avatar alias | POST | `/api/v1/avatar/upload` |
| File dùng chung | POST | `/api/v1/file/upload` |
| File web | POST | `/api/v1/web/upload` |

### Request

```http
POST /api/v1/minhchung/upload HTTP/1.1
Host: localhost:3000
X-API-Key: YOUR_API_KEY
Content-Type: multipart/form-data; boundary=...
```

Body gồm một file trong một trong các trường upload đã nêu ở phần quy ước.

### Upload ảnh minh chứng kèm MSSV

Khi upload ảnh minh chứng, frontend phải gửi thêm một multipart field có tên `MSSV`.
Server sẽ chèn MSSV vào chính giữa ảnh bằng watermark. Nên thêm field `MSSV` trước field `file` trong `FormData`.

```js
async function uploadMinhChungImage({ file, mssv, folderId, apiKey }) {
  if (!(file instanceof File) || !file.type.startsWith("image/")) {
    throw new Error("Vui lòng chọn file ảnh");
  }
  if (!String(mssv).trim()) {
    throw new Error("MSSV không được để trống");
  }

  const form = new FormData();
  form.append("MSSV", String(mssv).trim());
  form.append("file", file, file.name);

  const query = folderId
    ? `?folderId=${encodeURIComponent(folderId)}`
    : "";
  const response = await fetch(
    `https://your-api.example.com/api/v1/minhchung/upload${query}`,
    {
      method: "POST",
      headers: { "X-API-Key": apiKey },
      body: form
    }
  );

  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Upload thất bại");
  return result;
}

const result = await uploadMinhChungImage({
  file: document.querySelector("#evidence-file").files[0],
  mssv: "22123456",
  folderId: "GOOGLE_DRIVE_FOLDER_ID",
  apiKey: "YOUR_API_KEY"
});
console.log(result.streamUrl);
```

Lưu ý:

- Chỉ dùng endpoint `/api/v1/minhchung/upload` cho ảnh minh chứng.
- Không tự đặt header `Content-Type`; trình duyệt phải tự tạo boundary cho `FormData`.
- Trường MSSV có thể gửi là `MSSV` hoặc `mssv`, giá trị tối đa 100 ký tự.
- Nếu ảnh không có MSSV, server trả `400` với thông báo yêu cầu MSSV.
- Ảnh được lưu trên Drive là ảnh đã chèn MSSV; các file PDF hoặc file không phải ảnh không bị chèn watermark.

Để upload vào thư mục con, thêm một trong hai query parameter:

| Query | Mô tả |
|---|---|
| `folderId` | ID folder nhận được từ API tạo thư mục |
| `folder` | Đường dẫn folder đã tồn tại, ví dụ `2026/hoc-ky-1` |

Nếu truyền đồng thời `folderId` và `folder`, cả hai phải trỏ đến cùng một thư mục. Nếu không truyền, file được upload vào folder gốc của nhóm.

Server xác minh `folderId` thuộc cây thư mục của đúng nhóm trước khi upload. Không thể dùng `folderId` của nhóm khác hoặc một folder Drive nằm ngoài vùng quản lý.

### cURL

```bash
curl -X POST "http://localhost:3000/api/v1/file/upload" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@bao-cao.pdf"
```

Upload vào folder theo ID:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload?folderId=GOOGLE_DRIVE_FOLDER_ID" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

Upload vào folder theo đường dẫn:

```bash
curl -X POST "http://localhost:3000/api/v1/minhchung/upload?folder=2026%2Fhoc-ky-1" \
  -H "X-API-Key: YOUR_API_KEY" \
  -F "file=@minh-chung.pdf"
```

### JavaScript

```js
const form = new FormData();
form.append("file", fileInput.files[0]);

const folderId = "GOOGLE_DRIVE_FOLDER_ID";
const response = await fetch(
  `http://localhost:3000/api/v1/file/upload?folderId=${encodeURIComponent(folderId)}`,
  {
  method: "POST",
  headers: {
    "X-API-Key": "YOUR_API_KEY"
  },
  body: form
  }
);

const result = await response.json();
if (!response.ok) throw new Error(result.error);
console.log(result);
```

Ví dụ JavaScript tạo folder rồi upload:

```js
const API_BASE = "http://localhost:3000";
const headers = {
  "X-API-Key": "YOUR_API_KEY",
  "Content-Type": "application/json"
};

const folderResponse = await fetch(`${API_BASE}/api/v1/web/create`, {
  method: "POST",
  headers,
  body: JSON.stringify({ folder: "assets/videos" })
});
const folder = await folderResponse.json();
if (!folderResponse.ok) throw new Error(folder.error);

const form = new FormData();
form.append("file", fileInput.files[0]);

const uploadResponse = await fetch(
  `${API_BASE}/api/v1/web/upload?folderId=${encodeURIComponent(folder.folderId)}`,
  {
    method: "POST",
    headers: { "X-API-Key": "YOUR_API_KEY" },
    body: form
  }
);
const uploaded = await uploadResponse.json();
if (!uploadResponse.ok) throw new Error(uploaded.error);
```

Không tự đặt header `Content-Type` khi gửi `FormData` trong trình duyệt; trình duyệt sẽ tự thêm boundary chính xác.

### Phản hồi thành công rút gọn

```http
HTTP/1.1 201 Created
Server-Timing: upload;dur=3277
Content-Type: application/json
```

```json
{
  "success": true,
  "upload": {
    "mode": "stream",
    "durationMs": 3277,
    "averageMbps": 12.4,
    "bufferBytes": 1048576
  },
  "id": "1AbCdEfGhIjKlMn",
  "name": "bao-cao.pdf",
  "folderName": "Tệp",
  "mimeType": "application/pdf",
  "sizeBytes": "1048576"
}
```

`durationMs` đo từ lúc endpoint bắt đầu nhận multipart đến khi Google Drive hoàn tất upload. `averageMbps` là tốc độ trung bình tính từ kích thước file và thời gian này.

## Lấy metadata theo ID

### Danh sách endpoint

| Nhóm | Method | Endpoint |
|---|---|---|
| Minh chứng | GET | `/api/v1/minhchung/get?id=FILE_ID` |
| Avatar | GET | `/api/v1/avatar/get?id=FILE_ID` |
| File dùng chung | GET | `/api/v1/file/get?id=FILE_ID` |
| File web | GET | `/api/v1/web/get?id=FILE_ID` |

### Query parameter

| Tên | Bắt buộc | Mô tả |
|---|---|---|
| `id` | Có | Google Drive file ID; chỉ nhận chữ, số, `_`, `-` và tối thiểu 10 ký tự |
| `apikey` | Không nếu dùng header | API key |

### Ví dụ

```bash
curl "http://localhost:3000/api/v1/avatar/get?id=GOOGLE_DRIVE_FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY"
```

Phản hồi `200 OK` chứa `success: true` và toàn bộ cấu trúc metadata v1. Header `Cache-Control: private, no-store` ngăn cache metadata nhạy cảm.

## Lấy toàn bộ metadata trong một nhóm

### Danh sách endpoint

| Nhóm | Method | Endpoint |
|---|---|---|
| Minh chứng | GET | `/api/v1/get/minhchung/all` |
| Avatar | GET | `/api/v1/get/avatar/all` |
| File dùng chung | GET | `/api/v1/get/file/all` |
| File web | GET | `/api/v1/get/web/all` |

API tự đọc toàn bộ các trang kết quả từ Google Drive. `items` được sắp xếp theo `createdTime` mới nhất trước.

Avatar chỉ trả JPEG, PNG, WEBP. Nhóm minh chứng, file và web trả mọi loại file, nhưng không trả folder.

API quét đệ quy folder gốc và toàn bộ folder con, tối đa 20 cấp. Mỗi item trả đúng `folderId`, `folderPath` và `storagePath` của vị trí đang chứa file.

### Ví dụ

```bash
curl "http://localhost:3000/api/v1/get/web/all" \
  -H "X-API-Key: YOUR_API_KEY"
```

### Phản hồi thành công rút gọn

```json
{
  "success": true,
      "storageFolderId": "1fMZSPwlNoQ_Dwovfok1l-HPsI7HjPC8Q",
      "folderId": "1WebFolderAbCdEf",
  "folderName": "Web",
  "count": 2,
  "items": [
    {
      "id": "1AbCdEfGhIjKlMn",
      "name": "app.js",
      "folderId": "1WebFolderAbCdEf",
      "folderName": "assets",
      "folderPath": "/assets",
      "storagePath": "/web/assets",
      "mimeType": "text/javascript",
      "sizeBytes": "4096",
      "streamId": "1AbCdEfGhIjKlMn",
      "streamUrl": "http://localhost:3000/api/v1/web/stream/1AbCdEfGhIjKlMn",
      "downloadUrl": "http://localhost:3000/api/v1/web/download?id=1AbCdEfGhIjKlMn"
    }
  ]
}
```

Khi folder trống, API vẫn trả `200 OK`, `count: 0` và `items: []`.

## Stream file

| Nhóm | Method | Endpoint công khai |
|---|---|---|
| Minh chứng | GET | `/api/v1/minhchung/stream/FILE_ID` |
| Avatar | GET | `/api/v1/avatar/stream/FILE_ID` |
| File dùng chung | GET | `/api/v1/file/stream/FILE_ID` |
| File web | GET | `/api/v1/web/stream/FILE_ID` |

Các endpoint trên không yêu cầu `apikey`. ID Google Drive đủ dài và khó đoán, hoạt động như mã chia sẻ của file. Bất kỳ ai có URL đều có thể xem nội dung, vì vậy chỉ chia sẻ URL cho đúng đối tượng.

Endpoint cũ `/api/v1/{group}/stream?id=FILE_ID` vẫn được giữ để tương thích và vẫn yêu cầu API key.

Stream hỗ trợ HTTP byte-range để tua video, resume audio và đọc từng phần của file lớn:

```http
Range: bytes=1048576-2097151
```

Phản hồi thành công cho một đoạn dữ liệu:

```http
HTTP/1.1 206 Partial Content
Accept-Ranges: bytes
Content-Range: bytes 1048576-2097151/FILE_SIZE
Content-Length: 1048576
Content-Type: video/mp4
```

Range không hợp lệ hoặc bắt đầu sau cuối file trả `416 Range Not Satisfiable` và `Content-Range: bytes */FILE_SIZE`. Request `HEAD` trả MIME type, `Accept-Ranges` và tổng `Content-Length` mà không tải nội dung file.

Endpoint trả dữ liệu nhị phân với MIME type gốc và:

```http
Content-Disposition: inline
Cache-Control: private, no-store
X-Content-Type-Options: nosniff
```

Ví dụ hiển thị ảnh:

```html
<img
  src="http://localhost:3000/api/v1/avatar/stream/FILE_ID"
  alt="Avatar"
>
```

Ví dụ phát và tua video:

```html
<video
  src="https://media.example.com/api/v1/web/stream/FILE_ID"
  controls
  preload="metadata"
  width="800"
></video>
```

Trình duyệt tự gửi các request `Range` khi người xem kéo thanh thời gian; frontend không cần tự chia file thành chunk.

Để thu hồi link stream, chuyển file vào thùng rác hoặc di chuyển file ra ngoài cây thư mục của nhóm. API hiện không tạo token stream có thời hạn riêng.

## Download file

| Nhóm | Method | Endpoint |
|---|---|---|
| Minh chứng | GET | `/api/v1/minhchung/download?id=FILE_ID` |
| Avatar | GET | `/api/v1/avatar/download?id=FILE_ID` |
| File dùng chung | GET | `/api/v1/file/download?id=FILE_ID` |
| File web | GET | `/api/v1/web/download?id=FILE_ID` |

Download sử dụng cùng dữ liệu với stream nhưng trả `Content-Disposition: attachment` để trình duyệt tải file.

```bash
curl -L "http://localhost:3000/api/v1/file/download?id=FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY" \
  --output downloaded-file
```

## Xóa file

| Nhóm | Method | Endpoint |
|---|---|---|
| Minh chứng | DELETE | `/api/v1/minhchung/delete?id=FILE_ID` |
| Avatar | DELETE | `/api/v1/avatar/delete?id=FILE_ID` |
| File dùng chung | DELETE | `/api/v1/file/delete?id=FILE_ID` |
| File web | DELETE | `/api/v1/web/delete?id=FILE_ID` |

API chuyển file vào thùng rác Google Drive, không xóa vĩnh viễn. Metadata PostgreSQL tương ứng được đánh dấu thời điểm xóa.

`streamUrl` và `downloadUrl` trong phản hồi xóa là metadata được chụp trước khi xóa và sẽ không còn truy cập được khi file đang nằm trong thùng rác.

```bash
curl -X DELETE "http://localhost:3000/api/v1/web/delete?id=FILE_ID" \
  -H "X-API-Key: YOUR_API_KEY"
```

Phản hồi rút gọn:

```json
{
  "success": true,
  "deleted": true,
  "message": "Đã chuyển app.js vào thùng rác",
  "id": "1AbCdEfGhIjKlMn",
  "name": "app.js",
  "folderName": "Web",
  "sizeBytes": "4096",
  "createdTime": "2026-12-01T08:30:00.000Z",
  "cre": "KZI"
}
```

# Endpoint hệ thống

## Danh sách API

```http
GET /api
```

Trả tên dịch vụ, tên thư mục gốc và danh sách endpoint chính. Endpoint này cũng yêu cầu API key.

## Kiểm tra kết nối

```http
GET /api/health
```

Phản hồi:

```json
{
  "success": true,
  "folderName": "KZII",
  "folderId": "GOOGLE_DRIVE_ROOT_ID"
}
```

Health check xác nhận ứng dụng đã kết nối PostgreSQL, Google OAuth và thư mục Drive được quản lý.

# Endpoint tương thích cũ

Các endpoint sau quản lý cây thư mục bên trong root `KZII`. Chúng được giữ để tương thích với client cũ. Tích hợp mới nên dùng API v1 khi file thuộc một trong bốn nhóm cố định.

## Quản lý folder

### Tạo hoặc lấy folder

```http
POST /api/folders
Content-Type: application/json
```

```json
{
  "folder": "documents/2026"
}
```

Server tự tạo các cấp còn thiếu. Độ sâu tối đa là 20. Tên `api` ở cấp đầu tiên được dành riêng.

### Liệt kê folder trực tiếp

```http
GET /api/folders?folder=documents
```

Nếu bỏ `folder`, API liệt kê folder trực tiếp dưới root `KZII`.

### Liệt kê toàn bộ cây folder

```http
GET /api/folders?all=true
```

Phản hồi là một mảng:

```json
[
  {
    "id": "GOOGLE_DRIVE_FOLDER_ID",
    "name": "2026",
    "path": "/documents/2026"
  }
]
```

## Upload vào cây thư mục

```http
POST /api/upload
Content-Type: multipart/form-data
```

| Trường | Bắt buộc | Mô tả |
|---|---|---|
| `file` hoặc `image` | Có | File cần upload |
| `folder` | Không | Đường dẫn dưới root, ví dụ `documents/2026` |

Endpoint tự tạo folder còn thiếu và tự đổi tên tệp trùng. Xem tên đã lưu trong `fileName`. Endpoint cũ sử dụng bộ nhớ đệm toàn file. API v1 phù hợp hơn với file lớn.

## Gallery ảnh

```http
GET /api/gallery?folder=avatars
GET /api/gallery?all=true
```

Chỉ trả JPEG, PNG và WEBP. `all=true` quét đệ quy toàn bộ root `KZII` và sắp xếp mới nhất trước.

## File và ảnh theo ID

| Method | Endpoint | Chức năng |
|---|---|---|
| GET | `/api/files/:id/info` | Metadata mọi loại file |
| GET | `/api/files/:id` | Stream mọi loại file |
| GET | `/api/images/:id/info` | Metadata ảnh |
| GET | `/api/images/:id` | Stream ảnh |
| GET | `/api/download/:id` | Download file |
| DELETE | `/api/files/:id` | Chuyển file vào thùng rác |
| DELETE | `/api/images/:id` | Chuyển ảnh vào thùng rác |

Các endpoint này chỉ chấp nhận ID thuộc cây thư mục `KZII`.

# Mã trạng thái và lỗi

Lỗi JSON có cấu trúc chung:

```json
{
  "success": false,
  "error": "Mô tả lỗi"
}
```

| HTTP status | Ý nghĩa thường gặp |
|---:|---|
| `200 OK` | GET, DELETE hoặc thao tác folder thành công |
| `201 Created` | Upload thành công |
| `204 No Content` | CORS preflight thành công |
| `400 Bad Request` | Thiếu ID/file, multipart lỗi, tên hoặc folder không hợp lệ |
| `401 Unauthorized` | Thiếu hoặc sai API key |
| `403 Forbidden` | Origin CORS không được phép hoặc file không thuộc vùng quản lý |
| `404 Not Found` | Không tìm thấy file/folder, file đã trong thùng rác hoặc sai nhóm v1 |
| `409 Conflict` | Xung đột khi tạo hoặc tìm thư mục |
| `413 Content Too Large` | File vượt 2 GiB |
| `415 Unsupported Media Type` | Avatar không phải JPEG, PNG hoặc WEBP hợp lệ |
| `429 Too Many Requests` | Vượt 120 request/phút/IP với API key thường |
| `500 Internal Server Error` | Lỗi PostgreSQL, Google Drive hoặc máy chủ |

Ví dụ xử lý lỗi JavaScript:

```js
const response = await fetch(url, options);
const contentType = response.headers.get("content-type") || "";
const body = contentType.includes("application/json")
  ? await response.json()
  : await response.blob();

if (!response.ok) {
  throw new Error(body.error || `HTTP ${response.status}`);
}
```

# Rate limit và header phản hồi

API key thường được giới hạn 120 request trong mỗi cửa sổ 60 giây theo IP. Các header sau cho biết trạng thái giới hạn:

```http
RateLimit-Limit: 120
RateLimit-Remaining: 119
RateLimit-Reset: 1796137200
```

Khi vượt giới hạn:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
```

Khóa quản trị trả:

```http
RateLimit-Limit: unlimited
RateLimit-Remaining: unlimited
```

# CORS

Mặc định `CORS_ORIGINS=*`, cho phép gọi từ các origin trình duyệt. Production nên đặt danh sách domain cụ thể, phân tách bằng dấu phẩy:

```dotenv
CORS_ORIGINS=https://app.example.com,https://admin.example.com
```

Các method được phép:

```text
GET, POST, DELETE, OPTIONS
```

Các request header được phép:

```text
Content-Type, X-API-Key, Range
```

Các header phục vụ stream/range được expose qua CORS gồm `Accept-Ranges`, `Content-Range`, `Content-Length`, `Content-Type` và `Content-Disposition`.

# Ví dụ client JavaScript hoàn chỉnh

```js
const API_BASE = "http://localhost:3000";
const API_KEY = "YOUR_API_KEY";

async function apiJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "X-API-Key": API_KEY,
      ...options.headers
    }
  });

  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

export async function uploadWebFile(file) {
  const form = new FormData();
  form.append("file", file);
  return apiJson("/api/v1/web/upload", {
    method: "POST",
    body: form
  });
}

export function getAllWebFiles() {
  return apiJson("/api/v1/get/web/all");
}

export function getWebFile(fileId) {
  return apiJson(`/api/v1/web/get?id=${encodeURIComponent(fileId)}`);
}

export function deleteWebFile(fileId) {
  return apiJson(`/api/v1/web/delete?id=${encodeURIComponent(fileId)}`, {
    method: "DELETE"
  });
}
```

# Cấu hình môi trường

```dotenv
PORT=3000
HOST=0.0.0.0
PUBLIC_BASE_URL=https://media.example.com

api_key=YOUR_NORMAL_API_KEY
api_key_admin=YOUR_ADMIN_API_KEY

GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=YOUR_GOOGLE_CLIENT_SECRET
GOOGLE_REFRESH_TOKEN=YOUR_GOOGLE_REFRESH_TOKEN
GOOGLE_REDIRECT_URI=https://developers.google.com/oauthplayground

GOOGLE_FOLDER_ID=1xoLHu5ggrjg-uIMp_1MnNOIETM1IDjUs
GOOGLE_MINHCHUNG_FOLDER_ID=1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB
GOOGLE_AVATAR_FOLDER_ID=1VtnJCi_nQJyuGmHz6suLIw8bvOUGP_CR
GOOGLE_FILE_FOLDER_ID=1tQy-fTHuBPS2sFWbo6yF606IrqHeI_Rl
GOOGLE_WEB_FOLDER_ID=1fMZSPwlNoQ_Dwovfok1l-HPsI7HjPC8Q

DATABASE_URL=postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require
CORS_ORIGINS=https://app.example.com,https://admin.example.com
UPLOAD_STREAM_BUFFER_BYTES=1048576
JSON_BODY_LIMIT=100mb
```

`PUBLIC_BASE_URL` được dùng để tạo `streamUrl` và `downloadUrl`. Production nên đặt đúng domain HTTPS công khai.

Tài khoản Google OAuth phải có quyền đọc và ghi vào thư mục cha, root `KZII` và cả bốn folder v1. Khi khởi động, server kiểm tra quyền ghi của thư mục cha và bốn folder v1, sau đó tìm hoặc tạo root `KZII`.

Không commit file `.env` hoặc API key vào Git.

# Chạy và triển khai

Chạy local:

```powershell
npm install
npm start
```

Chạy chế độ tự khởi động lại khi sửa mã:

```powershell
npm run dev
```

Sau khi thay đổi mã nguồn hoặc biến môi trường, phải restart tiến trình Node đang chạy. Nếu cổng `3000` vẫn trả cấu trúc cũ, hãy dừng tiến trình cũ bằng `Ctrl+C` trước khi chạy lại.

Với Render/Vercel, cấu hình các biến môi trường cho Production rồi redeploy dịch vụ. Giới hạn request body của nền tảng triển khai hoặc proxy có thể thấp hơn giới hạn 2 GiB của ứng dụng; cần kiểm tra giới hạn gói triển khai trước khi dùng file lớn.

# Tham chiếu endpoint nhanh

| Method | Endpoint | Chức năng |
|---|---|---|
| POST | `/api/v1/minhchung/create?folder=...` | Tạo thư mục minh chứng |
| POST | `/api/v1/minhchung/upload` | Upload minh chứng |
| GET | `/api/v1/minhchung/get?id=...` | Metadata một minh chứng |
| GET | `/api/v1/get/minhchung/all` | Tất cả minh chứng |
| GET | `/api/v1/minhchung/stream/:id` | Stream minh chứng công khai |
| GET | `/api/v1/minhchung/download?id=...` | Download minh chứng |
| DELETE | `/api/v1/minhchung/delete?id=...` | Xóa minh chứng |
| POST | `/api/v1/avatar/create?folder=...` | Tạo thư mục avatar |
| POST | `/api/v1/minhchung/avatar` | Upload avatar |
| POST | `/api/v1/avatar/upload` | Upload avatar alias |
| GET | `/api/v1/avatar/get?id=...` | Metadata một avatar |
| GET | `/api/v1/get/avatar/all` | Tất cả avatar |
| GET | `/api/v1/avatar/stream/:id` | Stream avatar công khai |
| GET | `/api/v1/avatar/download?id=...` | Download avatar |
| DELETE | `/api/v1/avatar/delete?id=...` | Xóa avatar |
| POST | `/api/v1/file/create?folder=...` | Tạo thư mục file dùng chung |
| POST | `/api/v1/file/upload` | Upload file dùng chung |
| GET | `/api/v1/file/get?id=...` | Metadata một file dùng chung |
| GET | `/api/v1/get/file/all` | Tất cả file dùng chung |
| GET | `/api/v1/file/stream/:id` | Stream file dùng chung công khai |
| GET | `/api/v1/file/download?id=...` | Download file dùng chung |
| DELETE | `/api/v1/file/delete?id=...` | Xóa file dùng chung |
| POST | `/api/v1/web/create?folder=...` | Tạo thư mục file web |
| POST | `/api/v1/web/upload` | Upload file web |
| GET | `/api/v1/web/get?id=...` | Metadata một file web |
| GET | `/api/v1/get/web/all` | Tất cả file web |
| GET | `/api/v1/web/stream/:id` | Stream file web công khai |
| GET | `/api/v1/web/download?id=...` | Download file web |
| DELETE | `/api/v1/web/delete?id=...` | Xóa file web |
| GET | `/api` | Danh sách API |
| GET | `/api/health` | Kiểm tra kết nối |
| POST | `/api/folders` | Tạo folder trong root KZII |
| GET | `/api/folders` | Liệt kê folder |
| POST | `/api/upload` | Upload tương thích cũ |
| GET | `/api/gallery` | Gallery ảnh tương thích cũ |
| GET | `/api/files/:id/info` | Metadata file cũ |
| GET | `/api/files/:id` | Stream file cũ |
| GET | `/api/images/:id/info` | Metadata ảnh cũ |
| GET | `/api/images/:id` | Stream ảnh cũ |
| GET | `/api/download/:id` | Download file cũ |
| DELETE | `/api/files/:id` | Xóa file cũ |
| DELETE | `/api/images/:id` | Xóa ảnh cũ |

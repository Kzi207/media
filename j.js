const fs = require("node:fs");
const path = require("node:path");

const imagePath = process.argv[2];

if (!imagePath) {
    console.log("Cách dùng: node base64.js anh.png");
    process.exit(1);
}

if (!fs.existsSync(imagePath)) {
    console.log("Không tìm thấy ảnh!");
    process.exit(1);
}

const mimeTypes = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".avif": "image/avif"
};

const ext = path.extname(imagePath).toLowerCase();
const mime = mimeTypes[ext];

if (!mime) {
    console.log("Định dạng ảnh không hỗ trợ!");
    process.exit(1);
}

// Đọc ảnh và chuyển sang Base64
const buffer = fs.readFileSync(imagePath);
const base64 = buffer.toString("base64");

// Tạo Data URL
const result = `data:${mime};base64,${base64}`;

// Xuất ra file TXT
fs.writeFileSync("base64.txt", result, "utf8");

console.log("Chuyển đổi thành công!");
console.log("Tên ảnh:", path.basename(imagePath));
console.log("Dung lượng ảnh:", buffer.length, "bytes");
console.log("Số ký tự Base64:", base64.length);
console.log("Kết quả: base64.txt");
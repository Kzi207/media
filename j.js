const fs = require("node:fs");
const path = require("node:path");

const imagePath = process.argv[2] || "cuaa.png";

const mimeTypes = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif"
};

const ext = path.extname(imagePath).toLowerCase();
const mime = mimeTypes[ext];

if (!mime) {
    throw new Error("Định dạng ảnh không hỗ trợ");
}

const base64 = fs.readFileSync(imagePath).toString("base64");

const result = `data:${mime};base64,${base64}`;

fs.writeFileSync("base64.txt", result, "utf8");

console.log("Chuyển đổi thành công!");
console.log("Kết quả được lưu tại base64.txt");
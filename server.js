
require("dotenv").config();

const express = require("express");
const multer = require("multer");
const path = require("node:path");
const crypto = require("node:crypto");
const { google } = require("googleapis");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const app = express();

const PORT = Number(process.env.PORT || 3000);

const PARENT_ID =
    process.env.GOOGLE_FOLDER_ID ||
    "1xoLHu5ggrjg-uIMp_1MnNOIETM1IDjUs";

const ROOT_NAME = "CNCD2511016";

const BASE_URL = (
    process.env.PUBLIC_BASE_URL ||
    `http://localhost:${PORT}`
).replace(/\/+$/, "");

const FOLDER = "application/vnd.google-apps.folder";

const TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
];

const MAX_DEPTH = 20;

const FILE_FIELDS =
    "id,name,mimeType,size,parents,trashed," +
    "createdTime,modifiedTime,webViewLink";

let rootId;

// =====================================
// XÁC THỰC GOOGLE DRIVE
// =====================================

for (const key of [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REFRESH_TOKEN",
    "tk",
    "mk",
    "api_key"
]) {
    if (!process.env[key]) {
        throw new Error(`Thiếu ${key}`);
    }
}

const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI ||
    "https://developers.google.com/oauthplayground"
);

auth.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN
});

const drive = google.drive({
    version: "v3",
    auth
});

app.disable("x-powered-by");
app.set("trust proxy", "loopback");

// The browser uses HTTP Basic authentication. API clients may use X-API-Key.
const rateBuckets = new Map();
const failedAuth = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT = 120;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_FAILURE_LIMIT = 10;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map();

function sameSecret(actual, expected) {
    const left = Buffer.from(String(actual || ""));
    const right = Buffer.from(String(expected || ""));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function clientIp(req) {
    return req.ip || req.socket.remoteAddress || "unknown";
}

function consume(store, key, windowMs) {
    const now = Date.now();
    let entry = store.get(key);
    if (!entry || now >= entry.resetAt) {
        entry = { count: 0, resetAt: now + windowMs };
        store.set(key, entry);
    }
    entry.count += 1;
    return entry;
}

function cookies(req) {
    return Object.fromEntries(
        String(req.get("cookie") || "")
            .split(";")
            .map(item => item.trim().split(/=(.*)/s).slice(0, 2))
            .filter(([name]) => name)
            .map(([name, value]) => [name, decodeURIComponent(value || "")])
    );
}

function validSession(req) {
    const token = cookies(req).drive_session;
    if (!token) return false;
    const session = sessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
        sessions.delete(token);
        return false;
    }
    return true;
}

function authenticated(req) {
    if (validSession(req)) return true;
    if (sameSecret(req.get("x-api-key"), process.env.api_key)) return true;

    const header = req.get("authorization") || "";
    if (!header.startsWith("Basic ")) return false;

    try {
        const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
        const separator = decoded.indexOf(":");
        if (separator < 0) return false;
        return sameSecret(decoded.slice(0, separator), process.env.tk) &&
            sameSecret(decoded.slice(separator + 1), process.env.mk);
    } catch {
        return false;
    }
}

app.use(express.json({
    limit: "64kb"
}));

app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");

    const ip = clientIp(req);
    const rate = consume(rateBuckets, ip, RATE_WINDOW_MS);
    res.setHeader("RateLimit-Limit", String(RATE_LIMIT));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, RATE_LIMIT - rate.count)));
    res.setHeader("RateLimit-Reset", String(Math.ceil(rate.resetAt / 1000)));
    if (rate.count > RATE_LIMIT) {
        res.setHeader("Retry-After", String(Math.ceil((rate.resetAt - Date.now()) / 1000)));
        return res.status(429).json({ success: false, error: "Quá nhiều yêu cầu. Vui lòng thử lại sau." });
    }

    if (req.path === "/login.html") {
        return next();
    }

    const failures = failedAuth.get(ip);
    if (failures && Date.now() < failures.resetAt && failures.count >= AUTH_FAILURE_LIMIT) {
        res.setHeader("Retry-After", String(Math.ceil((failures.resetAt - Date.now()) / 1000)));
        return res.status(429).json({ success: false, error: "Địa chỉ này tạm thời bị khóa do xác thực sai nhiều lần." });
    }

    if (req.path === "/api/login") {
        return next();
    }

    if (!authenticated(req)) {
        if (req.method === "GET" && String(req.get("accept") || "").includes("text/html")) {
            return res.redirect(302, "/login.html");
        }
        return res.status(401).json({ success: false, error: "Yêu cầu đăng nhập hoặc API key hợp lệ." });
    }

    failedAuth.delete(ip);
    next();
});

app.post("/api/login", (req, res) => {
    const ip = clientIp(req);
    const usernameOk = sameSecret(req.body?.username, process.env.tk);
    const passwordOk = sameSecret(req.body?.password, process.env.mk);

    if (!usernameOk || !passwordOk) {
        consume(failedAuth, ip, AUTH_WINDOW_MS);
        return res.status(401).json({ success: false, error: "Sai tài khoản hoặc mật khẩu." });
    }

    failedAuth.delete(ip);
    const token = crypto.randomBytes(32).toString("base64url");
    sessions.set(token, { expiresAt: Date.now() + SESSION_TTL_MS });
    const secure = req.secure || BASE_URL.startsWith("https://");
    res.setHeader("Set-Cookie", `drive_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`);
    res.json({ success: true });
});

app.post("/api/logout", (req, res) => {
    const token = cookies(req).drive_session;
    if (token) sessions.delete(token);
    res.setHeader("Set-Cookie", "drive_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    res.json({ success: true });
});

// =====================================
// XỬ LÝ LỖI
// =====================================

function fail(status, message) {
    return Object.assign(new Error(message), {
        status,
        publicMessage: message
    });
}

// =====================================
// KIỂM TRA TÊN TỆP VÀ THƯ MỤC
// =====================================

function safeName(value) {

    if (typeof value !== "string") {
        throw fail(400, "Tên không hợp lệ");
    }

    const name = value.normalize("NFC");

    if (
        !name.trim() ||
        name === "." ||
        name === ".." ||
        /[\\/\x00-\x1f\x7f]/u.test(name)
    ) {
        throw fail(400, "Tên chứa ký tự không hợp lệ");
    }

    return name;
}

function folderParts(value = "") {

    if (typeof value !== "string") {
        throw fail(400, "folder phải là chuỗi");
    }

    const clean = value.replace(/^\/+|\/+$/g, "");

    const parts = clean
        ? clean.split("/").map(safeName)
        : [];

    if (parts.length > MAX_DEPTH) {
        throw fail(400, "Quá nhiều cấp thư mục");
    }

    if (parts[0]?.toLowerCase() === "api") {
        throw fail(400, "Tên api được dành riêng");
    }

    return parts;
}

// =====================================
// XỬ LÝ TRUY VẤN GOOGLE DRIVE
// =====================================

function quote(value) {

    return "'" +
        value
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'") +
        "'";
}

async function listAll(q) {

    const files = [];

    let pageToken;

    do {

        const { data } = await drive.files.list({
            q,
            pageToken,
            pageSize: 100,
            spaces: "drive",
            fields:
                `nextPageToken,files(${FILE_FIELDS})`
        });

        files.push(...(data.files || []));

        pageToken = data.nextPageToken;

    } while (pageToken);

    return files;
}

// =====================================
// TÌM TỆP HOẶC THƯ MỤC THEO TÊN
// =====================================

async function findChild(parentId, name) {

    const files = await listAll(

        `${quote(parentId)} in parents` +
        ` and name = ${quote(name)}` +
        " and trashed = false"
    );

    if (files.length > 1) {
        throw fail(
            409,
            "Có nhiều mục trùng tên: " + name
        );
    }

    return files[0] || null;
}

// =====================================
// CHỐNG TẠO TRÙNG THƯ MỤC
// =====================================

const locks = new Map();

async function locked(key, fn) {

    const previous =
        locks.get(key) || Promise.resolve();

    const task = previous
        .catch(() => {})
        .then(fn);

    locks.set(key, task);

    try {
        return await task;

    } finally {

        if (locks.get(key) === task) {
            locks.delete(key);
        }
    }
}

// =====================================
// TẠO HOẶC TÌM THƯ MỤC CON
// =====================================

async function childFolder(parentId, name, create) {

    return locked(
        JSON.stringify([parentId, name]),

        async () => {

            const found = await findChild(
                parentId,
                name
            );

            if (found) {

                if (found.mimeType !== FOLDER) {
                    throw fail(
                        409,
                        "Tên đã được dùng cho một tệp"
                    );
                }

                return found.id;
            }

            if (!create) {
                throw fail(
                    404,
                    "Không tìm thấy thư mục: " + name
                );
            }

            const { data } =
                await drive.files.create({

                    requestBody: {
                        name,
                        mimeType: FOLDER,
                        parents: [parentId]
                    },

                    fields: "id"
                });

            return data.id;
        }
    );
}

// =====================================
// HỖ TRỢ THƯ MỤC NHIỀU CẤP
// =====================================

async function resolveFolder(parts, create = false) {

    let id = rootId;

    for (const name of parts) {

        id = await childFolder(
            id,
            name,
            create
        );
    }

    return id;
}

// =====================================
// KIỂM TRA ĐỊNH DẠNG ẢNH
// =====================================

function detectMime(buffer) {

    if (!buffer || buffer.length < 12) {
        return null;
    }

    // JPEG
    if (
        buffer[0] === 255 &&
        buffer[1] === 216 &&
        buffer[2] === 255
    ) {
        return "image/jpeg";
    }

    // PNG
    if (
        buffer.subarray(0, 8).equals(
            Buffer.from([
                137, 80, 78, 71,
                13, 10, 26, 10
            ])
        )
    ) {
        return "image/png";
    }

    // WEBP
    if (
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
        return "image/webp";
    }

    return null;
}

// =====================================
// MULTER - HỖ TRỢ TIẾNG VIỆT
// =====================================

const upload = multer({

    defParamCharset: "utf8",

    storage: multer.memoryStorage(),

    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 5,
        parts: 6
    },

    fileFilter(req, file, cb) {

        if (!TYPES.includes(file.mimetype)) {

            return cb(
                fail(
                    415,
                    "Chỉ hỗ trợ JPG, PNG, WEBP"
                )
            );
        }

        cb(null, true);
    }
});

// =====================================
// CHUẨN HÓA DỮ LIỆU ẢNH TRẢ VỀ
// =====================================

function describe(file, parts) {

    const segments = [
        ...parts,
        file.name
    ];

    const encodedPath = "/" +
        segments.map(encodeURIComponent).join("/");

    return {

        id: file.id,

        fileId: file.id,

        name: file.name,

        fileName: file.name,

        folder: parts.join("/"),

        path: "/" + segments.join("/"),

        link: BASE_URL + encodedPath,

        imageUrl:
            `/api/images/${encodeURIComponent(file.id)}`,

        downloadUrl:
            `/api/download/${encodeURIComponent(file.id)}`,

        mimeType: file.mimeType,

        size: file.size,

        createdTime: file.createdTime,

        modifiedTime: file.modifiedTime
    };
}

// =====================================
// KIỂM TRA ẢNH THUỘC CÂY THƯ MỤC
// =====================================

async function managedFile(id) {

    const { data: file } =
        await drive.files.get({

            fileId: id,

            fields: FILE_FIELDS
        });

    if (
        file.trashed ||
        !TYPES.includes(file.mimeType)
    ) {
        throw fail(404, "Không tìm thấy ảnh");
    }

    let parent = file.parents?.[0];

    const parts = [];

    const seen = new Set();

    while (
        parent &&
        parent !== rootId &&
        parts.length < MAX_DEPTH
    ) {

        if (seen.has(parent)) break;

        seen.add(parent);

        const { data: folder } =
            await drive.files.get({

                fileId: parent,

                fields:
                    "id,name,mimeType,parents,trashed"
            });

        if (
            folder.trashed ||
            folder.mimeType !== FOLDER
        ) {
            break;
        }

        parts.unshift(folder.name);

        parent = folder.parents?.[0];
    }

    if (parent !== rootId) {

        throw fail(
            403,
            "Ảnh không thuộc thư mục quản lý"
        );
    }

    return {
        file,
        parts
    };
}

// =====================================
// STREAM ẢNH
// =====================================

async function streamImage(
    file,
    res,
    download = false
) {

    const { data } = await drive.files.get(

        {
            fileId: file.id,
            alt: "media"
        },

        {
            responseType: "stream"
        }
    );

    if (download) {

        res.attachment(file.name);

    } else {

        res.setHeader(
            "Content-Disposition",
            "inline"
        );
    }

    res.setHeader(
        "Content-Type",
        file.mimeType
    );

    res.setHeader(
        "Cache-Control",
        "private, no-store"
    );

    res.setHeader(
        "X-Content-Type-Options",
        "nosniff"
    );

    await pipeline(data, res);
}

// =====================================
// API DANH SÁCH LỆNH
// =====================================

app.get("/api", (req, res) => {

    res.json({

        name: "Google Drive Storage API",

        root: ROOT_NAME,

        endpoints: [

            "GET /api/health",

            "POST /api/folders",

            "GET /api/folders?folder=avatars",

            "POST /api/upload",

            "GET /api/gallery?folder=avatars",

            "GET /:folder/:filename",

            "GET /api/images/:id",

            "GET /api/images/:id/info",

            "GET /api/download/:id",

            "DELETE /api/images/:id"
        ]
    });
});

// =====================================
// API KIỂM TRA KẾT NỐI
// =====================================

app.get("/api/health", async (req, res) => {

    await drive.files.get({

        fileId: rootId,

        fields: "id"
    });

    res.json({

        success: true,

        folderName: ROOT_NAME,

        folderId: rootId
    });
});

// =====================================
// API TẠO THƯ MỤC
// POST /api/folders
// =====================================

app.post("/api/folders", async (req, res) => {

    const parts = folderParts(req.body?.folder);

    if (!parts.length) {

        throw fail(
            400,
            "Chưa nhập tên thư mục"
        );
    }

    const id = await resolveFolder(parts, true);

    res.json({

        success: true,

        id,

        folderId: id,

        folder: parts.join("/"),

        path: "/" + parts.join("/")
    });
});

// =====================================
// API DANH SÁCH THƯ MỤC
// GET /api/folders
// =====================================

app.get("/api/folders", async (req, res) => {

    const parts = folderParts(req.query.folder);

    const id = await resolveFolder(parts);

    const folders = await listAll(

        `${quote(id)} in parents` +

        ` and mimeType = ${quote(FOLDER)}` +

        " and trashed = false"
    );

    res.json(

        folders.map(f => ({

            id: f.id,

            name: f.name,

            path:
                "/" + [...parts, f.name].join("/")
        }))
    );
});

// =====================================
// API UPLOAD ẢNH VÀO THƯ MỤC
// POST /api/upload
// =====================================

app.post(

    "/api/upload",

    upload.single("image"),

    async (req, res) => {

        if (!req.file) {
            throw fail(400, "Chưa chọn ảnh");
        }

        const mimeType = detectMime(
            req.file.buffer
        );

        if (
            !mimeType ||
            mimeType !== req.file.mimetype
        ) {
            throw fail(
                415,
                "Nội dung ảnh không hợp lệ"
            );
        }

        const parts = folderParts(
            req.body.folder
        );

        const name = safeName(

            path.win32.basename(
                req.file.originalname
            )
        );

        if (
            !parts.length &&
            name.toLowerCase() === "api"
        ) {
            throw fail(
                400,
                "Tên api được dành riêng"
            );
        }

        // Tự động tạo thư mục nếu chưa có

        const parentId = await resolveFolder(
            parts,
            true
        );

        // Không cho phép hai ảnh trùng đường dẫn

        const file = await locked(

            JSON.stringify([parentId, name]),

            async () => {

                if (
                    await findChild(parentId, name)
                ) {

                    throw fail(
                        409,
                        "Tên đã tồn tại. Hãy đổi tên ảnh."
                    );
                }

                const { data } =
                    await drive.files.create({

                        requestBody: {

                            name,

                            parents: [parentId]
                        },

                        media: {

                            mimeType,

                            body: Readable.from(
                                req.file.buffer
                            )
                        },

                        fields: FILE_FIELDS
                    });

                return data;
            }
        );

        res.status(201).json({

            success: true,

            folderId: parentId,

            ...describe(file, parts)
        });
    }
);

// =====================================
// API DANH SÁCH ẢNH THEO THƯ MỤC
// GET /api/gallery?folder=avatars
// =====================================

app.get("/api/gallery", async (req, res) => {

    const parts = folderParts(req.query.folder);

    const id = await resolveFolder(parts);

    const types = TYPES.map(
        t => `mimeType = ${quote(t)}`
    ).join(" or ");

    const files = await listAll(

        `${quote(id)} in parents` +

        " and trashed = false" +

        ` and (${types})`
    );

    files.sort(

        (a, b) =>

            (b.createdTime || "")
                .localeCompare(a.createdTime || "")
    );

    res.setHeader(
        "Cache-Control",
        "private, no-store"
    );

    res.json(

        files.map(
            f => describe(f, parts)
        )
    );
});

// =====================================
// API THÔNG TIN ẢNH THEO ID
// =====================================

app.get("/api/images/:id/info", async (req, res) => {

    const { file, parts } =
        await managedFile(req.params.id);

    res.json({

        success: true,

        ...describe(file, parts)
    });
});

// =====================================
// API STREAM ẢNH THEO ID
// =====================================

app.get("/api/images/:id", async (req, res) => {

    const { file } =
        await managedFile(req.params.id);

    await streamImage(file, res);
});

// =====================================
// API DOWNLOAD ẢNH
// =====================================

app.get("/api/download/:id", async (req, res) => {

    const { file } =
        await managedFile(req.params.id);

    await streamImage(file, res, true);
});

// =====================================
// API XÓA ẢNH
// =====================================

app.delete("/api/images/:id", async (req, res) => {

    const { file } =
        await managedFile(req.params.id);

    await drive.files.update({

        fileId: file.id,

        requestBody: {
            trashed: true
        }
    });

    res.json({

        success: true,

        fileId: file.id,

        fileName: file.name,

        message:
            "Đã chuyển ảnh vào thùng rác"
    });
});

// =====================================
// API KHÔNG TỒN TẠI
// =====================================

app.use("/api", (req, res) => {

    res.status(404).json({

        success: false,

        error: "API không tồn tại"
    });
});

// =====================================
// GIAO DIỆN HTML NẰM Ở THƯ MỤC GỐC DỰ ÁN
// =====================================

app.get(["/", "/index.html"], (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/login.html", (req, res) => {
    res.sendFile(path.join(__dirname, "login.html"));
});

// =====================================
// STREAM ẢNH THEO ĐƯỜNG DẪN
// Express 5
//
// /avatars/avatar.png
// /cards/SV001.png
// /events/2026/image.jpg
// =====================================

app.get("/*parts", async (req, res) => {

    const segments =
        req.params.parts.map(safeName);

    const name = segments.pop();

    const parts = folderParts(
        segments.join("/")
    );

    const id = await resolveFolder(parts);

    const file = await findChild(id, name);

    if (
        !file ||
        !TYPES.includes(file.mimeType)
    ) {
        throw fail(404, "Không tìm thấy ảnh");
    }

    await streamImage(file, res);
});

// =====================================
// ĐƯỜNG DẪN KHÔNG TỒN TẠI
// =====================================

app.use((req, res) => {

    res.status(404).json({

        success: false,

        error: "Không tìm thấy đường dẫn"
    });
});

// =====================================
// XỬ LÝ LỖI TOÀN HỆ THỐNG
// =====================================

app.use((err, req, res, next) => {

    console.error("ERROR:", err.message);

    if (res.destroyed) return;

    if (res.headersSent) {
        return next(err);
    }

    const code =

        err instanceof multer.MulterError

            ? (
                err.code === "LIMIT_FILE_SIZE"
                    ? 413
                    : 400
            )

            : Number(
                err.status ||
                err.response?.status ||
                500
            );

    const status =

        Number.isInteger(code) &&
        code >= 400 &&
        code <= 599

            ? code

            : 500;

    const messages = {

        400: "Yêu cầu không hợp lệ",

        401: "Xác thực thất bại",

        403: "Không có quyền",

        404: "Không tìm thấy",

        413: "Ảnh vượt quá 10 MB",

        429: "Vượt hạn mức API"
    };

    res.status(status).json({

        success: false,

        error:

            err.publicMessage ||

            messages[status] ||

            "Lỗi Google Drive hoặc máy chủ"
    });
});

// =====================================
// KHỞI ĐỘNG SERVER
// =====================================

async function start() {

    await auth.getAccessToken();

    const { data } = await drive.files.get({

        fileId: PARENT_ID,

        fields:

            "id,mimeType,trashed," +

            "capabilities(canAddChildren)"
    });

    if (
        data.trashed ||
        data.mimeType !== FOLDER ||
        !data.capabilities?.canAddChildren
    ) {

        throw new Error(
            "Không có quyền ghi vào thư mục cha"
        );
    }

    rootId = await childFolder(
        PARENT_ID,
        ROOT_NAME,
        true
    );

    app.listen(PORT, "127.0.0.1", () => {

        console.log("==============================");

        console.log(" GOOGLE DRIVE STORAGE API");

        console.log("==============================");

        console.log("Google Drive: Connected");

        console.log("Root Folder:", ROOT_NAME);

        console.log("Folder ID:", rootId);

        console.log("Website:", BASE_URL);

        console.log("API:", BASE_URL + "/api");

        console.log("==============================");
    });
}

start().catch(err => {

    console.error(

        "Không thể khởi động server:",

        err.message
    );

    process.exit(1);
});

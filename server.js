
require("dotenv").config();

const express = require("express");
const multer = require("multer");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { google } = require("googleapis");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

google.options({ timeout: 20000 });

const app = express();
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 20000
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const PARENT_ID =
    process.env.GOOGLE_FOLDER_ID ||
    "1xoLHu5ggrjg-uIMp_1MnNOIETM1IDjUs";

const ROOT_NAME = "KZII";
const LEGACY_ROOT_NAMES = ["MINH CHỨNG ĐIỂM RÈN LUYỆN WEB", "CNCD2511016"];

const VERCEL_DEPLOYMENT_HOST =
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL;

const BASE_URL = (
    process.env.PUBLIC_BASE_URL ||
    (VERCEL_DEPLOYMENT_HOST
        ? `https://${VERCEL_DEPLOYMENT_HOST}`
        : `http://localhost:${PORT}`)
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
    "HOME_IMAGE_ID",
    "DATABASE_URL",
    "tk",
    "mk",
    "api_key",
    "api_key_web"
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
let initializationPromise;

function ensureInitialized() {
    if (!initializationPromise) initializationPromise = initializeServices();
    return initializationPromise;
}

function sessionHash(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function passwordHash(password, salt) {
    return crypto.scryptSync(String(password), salt, 64).toString("hex");
}

async function initializeDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS app_users (
            id BIGSERIAL PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS app_sessions (
            token_hash TEXT PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS drive_folders (
            drive_id TEXT PRIMARY KEY,
            path TEXT UNIQUE NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS drive_images (
            drive_id TEXT PRIMARY KEY,
            folder_path TEXT NOT NULL,
            file_name TEXT NOT NULL,
            mime_type TEXT,
            size_bytes BIGINT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            deleted_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS drive_files (
            drive_id TEXT PRIMARY KEY,
            folder_path TEXT NOT NULL,
            file_name TEXT NOT NULL,
            mime_type TEXT,
            size_bytes BIGINT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            deleted_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS audit_logs (
            id BIGSERIAL PRIMARY KEY,
            action TEXT NOT NULL,
            target_id TEXT,
            details JSONB NOT NULL DEFAULT '{}'::jsonb,
            ip_address TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        DELETE FROM app_sessions WHERE expires_at <= NOW();
    `);

    const salt = crypto.randomBytes(16).toString("hex");
    const hash = passwordHash(process.env.mk, salt);
    await pool.query(`
        INSERT INTO app_users (username, password_hash, password_salt)
        VALUES ($1, $2, $3)
        ON CONFLICT (username) DO UPDATE SET
            password_hash = EXCLUDED.password_hash,
            password_salt = EXCLUDED.password_salt,
            updated_at = NOW()
    `, [process.env.tk, hash, salt]);
}

async function audit(req, action, targetId, details = {}) {
    try {
        await pool.query(
            "INSERT INTO audit_logs (action, target_id, details, ip_address) VALUES ($1, $2, $3, $4)",
            [action, targetId || null, details, clientIp(req)]
        );
    } catch (error) {
        console.error("Không thể ghi audit log:", error.message);
    }
}

function sameSecret(actual, expected) {
    const left = Buffer.from(String(actual || ""));
    const right = Buffer.from(String(expected || ""));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function requirePrimaryApiKey(req, res, next) {
    if (sameSecret(req.get("x-api-key"), process.env.api_key)) return next();
    return res.status(401).json({
        success: false,
        error: "Upload yêu cầu header X-API-Key hợp lệ."
    });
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

async function validSession(req) {
    const token = cookies(req).drive_session;
    if (!token) return false;
    const session = sessions.get(token);
    if (session && session.expiresAt > Date.now()) return true;
    if (session) {
        sessions.delete(token);
    }

    const { rows } = await pool.query(
        "SELECT expires_at FROM app_sessions WHERE token_hash = $1 AND expires_at > NOW()",
        [sessionHash(token)]
    );
    if (!rows[0]) return false;
    sessions.set(token, { expiresAt: new Date(rows[0].expires_at).getTime() });
    return true;
}

async function authenticated(req) {
    if (await validSession(req)) return true;
    if (sameSecret(req.get("x-web-api-key"), process.env.api_key_web)) return true;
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

app.use(async (req, res, next) => {
    try {
        await ensureInitialized();
        next();
    } catch (error) {
        next(error);
    }
});

app.use(async (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");

    const ip = clientIp(req);
    const rate = consume(rateBuckets, ip, RATE_WINDOW_MS);
    res.setHeader("RateLimit-Limit", String(RATE_LIMIT));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, RATE_LIMIT - rate.count)));
    res.setHeader("RateLimit-Reset", String(Math.ceil(rate.resetAt / 1000)));
    if (rate.count > RATE_LIMIT) {
        res.setHeader("Retry-After", String(Math.ceil((rate.resetAt - Date.now()) / 1000)));
        return res.status(429).json({ success: false, error: "Quá nhiều yêu cầu. Vui lòng thử lại sau." });
    }

    if (["/", "/home-image", "/favicon.png", "/cuaa.png"].includes(req.path)) {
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

    if (!await authenticated(req)) {
        return res.status(401).json({ success: false, error: "Yêu cầu đăng nhập hoặc API key hợp lệ." });
    }

    failedAuth.delete(ip);
    next();
});

app.post("/api/login", async (req, res) => {
    const ip = clientIp(req);
    const { rows } = await pool.query(
        "SELECT id, password_hash, password_salt FROM app_users WHERE username = $1",
        [String(req.body?.username || "")]
    );
    const user = rows[0];
    const suppliedHash = user
        ? passwordHash(req.body?.password || "", user.password_salt)
        : passwordHash(req.body?.password || "", "00000000000000000000000000000000");
    const passwordOk = Boolean(user) && sameSecret(suppliedHash, user.password_hash);

    if (!passwordOk) {
        consume(failedAuth, ip, AUTH_WINDOW_MS);
        return res.status(401).json({ success: false, error: "Sai tài khoản hoặc mật khẩu." });
    }

    failedAuth.delete(ip);
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + SESSION_TTL_MS;
    await pool.query(
        "INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
        [sessionHash(token), user.id, new Date(expiresAt)]
    );
    sessions.set(token, { expiresAt });
    await audit(req, "login", String(user.id));
    const secure = req.secure || BASE_URL.startsWith("https://");
    res.setHeader("Set-Cookie", `drive_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`);
    res.json({ success: true });
});

app.post("/api/logout", async (req, res) => {
    const token = cookies(req).drive_session;
    if (token) {
        sessions.delete(token);
        await pool.query("DELETE FROM app_sessions WHERE token_hash = $1", [sessionHash(token)]);
    }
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
        fileSize: 25 * 1024 * 1024,
        files: 1,
        fields: 5,
        parts: 6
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

    const imageUrl = `/api/images/${encodeURIComponent(file.id)}`;

    return {

        id: file.id,

        fileId: file.id,

        name: file.name,

        fileName: file.name,

        folder: parts.join("/"),

        path: "/" + segments.join("/"),

        link: BASE_URL + imageUrl,

        imageUrl,

        downloadUrl:
            `/api/download/${encodeURIComponent(file.id)}`,

        mimeType: file.mimeType,

        size: file.size,

        createdTime: file.createdTime,

        modifiedTime: file.modifiedTime
    };
}

function describeItem(file, parts) {
    const encodedId = encodeURIComponent(file.id);
    const isImage = TYPES.includes(file.mimeType);
    return {
        id: file.id,
        fileId: file.id,
        name: file.name,
        fileName: file.name,
        folder: parts.join("/"),
        path: "/" + [...parts, file.name].join("/"),
        fileUrl: `/api/files/${encodedId}`,
        downloadUrl: `/api/download/${encodedId}`,
        imageUrl: isImage ? `/api/images/${encodedId}` : null,
        mimeType: file.mimeType || "application/octet-stream",
        size: file.size,
        isImage,
        createdTime: file.createdTime,
        modifiedTime: file.modifiedTime
    };
}

// =====================================
// KIỂM TRA ẢNH THUỘC CÂY THƯ MỤC
// =====================================

async function managedFile(id) {

    const result = await managedItem(id);
    if (!TYPES.includes(result.file.mimeType)) {
        throw fail(404, "Không tìm thấy ảnh");
    }
    return result;
}

async function managedItem(id) {

    const { data: file } =
        await drive.files.get({

            fileId: id,

            fields: FILE_FIELDS
        });

    if (file.trashed || file.mimeType === FOLDER) {
        throw fail(404, "Không tìm thấy tệp");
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
            "Tệp không thuộc thư mục quản lý"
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

            "GET /api/files/:id",

            "GET /api/files/:id/info",

            "GET /api/images/:id",

            "GET /api/images/:id/info",

            "GET /api/download/:id",

            "DELETE /api/images/:id",

            "DELETE /api/files/:id"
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

    const folderPath = parts.join("/");
    await pool.query(
        `INSERT INTO drive_folders (drive_id, path) VALUES ($1, $2)
         ON CONFLICT (drive_id) DO UPDATE SET path = EXCLUDED.path`,
        [id, folderPath]
    );
    await audit(req, "folder.create", id, { path: folderPath });

    res.json({

        success: true,

        id,

        folderId: id,

        folder: folderPath,

        path: "/" + parts.join("/")
    });
});

// =====================================
// API DANH SÁCH THƯ MỤC
// GET /api/folders
// =====================================

async function listFoldersRecursive(startId, startParts = []) {
    const queue = [{ id: startId, parts: startParts }];
    const result = [];

    while (queue.length) {
        const current = queue.shift();
        const folders = await listAll(
            `${quote(current.id)} in parents and mimeType = ${quote(FOLDER)} and trashed = false`
        );
        for (const folder of folders) {
            const parts = [...current.parts, folder.name];
            result.push({ id: folder.id, name: folder.name, path: "/" + parts.join("/") });
            if (parts.length < MAX_DEPTH) queue.push({ id: folder.id, parts });
        }
    }

    return result;
}

app.get("/api/folders", async (req, res) => {

    if (req.query.all === "true") {
        return res.json(await listFoldersRecursive(rootId));
    }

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
// API UPLOAD MỌI LOẠI TỆP VÀO THƯ MỤC
// POST /api/upload
// =====================================

app.post(

    "/api/upload",

    requirePrimaryApiKey,

    upload.fields([
        { name: "file", maxCount: 1 },
        { name: "image", maxCount: 1 }
    ]),

    async (req, res) => {

        const uploadedFile =
            req.files?.file?.[0] ||
            req.files?.image?.[0];

        if (!uploadedFile) {
            throw fail(400, "Chưa gửi tệp trong trường file");
        }

        const mimeType = uploadedFile.mimetype || "application/octet-stream";

        const parts = folderParts(
            req.body.folder
        );

        const name = safeName(

            path.win32.basename(
                uploadedFile.originalname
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

        // Không cho phép hai tệp trùng đường dẫn

        const file = await locked(

            JSON.stringify([parentId, name]),

            async () => {

                if (
                    await findChild(parentId, name)
                ) {

                    throw fail(
                        409,
                        "Tên đã tồn tại. Hãy đổi tên tệp."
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
                                uploadedFile.buffer
                            )
                        },

                        fields: FILE_FIELDS
                    });

                return data;
            }
        );

        const folderPath = parts.join("/");
        await pool.query(
            `INSERT INTO drive_files (drive_id, folder_path, file_name, mime_type, size_bytes)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (drive_id) DO UPDATE SET
                folder_path = EXCLUDED.folder_path,
                file_name = EXCLUDED.file_name,
                mime_type = EXCLUDED.mime_type,
                size_bytes = EXCLUDED.size_bytes,
                deleted_at = NULL`,
            [file.id, folderPath, file.name, file.mimeType, file.size || null]
        );

        if (TYPES.includes(file.mimeType)) {
            await pool.query(
                `INSERT INTO drive_images (drive_id, folder_path, file_name, mime_type, size_bytes)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (drive_id) DO UPDATE SET
                    folder_path = EXCLUDED.folder_path,
                    file_name = EXCLUDED.file_name,
                    mime_type = EXCLUDED.mime_type,
                    size_bytes = EXCLUDED.size_bytes,
                    deleted_at = NULL`,
                [file.id, folderPath, file.name, file.mimeType, file.size || null]
            );
        }
        await audit(req, "file.upload", file.id, { folder: folderPath, fileName: file.name, mimeType });

        res.status(201).json({

            success: true,

            folderId: parentId,

            ...describeItem(file, parts)
        });
    }
);

// =====================================
// API DANH SÁCH ẢNH THEO THƯ MỤC
// GET /api/gallery?folder=avatars
// =====================================

async function listImagesRecursive(startId, startParts = []) {
    const queue = [{ id: startId, parts: startParts }];
    const images = [];

    while (queue.length) {
        const current = queue.shift();
        const children = await listAll(
            `${quote(current.id)} in parents and trashed = false`
        );

        for (const child of children) {
            if (child.mimeType === FOLDER) {
                if (current.parts.length < MAX_DEPTH) {
                    queue.push({ id: child.id, parts: [...current.parts, child.name] });
                }
            } else if (TYPES.includes(child.mimeType)) {
                images.push(describe(child, current.parts));
            }
        }
    }

    return images;
}

app.get("/api/gallery", async (req, res) => {

    const parts = folderParts(req.query.folder);

    const id = await resolveFolder(parts);

    if (req.query.all === "true") {
        const images = await listImagesRecursive(rootId);
        images.sort((a, b) => (b.createdTime || "").localeCompare(a.createdTime || ""));
        res.setHeader("Cache-Control", "private, no-store");
        return res.json(images);
    }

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

app.get("/api/files/:id/info", async (req, res) => {
    const { file, parts } = await managedItem(req.params.id);
    res.json({ success: true, ...describeItem(file, parts) });
});

app.get("/api/files/:id", async (req, res) => {
    const { file } = await managedItem(req.params.id);
    await streamImage(file, res);
});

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
// API DOWNLOAD TỆP
// =====================================

app.get("/api/download/:id", async (req, res) => {

    const { file } =
        await managedItem(req.params.id);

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

    await pool.query(
        "UPDATE drive_images SET deleted_at = NOW() WHERE drive_id = $1",
        [file.id]
    );
    await pool.query(
        "UPDATE drive_files SET deleted_at = NOW() WHERE drive_id = $1",
        [file.id]
    );
    await audit(req, "image.delete", file.id, { fileName: file.name });

    res.json({

        success: true,

        fileId: file.id,

        fileName: file.name,

        message:
            "Đã chuyển ảnh vào thùng rác"
    });
});

app.delete("/api/files/:id", async (req, res) => {
    const { file } = await managedItem(req.params.id);

    await drive.files.update({
        fileId: file.id,
        requestBody: { trashed: true }
    });

    await pool.query(
        "UPDATE drive_files SET deleted_at = NOW() WHERE drive_id = $1",
        [file.id]
    );
    await pool.query(
        "UPDATE drive_images SET deleted_at = NOW() WHERE drive_id = $1",
        [file.id]
    );
    await audit(req, "file.delete", file.id, { fileName: file.name });

    res.json({
        success: true,
        fileId: file.id,
        fileName: file.name,
        message: "Đã chuyển tệp vào thùng rác"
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
// THÔNG TIN SERVER API
// =====================================

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index..html"));
});

app.get("/home-image", (req, res) => {
    res.sendFile(path.join(__dirname, "cua.jpg"));
});

app.get("/favicon.png", (req, res) => {
    res.sendFile(path.join(__dirname, "favicon.png"));
});

app.get("/cuaa.png", (req, res) => {
    res.sendFile(path.join(__dirname, "cuaa.png"));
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

        413: "Tệp vượt quá 25 MB",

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

async function initializeServices() {

    console.log("Đang kết nối PostgreSQL...");

    await initializeDatabase();

    console.log("PostgreSQL: Connected");

    console.log("Đang xác thực Google OAuth...");

    await auth.getAccessToken();

    console.log("Đã xác thực OAuth. Đang kiểm tra thư mục Google Drive...");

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

    const currentRoot = await findChild(PARENT_ID, ROOT_NAME);

    if (currentRoot) {
        if (currentRoot.mimeType !== FOLDER) {
            throw new Error("Tên thư mục gốc đang được dùng bởi một tệp");
        }
        rootId = currentRoot.id;
    } else {
        let legacyRoot;
        for (const legacyName of LEGACY_ROOT_NAMES) {
            legacyRoot = await findChild(PARENT_ID, legacyName);
            if (legacyRoot) break;
        }

        if (legacyRoot) {
            if (legacyRoot.mimeType !== FOLDER) {
                throw new Error("Thư mục gốc cũ không hợp lệ");
            }
            await drive.files.update({
                fileId: legacyRoot.id,
                requestBody: { name: ROOT_NAME }
            });
            rootId = legacyRoot.id;
            console.log("Đã đổi tên thư mục gốc thành:", ROOT_NAME);
        } else {
            rootId = await childFolder(PARENT_ID, ROOT_NAME, true);
        }
    }

    console.log("PostgreSQL và Google Drive đã sẵn sàng.");
}

if (require.main === module) {
    ensureInitialized().then(() => {
        app.listen(PORT, HOST, () => {

        console.log("==============================");

        console.log(" GOOGLE DRIVE STORAGE API");

        console.log("==============================");

        console.log("Google Drive: Connected");

        console.log("Root Folder:", ROOT_NAME);

        console.log("Folder ID:", rootId);

        console.log("Website:", BASE_URL);

        console.log("Listen:", `${HOST}:${PORT}`);

        console.log("API:", BASE_URL + "/api");

        console.log("==============================");
        });
    }).catch(err => {

    console.error(

        "Không thể khởi động server:",

        err.message
    );

        process.exit(1);
    });
}

module.exports = app;

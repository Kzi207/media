
require("dotenv").config();

const express = require("express");
const Busboy = require("busboy");
const multer = require("multer");
const path = require("node:path");
const crypto = require("node:crypto");
const https = require("node:https");
const { Pool } = require("pg");
const { google } = require("googleapis");
const sharp = require("sharp");
const { PassThrough, Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const googleHttpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 1000,
    maxSockets: 20,
    maxFreeSockets: 10
});

google.options({
    timeout: 120000,
    agent: googleHttpsAgent
});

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

const V1_STORAGE = {
    minhchung: {
        key: "minhchung",
        label: "Minh chứng",
        folderId: process.env.GOOGLE_MINHCHUNG_FOLDER_ID || "1xpCmveMg18oLfjtgyq6ap-Jq94u3HUBB",
        uploadPaths: ["/api/v1/minhchung/upload"],
        imageOnly: false
    },
    avatar: {
        key: "avatar",
        label: "Avatar",
        folderId: process.env.GOOGLE_AVATAR_FOLDER_ID || "1VtnJCi_nQJyuGmHz6suLIw8bvOUGP_CR",
        uploadPaths: ["/api/v1/minhchung/avatar", "/api/v1/avatar/upload"],
        imageOnly: true
    },
    file: {
        key: "file",
        label: "Tệp",
        folderId: process.env.GOOGLE_FILE_FOLDER_ID || "1tQy-fTHuBPS2sFWbo6yF606IrqHeI_Rl",
        uploadPaths: ["/api/v1/file/upload"],
        imageOnly: false
    },
    web: {
        key: "web",
        label: "Web",
        folderId: process.env.GOOGLE_WEB_FOLDER_ID || "1fMZSPwlNoQ_Dwovfok1l-HPsI7HjPC8Q",
        uploadPaths: ["/api/v1/web/upload"],
        imageOnly: false
    }
};

for (const storage of Object.values(V1_STORAGE)) {
    storage.getPath = `/api/v1/${storage.key}/get`;
    storage.allPath = `/api/v1/get/${storage.key}/all`;
    storage.createPath = `/api/v1/${storage.key}/create`;
    storage.deletePath = `/api/v1/${storage.key}/delete`;
    storage.streamPath = `/api/v1/${storage.key}/stream`;
    storage.downloadPath = `/api/v1/${storage.key}/download`;
}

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

// Danh sách origin được phép gọi API từ trình duyệt. Mặc định "*" để file
// HTML độc lập (origin "null") và các API console có thể hoạt động. Có thể
// giới hạn production bằng CORS_ORIGINS=https://example.com,https://admin.example.com
const CORS_ORIGINS = String(process.env.CORS_ORIGINS || "*")
    .split(",")
    .map(origin => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

const FOLDER = "application/vnd.google-apps.folder";

const TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
];

const MAX_DEPTH = 20;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const REGULAR_UPLOAD_LIMIT = MAX_UPLOAD_BYTES;
const ADMIN_UPLOAD_LIMIT = MAX_UPLOAD_BYTES;
// JSON is only used for folder/metadata requests. Keep it configurable for
// clients that still send a small base64 payload, while file uploads should
// always use multipart/form-data so the server can stream them to Drive.
const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || "100mb";
const STREAM_HIGH_WATER_MARK = Math.min(
    8 * 1024 * 1024,
    Math.max(64 * 1024, Number(process.env.UPLOAD_STREAM_BUFFER_BYTES) || 1024 * 1024)
);

const FILE_FIELDS =
    "id,name,mimeType,size,parents,trashed," +
    "createdTime,modifiedTime,webViewLink,appProperties,imageMediaMetadata(width,height)";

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

const rateBuckets = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT = 120;
const PUBLIC_V1_STREAM_PATH = /^\/api\/v1\/(minhchung|avatar|file|web)\/stream\/[A-Za-z0-9_-]{10,}$/;

function serveApiDocs(req, res) {
    return res.sendFile(path.join(__dirname, "api-docs.html"));
}

function wantsApiDocs(req) {
    return req.accepts(["html", "json"]) !== "json";
}
let initializationPromise;

function ensureInitialized() {
    if (!initializationPromise) initializationPromise = initializeServices();
    return initializationPromise;
}

async function initializeDatabase() {
    await pool.query(`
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
    `);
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

function requestApiKey(req) {
    const queryKey = typeof req.query?.apikey === "string" ? req.query.apikey : "";
    return req.get("x-api-key") || queryKey;
}

function requestBaseUrl(req) {
    if (process.env.PUBLIC_BASE_URL || VERCEL_DEPLOYMENT_HOST) return BASE_URL;

    const forwardedHost = String(req.get("x-forwarded-host") || "")
        .split(",")[0]
        .trim();
    const host = forwardedHost || String(req.get("host") || "").trim();
    const forwardedProto = String(req.get("x-forwarded-proto") || "")
        .split(",")[0]
        .trim();
    const protocol = forwardedProto || req.protocol || "http";

    if (!/^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) return BASE_URL;
    if (!/^https?$/.test(protocol)) return BASE_URL;
    return `${protocol}://${host}`;
}

function isAdminKey(req) {
    return Boolean(process.env.api_key_admin && sameSecret(requestApiKey(req), process.env.api_key_admin));
}

function isValidApiKey(req) {
    const key = requestApiKey(req);
    if (!key) return false;
    if (sameSecret(key, process.env.api_key)) return true;
    if (process.env.api_key_admin && sameSecret(key, process.env.api_key_admin)) return true;
    return false;
}

function requirePrimaryApiKey(req, res, next) {
    if (isValidApiKey(req)) return next();
    return res.status(401).json({
        success: false,
        error: "Yêu cầu apikey hoặc header X-API-Key hợp lệ."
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

app.use(express.json({
    limit: JSON_BODY_LIMIT
}));

app.use((req, res, next) => {
    const origin = req.get("origin");
    const allowAny = CORS_ORIGINS.includes("*");
    const allowed = origin && (
        allowAny ||
        CORS_ORIGINS.includes(origin.replace(/\/+$/, ""))
    );

    if (allowed) {
        // Phản chiếu origin thay vì trả "*" vì client có thể dùng credentials.
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
    }

    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, X-API-Key, Range"
    );
    res.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Type, Content-Length, Content-Disposition, Accept-Ranges, Content-Range, Server-Timing, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After"
    );
    res.setHeader("Access-Control-Max-Age", "86400");

    if (req.method === "OPTIONS") {
        if (origin && !allowed) {
            return res.status(403).json({ success: false, error: "Origin không được phép bởi CORS." });
        }
        return res.status(204).end();
    }

    next();
});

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
    res.setHeader("Cross-Origin-Resource-Policy", req.path === "/api" || req.path.startsWith("/api/") ? "cross-origin" : "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self' http: https:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");

    const ip = clientIp(req);
    const isAdmin = isAdminKey(req);

    if (!isAdmin) {
        const rate = consume(rateBuckets, ip, RATE_WINDOW_MS);
        res.setHeader("RateLimit-Limit", String(RATE_LIMIT));
        res.setHeader("RateLimit-Remaining", String(Math.max(0, RATE_LIMIT - rate.count)));
        res.setHeader("RateLimit-Reset", String(Math.ceil(rate.resetAt / 1000)));
        if (rate.count > RATE_LIMIT) {
            res.setHeader("Retry-After", String(Math.ceil((rate.resetAt - Date.now()) / 1000)));
            return res.status(429).json({ success: false, error: "Quá nhiều yêu cầu. Vui lòng thử lại sau." });
        }
    } else {
        res.setHeader("RateLimit-Limit", "unlimited");
        res.setHeader("RateLimit-Remaining", "unlimited");
    }

    if (/^\/api\/?$/i.test(req.path) && ["GET", "HEAD"].includes(req.method)) {
        res.vary("Accept");
        if (wantsApiDocs(req)) {
            return serveApiDocs(req, res);
        }
    }

    if (
        ["/", "/docs", "/api-docs.html", "/home-image", "/favicon.png", "/cuaa.png"].includes(req.path) ||
        PUBLIC_V1_STREAM_PATH.test(req.path)
    ) {
        return next();
    }

    if (!isValidApiKey(req)) {
        return res.status(401).json({
            success: false,
            error: "Yêu cầu apikey hoặc header X-API-Key hợp lệ."
        });
    }

    next();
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

async function listAll(q, fields = FILE_FIELDS) {

    const files = [];

    let pageToken;

    do {

        const { data } = await drive.files.list({
            q,
            pageToken,
            pageSize: 100,
            spaces: "drive",
            fields:
                `nextPageToken,files(${fields})`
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

// C2PA/IPTC/XMP often stores the declared digital source as readable text in
// the image container. This lightweight scanner works while the upload is
// streamed, so it does not buffer or modify large files. It is an indication,
// not a forensic proof: stripped metadata cannot be detected here.
const AI_METADATA_MARKERS = [
    ["compositewithtrainedalgorithmicmedia", "C2PA"],
    ["compositedwithtrainedalgorithmicmedia", "C2PA"],
    ["trainedalgorithmicmedia", "C2PA"],
    ["algorithmicmedia", "C2PA/IPTC"],
    ["generativeai", "metadata"],
    ["generatedbyai", "metadata"],
    ["aigenerated", "metadata"],
    ["midjourney", "software"],
    ["stablediffusion", "software"],
    ["comfyui", "software"],
    ["adobefirefly", "software"],
    ["generativefill", "software"]
];

function createAiMetadataScanner() {
    let carry = "";
    let marker = null;
    return {
        observe(chunk) {
            if (marker || !chunk?.length) return;
            const text = carry + Buffer.from(chunk).toString("latin1").toLowerCase();
            const found = AI_METADATA_MARKERS.find(([value]) => text.includes(value));
            if (found) marker = { value: found[0], source: found[1] };
            carry = text.slice(-512);
        },
        result() {
            return marker
                ? {
                    ai: true,
                    aiStatus: "indicated",
                    aiSource: marker.source,
                    aiEvidence: marker.value
                }
                : {
                    ai: false,
                    aiStatus: "not_detected",
                    aiSource: null,
                    aiEvidence: null
                };
        }
    };
}

function aiMetadata(file, detection = null) {
    const properties = file?.appProperties || {};
    const storedAi = properties.ai;
    const hasStoredResult = storedAi === "true" || storedAi === "false";
    const hasDetection = Boolean(detection && typeof detection.ai === "boolean");
    const status = properties.aiStatus || detection?.aiStatus || "not_checked";
    return {
        ai: hasStoredResult || hasDetection
            ? storedAi === "true" || (storedAi == null && detection?.ai === true)
            : null,
        aiKnown: hasStoredResult || hasDetection,
        aiStatus: status,
        aiSource: properties.aiSource || detection?.aiSource || null,
        aiEvidence: properties.aiEvidence || detection?.aiEvidence || null
    };
}

async function persistAiMetadata(file, detection) {
    if (!file?.id || !detection) return file;
    try {
        const { data } = await drive.files.update({
            fileId: file.id,
            requestBody: {
                appProperties: {
                    ai: String(Boolean(detection.ai)),
                    aiStatus: detection.aiStatus,
                    aiSource: detection.aiSource || "",
                    aiEvidence: detection.aiEvidence || ""
                }
            },
            fields: FILE_FIELDS
        });
        return data || file;
    } catch (error) {
        console.error("Không thể lưu metadata AI:", error.message);
        return file;
    }
}

// =====================================
// MULTER - HỖ TRỢ TIẾNG VIỆT
// =====================================

const uploadRegular = multer({
    defParamCharset: "utf8",
    storage: multer.memoryStorage(),
    limits: {
        fileSize: REGULAR_UPLOAD_LIMIT,
        files: 1,
        fields: 10,
        parts: 12
    }
});

const uploadAdmin = multer({
    defParamCharset: "utf8",
    storage: multer.memoryStorage(),
    limits: {
        fileSize: ADMIN_UPLOAD_LIMIT,
        files: 1,
        fields: 50,
        parts: 60
    }
});

function dynamicUpload(req, res, next) {
    const uploader = isAdminKey(req) ? uploadAdmin : uploadRegular;
    return uploader.fields([
        { name: "file", maxCount: 1 },
        { name: "image", maxCount: 1 },
        { name: "anh", maxCount: 1 },
        { name: "ảnh", maxCount: 1 },
        { name: "avatar", maxCount: 1 }
    ])(req, res, next);
}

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

        thumbnailUrl:
            `https://lh3.googleusercontent.com/d/${encodeURIComponent(file.id)}=w4096?authuser=0`,

        downloadUrl:
            `/api/download/${encodeURIComponent(file.id)}`,

        mimeType: file.mimeType,

        size: file.size,

        ...aiMetadata(file),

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
        thumbnailUrl: isImage ? `https://lh3.googleusercontent.com/d/${encodedId}=w4096?authuser=0` : null,
        mimeType: file.mimeType || "application/octet-stream",
        size: file.size,
        isImage,
        ...aiMetadata(file),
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

function mediaSize(file) {
    const size = Number(file.size);
    return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

function parseByteRange(value, size) {
    if (!value) return null;
    if (size === null || size === 0) return { invalid: true };

    const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
    if (!match || (!match[1] && !match[2])) return { invalid: true };

    let start;
    let end;
    if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
            return { invalid: true };
        }
        start = Math.max(0, size - suffixLength);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : size - 1;
        if (
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(end) ||
            start < 0 ||
            start >= size ||
            end < start
        ) {
            return { invalid: true };
        }
        end = Math.min(end, size - 1);
    }

    return { start, end, length: end - start + 1 };
}

function setMediaHeaders(file, res, download = false) {
    if (download) {
        res.attachment(file.name);
    } else {
        res.setHeader("Content-Disposition", "inline");
    }
    res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
}

function headMedia(file, res, download = false) {
    const size = mediaSize(file);
    setMediaHeaders(file, res, download);
    if (size !== null) res.setHeader("Content-Length", String(size));
    res.status(200).end();
}

async function streamImage(file, req, res, download = false) {
    const size = mediaSize(file);
    const range = parseByteRange(req.get("range"), size);
    if (range?.invalid) {
        res.setHeader("Accept-Ranges", "bytes");
        if (size !== null) res.setHeader("Content-Range", `bytes */${size}`);
        return res.status(416).end();
    }

    const requestOptions = { responseType: "stream" };
    if (range) {
        requestOptions.headers = {
            Range: `bytes=${range.start}-${range.end}`
        };
    }

    const { data } = await drive.files.get(
        { fileId: file.id, alt: "media" },
        requestOptions
    );

    setMediaHeaders(file, res, download);
    if (range) {
        res.status(206);
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
        res.setHeader("Content-Length", String(range.length));
    } else if (size !== null) {
        res.setHeader("Content-Length", String(size));
    }
    await pipeline(data, res);
}

// =====================================
// API DANH SÁCH LỆNH
// =====================================

function requestFile(req) {
    return req.files?.file?.[0] ||
        req.files?.image?.[0] ||
        req.files?.anh?.[0] ||
        req.files?.["ảnh"]?.[0] ||
        req.files?.avatar?.[0];
}

function validatedV1Id(value) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) {
        throw fail(400, "Thiếu id hoặc id Google Drive không hợp lệ");
    }
    return id;
}

function requiredV1Id(req) {
    return validatedV1Id(req.query.id);
}

function requiredV1PathId(req) {
    return validatedV1Id(req.params.id);
}

function greatestCommonDivisor(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
}

function imageDimensions(file) {
    const width = Number(file.imageMediaMetadata?.width || 0) || null;
    const height = Number(file.imageMediaMetadata?.height || 0) || null;
    if (!width || !height) return { width, height, aspectRatio: null, aspectRatioValue: null };
    const divisor = greatestCommonDivisor(width, height);
    return {
        width,
        height,
        aspectRatio: `${width / divisor}:${height / divisor}`,
        aspectRatioValue: Number((width / height).toFixed(4))
    };
}

function sizeLabel(size) {
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    let unit = units[0];
    for (let index = 1; index < units.length && value >= 1024; index += 1) {
        value /= 1024;
        unit = units[index];
    }
    return `${value.toFixed(value >= 10 ? 1 : 2)} ${unit}`;
}

function describeV1Item(file, storage, location = null, baseUrl = BASE_URL, detection = null) {
    const encodedId = encodeURIComponent(file.id);
    const dimensions = imageDimensions(file);
    const folder = location || { id: storage.folderId, parts: [] };
    const folderPath = folder.parts.length ? `/${folder.parts.join("/")}` : "/";
    return {
        id: file.id,
        fileId: file.id,
        name: file.name,
        fileName: file.name,
        storage: storage.key,
        storageName: storage.label,
        storageFolderId: storage.folderId,
        folderId: folder.id,
        folderName: folder.parts.at(-1) || storage.label,
        folderPath,
        storagePath: `/${storage.key}${folderPath === "/" ? "" : folderPath}`,
        folderUrl: `https://drive.google.com/drive/folders/${folder.id}`,
        mimeType: file.mimeType || "application/octet-stream",
        size: file.size || null,
        sizeBytes: file.size || null,
        sizeText: sizeLabel(file.size),
        ...dimensions,
        ...aiMetadata(file, detection),
        streamId: file.id,
        streamUrl: `${baseUrl}${storage.streamPath}/${encodedId}`,
        thumbnailUrl: TYPES.includes(file.mimeType) ? `https://lh3.googleusercontent.com/d/${encodedId}=w4096?authuser=0` : null,
        downloadUrl: `${baseUrl}${storage.downloadPath}?id=${encodedId}`,
        createdTime: file.createdTime || null,
        modifiedTime: file.modifiedTime || null,
        cre: "KZI",
        credit: "KZI"
    };
}

async function v1ManagedFolder(storage, id) {
    if (id === storage.folderId) {
        return { id: storage.folderId, parts: [] };
    }

    const parts = [];
    const seen = new Set();
    let currentId = id;

    while (currentId && parts.length < MAX_DEPTH) {
        if (seen.has(currentId)) break;
        seen.add(currentId);

        const { data: folder } = await drive.files.get({
            fileId: currentId,
            fields: "id,name,mimeType,parents,trashed"
        });
        if (folder.trashed || folder.mimeType !== FOLDER) break;

        parts.unshift(folder.name);
        const parentId = folder.parents?.[0];
        if (parentId === storage.folderId) {
            return { id, parts };
        }
        currentId = parentId;
    }

    throw fail(404, `Không tìm thấy thư mục trong nhóm ${storage.label}`);
}

async function resolveV1Folder(storage, parts, create = false) {
    let id = storage.folderId;
    for (const name of parts) {
        id = await childFolder(id, name, create);
    }
    return { id, parts };
}

async function v1UploadDestination(req, storage) {
    const requestedId = typeof req.query.folderId === "string"
        ? req.query.folderId.trim()
        : "";
    const requestedPath = typeof req.query.folder === "string"
        ? req.query.folder
        : "";

    if (requestedId && !/^[A-Za-z0-9_-]{10,}$/.test(requestedId)) {
        throw fail(400, "folderId Google Drive không hợp lệ");
    }

    const byId = requestedId
        ? await v1ManagedFolder(storage, requestedId)
        : null;
    const pathParts = requestedPath ? folderParts(requestedPath) : [];
    const byPath = pathParts.length
        ? await resolveV1Folder(storage, pathParts, false)
        : null;

    if (byId && byPath && byId.id !== byPath.id) {
        throw fail(400, "folderId và folder không trỏ đến cùng một thư mục");
    }

    return byId || byPath || { id: storage.folderId, parts: [] };
}

async function v1ManagedItem(storage, id) {
    const { data: file } = await drive.files.get({
        fileId: id,
        fields: FILE_FIELDS
    });

    if (
        file.trashed ||
        file.mimeType === FOLDER ||
        !file.parents?.[0]
    ) {
        throw fail(404, `Không tìm thấy tệp trong thư mục ${storage.label}`);
    }

    const location = await v1ManagedFolder(storage, file.parents[0]);

    if (storage.imageOnly && !TYPES.includes(file.mimeType)) {
        throw fail(404, `Không tìm thấy ảnh trong thư mục ${storage.label}`);
    }

    return { file, location };
}

async function saveItemMetadata(file, folderPath) {
    const writes = [pool.query(
        `INSERT INTO drive_files (drive_id, folder_path, file_name, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (drive_id) DO UPDATE SET
            folder_path = EXCLUDED.folder_path,
            file_name = EXCLUDED.file_name,
            mime_type = EXCLUDED.mime_type,
            size_bytes = EXCLUDED.size_bytes,
            deleted_at = NULL`,
        [file.id, folderPath, file.name, file.mimeType, file.size || null]
    )];

    if (TYPES.includes(file.mimeType)) {
        writes.push(pool.query(
            `INSERT INTO drive_images (drive_id, folder_path, file_name, mime_type, size_bytes)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (drive_id) DO UPDATE SET
                folder_path = EXCLUDED.folder_path,
                file_name = EXCLUDED.file_name,
                mime_type = EXCLUDED.mime_type,
                size_bytes = EXCLUDED.size_bytes,
                deleted_at = NULL`,
            [file.id, folderPath, file.name, file.mimeType, file.size || null]
        ));
    }

    await Promise.all(writes);
}

function uploadLimitMessage(req) {
    return `Tệp vượt quá giới hạn tải lên (2 GiB cho mỗi file).`;
}

function readStreamPrefix(stream, minimumBytes = 12) {
    return new Promise((resolve, reject) => {
        if (stream.destroyed) return reject(stream.errored || fail(400, "Luồng tải lên bị ngắt"));
        const chunks = [];
        let size = 0;

        const cleanup = () => {
            stream.off("data", onData);
            stream.off("end", onEnd);
            stream.off("error", onError);
        };
        const done = () => {
            cleanup();
            stream.pause();
            resolve(Buffer.concat(chunks, size));
        };
        const onData = chunk => {
            chunks.push(chunk);
            size += chunk.length;
            if (size >= minimumBytes) done();
        };
        const onEnd = () => {
            cleanup();
            resolve(Buffer.concat(chunks, size));
        };
        const onError = error => {
            cleanup();
            reject(error);
        };

        stream.on("data", onData);
        stream.once("end", onEnd);
        stream.once("error", onError);
        stream.resume();
    });
}

function escapeXml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function imageDimensions(buffer, mimeType) {
    if (mimeType === "image/png" && buffer.length >= 24) {
        return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    if (mimeType === "image/webp" && buffer.length >= 30 && buffer.toString("ascii", 12, 16) === "VP8X") {
        return {
            width: 1 + buffer.readUIntLE(24, 3),
            height: 1 + buffer.readUIntLE(27, 3)
        };
    }
    if (mimeType === "image/jpeg") {
        let offset = 2;
        while (offset + 9 < buffer.length) {
            if (buffer[offset] !== 0xff) { offset++; continue; }
            const marker = buffer[offset + 1];
            const length = buffer.readUInt16BE(offset + 2);
            if (length < 2) break;
            if (marker >= 0xc0 && marker <= 0xc3) {
                return {
                    height: buffer.readUInt16BE(offset + 5),
                    width: buffer.readUInt16BE(offset + 7)
                };
            }
            offset += 2 + length;
        }
    }
    return null;
}

function createMssvWatermark(mssv, dimensions) {
    const text = escapeXml(mssv);
    const width = Math.max(1, Math.min(dimensions?.width || 900, Math.floor((dimensions?.width || 900) * 0.8)));
    const height = Math.max(1, Math.min(dimensions?.height || 180, Math.floor((dimensions?.height || 180) * 0.2)));
    const fontSize = Math.max(8, Math.min(72, Math.floor(height * 0.55)));
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <rect x="${Math.floor(width * 0.02)}" y="${Math.floor(height * 0.1)}" width="${Math.floor(width * 0.96)}" height="${Math.floor(height * 0.8)}" rx="${Math.floor(height * 0.12)}" fill="#000" fill-opacity="0.55"/>
  <text x="${Math.floor(width / 2)}" y="${Math.floor(height / 2 + fontSize * 0.35)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff">${text}</text>
</svg>`;
    return Buffer.from(svg);
}

async function trashQuietly(fileId) {
    if (!fileId) return;
    try {
        await drive.files.update({
            fileId,
            requestBody: { trashed: true }
        });
    } catch (error) {
        console.error("Không thể dọn tệp upload lỗi:", error.message);
    }
}

async function withUploadName(parentId, original, create) {
    const ext = path.extname(original);
    const stem = original.slice(0, original.length - ext.length);
    const scope = `${quote(parentId)} in parents and trashed = false`;
    let name = original;
    let index = 1;
    let used;
    while (true) {
        // Lock each candidate through creation, including explicitly numbered uploads.
        const result = await locked(JSON.stringify([parentId, name]), async () => {
            const matches = await listAll(`${scope} and name = ${quote(name)}`, "id");
            return matches.length ? null : create(name);
        });
        if (result) return result;
        if (!used) {
            const siblings = await listAll(`${scope} and name contains ${quote(stem + " (")}`, "name");
            used = new Set(siblings.map(file => file.name));
        }
        do {
            name = `${stem} (${index++})${ext}`;
        } while (used.has(name));
    }
}

async function uploadV1StreamToDrive(req, fileStream, info, storage, destination, fields = {}) {
    let driveBody;
    let limitError;
    const onLimit = () => {
        limitError = fail(413, uploadLimitMessage(req));
        if (driveBody) driveBody.destroy(limitError);
    };
    fileStream.once("limit", onLimit);

    try {
        const original = safeName(path.win32.basename(info.filename || ""));
        return await withUploadName(destination.id, original, async name => {
            const prefix = await readStreamPrefix(fileStream, 64 * 1024);
            if (limitError || fileStream.truncated) {
                throw limitError || fail(413, uploadLimitMessage(req));
            }

            const detectedImageType = detectMime(prefix);
            if (storage.imageOnly && !detectedImageType) {
                throw fail(415, "Chỉ chấp nhận ảnh JPEG, PNG hoặc WEBP hợp lệ");
            }

            const mssv = String(fields.mssv || "").trim();
            const shouldWatermark = storage.key === "minhchung" && Boolean(detectedImageType);
            if (shouldWatermark && !mssv) {
                throw fail(400, "MSSV is required when uploading an evidence image");
            }
            if (shouldWatermark && mssv.length > 100) {
                throw fail(400, "MSSV must not exceed 100 characters");
            }

            const mimeType = storage.imageOnly
                ? detectedImageType
                : (info.mimeType || "application/octet-stream");
            const shouldScanAi = Boolean(
                detectedImageType || String(info.mimeType || "").toLowerCase().startsWith("image/")
            );
            const aiScanner = shouldScanAi ? createAiMetadataScanner() : null;
            aiScanner?.observe(prefix);
            fileStream.on("data", chunk => aiScanner?.observe(chunk));
            driveBody = new PassThrough({ highWaterMark: STREAM_HIGH_WATER_MARK });
            fileStream.once("error", error => driveBody.destroy(error));

            const uploadPromise = drive.files.create({
                requestBody: { name, parents: [destination.id] },
                media: { mimeType, body: driveBody },
                fields: FILE_FIELDS
            });

            if (shouldWatermark) {
                const watermark = sharp().composite([{
                    input: createMssvWatermark(mssv, imageDimensions(prefix, detectedImageType)),
                    gravity: "center"
                }]);
                fileStream.once("error", error => watermark.destroy(error));
                watermark.once("error", error => driveBody.destroy(error));
                watermark.pipe(driveBody);
                if (prefix.length) watermark.write(prefix);
                if (fileStream.readableEnded) watermark.end();
                else fileStream.pipe(watermark);
            } else {
                if (prefix.length) driveBody.write(prefix);
                if (fileStream.readableEnded) driveBody.end();
                else fileStream.pipe(driveBody);
            }

            let file;
            try {
                ({ data: file } = await uploadPromise);
            } catch (error) {
                fileStream.unpipe(driveBody);
                throw limitError || error;
            }

            if (limitError || fileStream.truncated) {
                await trashQuietly(file.id);
                throw limitError || fail(413, uploadLimitMessage(req));
            }

            const detection = aiScanner
                ? aiScanner.result()
                : { ai: false, aiStatus: "not_applicable", aiSource: null, aiEvidence: null };
            const storedFile = await persistAiMetadata(file, detection);
            return { file: storedFile, ai: detection };
        });
    } finally {
        if (!fileStream.readableEnded && !fileStream.destroyed) fileStream.resume();
    }
}

function receiveV1Stream(req, storage, destination) {
    const fileSize = isAdminKey(req) ? ADMIN_UPLOAD_LIMIT : REGULAR_UPLOAD_LIMIT;
    let parser;
    try {
        parser = Busboy({
            headers: req.headers,
            defParamCharset: "utf8",
            highWaterMark: STREAM_HIGH_WATER_MARK,
            fileHwm: STREAM_HIGH_WATER_MARK,
            limits: {
                fileSize,
                files: 1,
                fields: 10,
                parts: 12,
                headerPairs: 100
            }
        });
    } catch (error) {
        throw fail(400, "Upload phải dùng multipart/form-data hợp lệ");
    }

    return new Promise((resolve, reject) => {
        let fileSeen = false;
        let fileTask;
        let parserError;
        const fields = {};

        const setParserError = error => {
            if (!parserError) parserError = error;
        };

        parser.on("file", (fieldName, fileStream, info) => {
            if (fileSeen) {
                fileStream.resume();
                setParserError(fail(400, "Mỗi request chỉ được upload một tệp"));
                return;
            }

            fileSeen = true;
            fileStream.on("error", setParserError);
            fileTask = uploadV1StreamToDrive(req, fileStream, info, storage, destination, fields);
            // A Drive error can arrive before Busboy finishes draining the request.
            fileTask.catch(setParserError);
        });

        parser.on("field", (fieldName, value) => {
            if (fieldName.toLowerCase() === "mssv") fields.mssv = value;
        });

        parser.once("filesLimit", () => {
            setParserError(fail(400, "Mỗi request chỉ được upload một tệp"));
        });
        parser.once("fieldsLimit", () => {
            setParserError(fail(400, "Quá nhiều trường multipart"));
        });
        parser.once("partsLimit", () => {
            setParserError(fail(400, "Quá nhiều phần multipart"));
        });
        parser.once("error", setParserError);
        parser.once("close", async () => {
            try {
                if (!fileSeen || !fileTask) {
                    throw parserError || fail(
                        400,
                        "Chưa gửi tệp. Dùng trường file, image, anh, ảnh hoặc avatar"
                    );
                }

                const uploaded = await fileTask;
                const file = uploaded.file;
                if (parserError) {
                    await trashQuietly(file.id);
                    throw parserError;
                }
                resolve(uploaded);
            } catch (error) {
                reject(error);
            }
        });

        req.once("aborted", () => {
            parser.destroy(fail(400, "Client đã hủy upload"));
        });
        req.pipe(parser);
    });
}

async function uploadV1Item(req, res, storage) {
    const startedAt = Date.now();
    const destination = await v1UploadDestination(req, storage);
    const uploaded = await receiveV1Stream(req, storage, destination);
    const file = uploaded.file;
    const driveCompletedAt = Date.now();

    res.locals.uploadedFile = file;
    await Promise.all([
        saveItemMetadata(
            file,
            ["v1", storage.key, ...destination.parts].join("/")
        ),
        audit(req, `${storage.key}.upload`, file.id, {
            storageFolderId: storage.folderId,
            folderId: destination.id,
            folderPath: destination.parts.join("/"),
            fileName: file.name,
            mimeType: file.mimeType,
            uploadMode: "stream"
        })
    ]);

    const durationMs = Math.max(1, driveCompletedAt - startedAt);
    const bytes = Number(file.size || 0);
    const averageMbps = bytes
        ? Number(((bytes * 8) / durationMs / 1000).toFixed(2))
        : null;
    res.setHeader("Server-Timing", `upload;dur=${durationMs}`);

    res.status(201).json({
        success: true,
        upload: {
            mode: "stream",
            durationMs,
            averageMbps,
            bufferBytes: STREAM_HIGH_WATER_MARK
        },
        ...describeV1Item(file, storage, destination, requestBaseUrl(req), uploaded.ai)
    });
}

async function createV1Folder(req, res, storage, pathOverride = "") {
    const requestedPath = pathOverride ||
        (typeof req.query.folder === "string" ? req.query.folder : "") ||
        (typeof req.body?.folder === "string" ? req.body.folder : "");
    const parts = folderParts(requestedPath);
    if (!parts.length) {
        throw fail(400, "Chưa nhập đường dẫn thư mục trong trường folder");
    }

    const folder = await resolveV1Folder(storage, parts, true);
    const folderPath = parts.join("/");
    await Promise.all([
        pool.query(
            `INSERT INTO drive_folders (drive_id, path) VALUES ($1, $2)
             ON CONFLICT (drive_id) DO UPDATE SET path = EXCLUDED.path`,
            [folder.id, `v1/${storage.key}/${folderPath}`]
        ),
        audit(req, `${storage.key}.folder.create`, folder.id, {
            storageFolderId: storage.folderId,
            folderPath
        })
    ]);

    res.json({
        success: true,
        id: folder.id,
        folderId: folder.id,
        folderName: parts.at(-1),
        folderPath: `/${folderPath}`,
        storagePath: `/${storage.key}/${folderPath}`,
        storage: storage.key,
        storageName: storage.label,
        storageFolderId: storage.folderId,
        folderUrl: `https://drive.google.com/drive/folders/${folder.id}`
    });
}

async function listV1ItemsRecursive(storage, baseUrl) {
    const queue = [{ id: storage.folderId, parts: [] }];
    const items = [];

    while (queue.length) {
        const location = queue.shift();
        const children = await listAll(
            `${quote(location.id)} in parents and trashed = false`
        );

        for (const child of children) {
            if (child.mimeType === FOLDER) {
                if (location.parts.length < MAX_DEPTH) {
                    queue.push({
                        id: child.id,
                        parts: [...location.parts, child.name]
                    });
                }
                continue;
            }
            if (storage.imageOnly && !TYPES.includes(child.mimeType)) continue;
            items.push(describeV1Item(child, storage, location, baseUrl));
        }
    }

    items.sort((left, right) =>
        (right.createdTime || "").localeCompare(left.createdTime || "")
    );
    return items;
}

function registerV1StorageRoutes(storage) {
    for (const uploadPath of storage.uploadPaths) {
        app.post(uploadPath, (req, res) => uploadV1Item(req, res, storage));
    }

    app.post(storage.createPath, (req, res) =>
        createV1Folder(req, res, storage)
    );
    app.post(`${storage.createPath}/folder`, (req, res) =>
        createV1Folder(req, res, storage)
    );
    app.post(
        new RegExp(`^${storage.createPath}/folder=(.+)$`),
        (req, res) => createV1Folder(req, res, storage, req.params[0])
    );

    app.get(storage.getPath, async (req, res) => {
        const { file, location } = await v1ManagedItem(storage, requiredV1Id(req));
        res.setHeader("Cache-Control", "private, no-store");
        res.json({
            success: true,
            ...describeV1Item(file, storage, location, requestBaseUrl(req))
        });
    });

    app.get(storage.allPath, async (req, res) => {
        const files = await listV1ItemsRecursive(storage, requestBaseUrl(req));

        res.setHeader("Cache-Control", "private, no-store");
        res.json({
            success: true,
            folderId: storage.folderId,
            folderName: storage.label,
            count: files.length,
            items: files
        });
    });

    app.get(storage.streamPath, async (req, res) => {
        const { file } = await v1ManagedItem(storage, requiredV1Id(req));
        await streamImage(file, req, res);
    });

    app.head(`${storage.streamPath}/:id`, async (req, res) => {
        const { file } = await v1ManagedItem(storage, requiredV1PathId(req));
        headMedia(file, res);
    });

    app.get(`${storage.streamPath}/:id`, async (req, res) => {
        const { file } = await v1ManagedItem(storage, requiredV1PathId(req));
        await streamImage(file, req, res);
    });

    app.get(storage.downloadPath, async (req, res) => {
        const { file } = await v1ManagedItem(storage, requiredV1Id(req));
        await streamImage(file, req, res, true);
    });

    app.delete(storage.deletePath, async (req, res) => {
        const { file, location } = await v1ManagedItem(storage, requiredV1Id(req));
        const metadata = describeV1Item(
            file,
            storage,
            location,
            requestBaseUrl(req)
        );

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
        await audit(req, `${storage.key}.delete`, file.id, {
            storageFolderId: storage.folderId,
            folderId: location.id,
            folderPath: location.parts.join("/"),
            fileName: file.name
        });

        res.json({
            success: true,
            deleted: true,
            message: `Đã chuyển ${file.name} vào thùng rác`,
            ...metadata
        });
    });
}

for (const storage of Object.values(V1_STORAGE)) {
    registerV1StorageRoutes(storage);
}

// Compatibility endpoint for existing web clients. The request is still
// streamed by Busboy, but the storage group is selected from ?group=file|web|
// minhchung|avatar. For large files, call this endpoint on the media service
// directly instead of proxying the multipart body through a Vercel Function.
app.post("/api/media-storage", async (req, res, next) => {
    try {
        const group = String(req.query.group || "file").trim().toLowerCase();
        const storage = V1_STORAGE[group];
        if (!storage) {
            throw fail(400, "group phải là minhchung, avatar, file hoặc web");
        }
        return await uploadV1Item(req, res, storage);
    } catch (error) {
        return next(error);
    }
});

app.get("/api", (req, res) => {

    res.json({

        name: "Google Drive Storage API",

        root: ROOT_NAME,

        endpoints: [

            "POST /api/v1/minhchung/create?folder=...",

            "POST /api/v1/minhchung/upload",

            "GET /api/v1/minhchung/get?id=...",

            "GET /api/v1/get/minhchung/all",

            "GET /api/v1/minhchung/stream/:id (public)",

            "DELETE /api/v1/minhchung/delete?id=...",

            "POST /api/v1/avatar/create?folder=...",

            "POST /api/v1/minhchung/avatar",

            "GET /api/v1/avatar/get?id=...",

            "GET /api/v1/get/avatar/all",

            "GET /api/v1/avatar/stream/:id (public)",

            "DELETE /api/v1/avatar/delete?id=...",

            "POST /api/v1/file/create?folder=...",

            "POST /api/v1/file/upload",

            "GET /api/v1/file/get?id=...",

            "GET /api/v1/get/file/all",

            "GET /api/v1/file/stream/:id (public)",

            "DELETE /api/v1/file/delete?id=...",

            "POST /api/v1/web/create?folder=...",

            "POST /api/v1/web/upload",

            "POST /api/media-storage?group=file&folder=...",

            "GET /api/v1/web/get?id=...",

            "GET /api/v1/get/web/all",

            "GET /api/v1/web/stream/:id (public)",

            "DELETE /api/v1/web/delete?id=...",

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

    dynamicUpload,

    async (req, res) => {

        const uploadedFile = Object.values(req.files || {})[0]?.[0];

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

        let file = await withUploadName(parentId, name, async finalName => {
            const { data } = await drive.files.create({
                requestBody: { name: finalName, parents: [parentId] },
                media: { mimeType, body: Readable.from(uploadedFile.buffer) },
                fields: FILE_FIELDS
            });
            return data;
        });

        res.locals.uploadedFile = file;
        const legacyScanner = createAiMetadataScanner();
        legacyScanner.observe(uploadedFile.buffer);
        const detection = mimeType.startsWith("image/")
            ? legacyScanner.result()
            : { ai: false, aiStatus: "not_applicable", aiSource: null, aiEvidence: null };
        file = await persistAiMetadata(file, detection);

        const folderPath = parts.join("/");
        await Promise.all([
            saveItemMetadata(file, folderPath),
            audit(req, "file.upload", file.id, {
                folder: folderPath,
                fileName: file.name,
                mimeType
            })
        ]);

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
    await streamImage(file, req, res);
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

    await streamImage(file, req, res);
});

// =====================================
// API DOWNLOAD TỆP
// =====================================

app.get("/api/download/:id", async (req, res) => {

    const { file } =
        await managedItem(req.params.id);

    await streamImage(file, req, res, true);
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
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get(["/docs", "/api-docs.html"], serveApiDocs);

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

const uploadPaths = new Set([
    "/api/upload", "/api/media-storage",
    ...Object.values(V1_STORAGE).flatMap(storage => storage.uploadPaths)
]);

function uploadError(err, status) {
    if (err.publicMessage || err.type === "entity.too.large") return null;
    if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") return null;
        if (err.code === "LIMIT_FILE_COUNT") return [400, "Mỗi yêu cầu chỉ được tải lên một tệp."];
        if (err.code === "LIMIT_UNEXPECTED_FILE") return [400, "Dùng trường file, image, anh, ảnh hoặc avatar để gửi tệp."];
        return [400, "Dữ liệu multipart vượt giới hạn số trường hoặc kích thước trường."];
    }
    if (/Unexpected end of (form|file)|Malformed part header|Multipart: Boundary not found/i.test(err.message)) {
        return [400, "Dữ liệu multipart bị thiếu hoặc sai định dạng. Hãy gửi lại toàn bộ tệp bằng FormData."];
    }
    const remote = err.response?.data?.error;
    const reason = remote?.errors?.[0]?.reason || err.errors?.[0]?.reason;
    if (reason === "storageQuotaExceeded") return [403, "Google Drive đã hết dung lượng. Hãy giải phóng dung lượng rồi thử lại."];
    if (status === 429 || ["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded"].includes(reason)) {
        return [429, "Đã vượt hạn mức yêu cầu Google Drive. Vui lòng thử lại sau."];
    }
    if (remote === "invalid_grant" || status === 401) return [502, "Máy chủ không thể xác thực Google Drive. Quản trị viên cần kiểm tra lại OAuth."];
    if (status === 403 || err.message?.startsWith("Không có quyền ghi vào thư mục")) {
        return [403, "Google Drive từ chối tải lên. Hãy kiểm tra quyền ghi của tài khoản kết nối trong thư mục đích."];
    }
    if (status === 404) return [404, "Không tìm thấy thư mục đích trên Google Drive hoặc tài khoản kết nối không có quyền truy cập."];
    if (["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ENOTFOUND"].includes(err.code) || err.response?.status >= 500) {
        return [503, "Kết nối đến dịch vụ lưu trữ bị gián đoạn. Hãy kiểm tra thư mục đích trước khi thử lại."];
    }
    return [status, "Không thể hoàn tất tải lên. Quản trị viên cần kiểm tra nhật ký máy chủ và kết nối Google Drive."];
}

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

    const isLimitFileSize = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
    const fileLimitMsg = "Tệp vượt quá giới hạn tải lên (2 GiB cho mỗi file).";
    const isJsonBodyLimit = err.type === "entity.too.large";

    const messages = {

        400: "Yêu cầu không hợp lệ",

        401: "Xác thực thất bại",

        403: "Không có quyền",

        404: "Không tìm thấy",

        413: isLimitFileSize
            ? fileLimitMsg
            : isJsonBodyLimit
                ? `Request JSON vượt quá giới hạn ${JSON_BODY_LIMIT}. Hãy upload bằng multipart/form-data.`
                : "Tệp quá lớn",

        429: "Vượt hạn mức API"
    };

    const saved = res.locals.uploadedFile;
    if (saved) {
        return res.status(500).json({
            success: false, fileName: saved.name, fileId: saved.id,
            error: `Google Drive đã lưu tệp "${saved.name}" nhưng máy chủ chưa hoàn tất ghi thông tin tệp. Hãy kiểm tra trước khi tải lại để tránh tạo bản sao.`
        });
    }
    if (req.method === "POST" && uploadPaths.has(req.path.toLowerCase().replace(/\/$/, ""))) {
        const detail = uploadError(err, status);
        if (detail) return res.status(detail[0]).json({ success: false, error: detail[1] });
    }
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

    for (const storage of Object.values(V1_STORAGE)) {
        const { data: folder } = await drive.files.get({
            fileId: storage.folderId,
            fields: "id,name,mimeType,trashed,capabilities(canAddChildren)"
        });
        if (
            folder.trashed ||
            folder.mimeType !== FOLDER ||
            !folder.capabilities?.canAddChildren
        ) {
            throw new Error(`Không có quyền ghi vào thư mục ${storage.label}`);
        }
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

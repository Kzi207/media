const test = require("node:test");
const assert = require("node:assert/strict");
const { google } = require("googleapis");
const { Pool } = require("pg");

test("upload names and public errors", async t => {
    for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "HOME_IMAGE_ID", "DATABASE_URL", "api_key"]) {
        process.env[key] = "test";
    }
    const files = [];
    const folder = { id: "rootFolder123", mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: true } };
    let driveError, dbError, nextId = 0;
    t.mock.method(Pool.prototype, "query", async () => {
        if (dbError) throw new Error("private database error");
        return { rows: [] };
    });
    t.mock.method(google.auth.OAuth2.prototype, "getAccessToken", async () => "test");
    t.mock.method(google, "drive", () => ({ files: {
        get: async () => ({ data: folder }),
        list: async ({ q }) => {
            if (driveError) throw driveError;
            const name = q.match(/name = '([^']+)'/)?.[1];
            return { data: { files: name === "KZII" ? [folder] : files.filter(f =>
                q.startsWith("'" + f.parents[0] + "'") && (!name || f.name === name)) } };
        },
        create: async ({ requestBody, media }) => {
            for await (const chunk of media.body) { /* consume upload */ }
            const file = { ...requestBody, mimeType: media.mimeType, id: "testFileId" + nextId++ };
            files.push(file);
            return { data: file };
        },
        update: async ({ fileId }) => ({ data: files.find(f => f.id === fileId) })
    } }));
    const server = require("./server").listen(0, "127.0.0.1");
    await require("node:events").once(server, "listening");
    t.after(() => server.close());
    async function upload(name, route = "/api/v1/file/upload", expected = 201) {
        const body = new FormData();
        body.append("file", new Blob(["hello"]), name);
        const res = await fetch("http://127.0.0.1:" + server.address().port + route, {
            method: "POST", headers: { "X-API-Key": "test" }, body, signal: AbortSignal.timeout(5000)
        });
        const json = await res.json();
        assert.equal(res.status, expected, JSON.stringify(json));
        return json;
    }
    const results = await Promise.all([1, 2, 3].map(() => upload("ảnh.jpg")));
    assert.deepEqual(results.map(r => r.fileName).sort(), ["ảnh (1).jpg", "ảnh (2).jpg", "ảnh.jpg"]);
    files.splice(1, 1);
    assert.equal((await upload("ảnh.jpg", "/api/media-storage")).fileName, "ảnh (1).jpg");
    for (const name of ["ảnh.jpg", "README", ".env"]) {
        assert.equal((await upload(name, "/api/upload")).fileName, name);
        assert.equal((await upload(name, "/api/upload")).fileName, name === "ảnh.jpg" ? "ảnh (1).jpg" : name + " (1)");
    }
    assert.match((await upload("bad.jpg", "/api/v1/avatar/upload", 415)).error, /JPEG/);
    driveError = { response: { status: 403, data: { error: { errors: [{ reason: "storageQuotaExceeded" }] } } } };
    assert.match((await upload("file.txt", undefined, 403)).error, /hết dung lượng/);
    driveError = null;
    dbError = true;
    const partial = await upload("file.txt", undefined, 500);
    assert.equal(partial.fileName, "file.txt");
    assert.match(partial.error, /đã lưu/);
    assert.doesNotMatch(partial.error, /private/);
});

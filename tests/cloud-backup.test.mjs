import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { decrypt, backupDue } from "../scripts/cloud-backup.mjs";

const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "scripts/cloud-backup.mjs");
const fixture = path.join(import.meta.dirname, "fixtures/cloud-backup-fetch.mjs");
const secret = " test-encryption-password-with-spaces ";
const token = "synthetic-token-only";

test("GitHub backup: persistent schedule, encrypted recovery, verification, failures and locking", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-cloud-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configDir = path.join(dir, "config");
  const configPath = path.join(configDir, "cloud-backup.json");
  const db = new DatabaseSync(path.join(dir, "store.db"));
  t.after(() => db.close());
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT, stock REAL)");
  db.prepare("INSERT INTO products VALUES (1, ?, 12.5)").run("منتج اختبار النسخ");
  const files = new Map();
  let requests = 0, writes = 0, branch = false, privateRepo = true, expired = false, losePutResponse = false;
  const server = createServer(async (req, res) => {
    requests++;
    const url = new URL(req.url, "http://localhost");
    const reply = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (expired || req.headers.authorization !== `Bearer ${token}`) return reply(401, { message: "Bad credentials" });
    if (url.pathname === "/repos/test/pos-backups") return reply(200, { private: privateRepo, size: 5 });
    if (url.pathname.includes("/branches/")) return reply(branch ? 200 : 404, branch ? { name: "db-backups" } : {});
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (url.pathname.endsWith("/git/trees")) return reply(201, { sha: "tree" });
    if (url.pathname.endsWith("/git/commits")) return reply(201, { sha: "commit" });
    if (url.pathname.endsWith("/git/refs")) { branch = true; return reply(201, { ref: body.ref }); }
    if (url.pathname.includes("/contents/")) {
      if (req.method === "PUT") {
        if (files.has(url.pathname)) return reply(422, { message: "File already exists" });
        assert.equal(body.branch, "db-backups");
        const blob = Buffer.from(body.content, "base64");
        files.set(url.pathname, { blob, sha: crypto.createHash("sha1").update(`blob ${blob.length}\0`).update(blob).digest("hex") });
        writes++;
        if (losePutResponse) { losePutResponse = false; return reply(500, { message: "Response lost after commit" }); }
        return reply(201, { content: { sha: files.get(url.pathname).sha } });
      }
      assert.equal(url.searchParams.get("ref"), "db-backups");
      const file = files.get(url.pathname);
      return file ? reply(200, { sha: file.sha }) : reply(404, {});
    }
    reply(404, { message: "Unexpected mock endpoint" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  function cli(args = [], input, rawInput) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", fixture, script, ...args], {
        cwd: root, env: {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
          POS_HOSTED: "1", POS_DATA_DIR: dir, POS_CONFIG_DIR: configDir,
          POS_TEST_GITHUB_URL: `http://127.0.0.1:${server.address().port}`,
        }, stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", code => resolve({ code, stdout, stderr }));
      child.stdin.end(rawInput ?? (input === undefined ? "" : JSON.stringify(input)));
    });
  }
  const config = () => JSON.parse(fs.readFileSync(configPath, "utf8"));
  const edit = patch => fs.writeFileSync(configPath, JSON.stringify({ ...config(), ...patch }));
  async function ok(args, input) {
    const result = await cli(args, input);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.ok(!result.stdout.includes(token));
    assert.ok(!result.stdout.includes(secret));
    return result;
  }

  await t.test("configuration persists across child restarts, status never returns secrets", async () => {
    await ok(["configure"], { repo: "test/pos-backups", token, password: secret, intervalHours: 6 });
    const st = JSON.parse((await ok(["status"])).stdout);
    assert.equal(st.configured, true);
    assert.equal(st.intervalHours, 6);
    assert.equal(st.hosted, true);
    assert.equal(st.lastVerifiedAt, null);
    assert.equal(st.overdue, true);
    assert.equal(st.password, undefined);
    assert.equal(st.token, undefined);
    await ok(["configure"], { intervalHours: 1, token: "", password: "" });
    assert.equal(config().token, token);
    assert.equal(config().password, secret);
    assert.equal(config().intervalHours, 1);
    const invalid = await cli(["configure"], { intervalHours: 0 });
    assert.notEqual(invalid.code, 0);
    assert.equal(config().intervalHours, 1);
  });
  await t.test("scheduled upload is a recoverable encrypted WAL snapshot", async () => {
    await ok(["--scheduled"]);
    assert.equal(writes, 1);
    const blob = [...files.values()][0].blob;
    assert.equal(blob.subarray(0, 8).toString(), "POSBAK01");
    assert.throws(() => decrypt(blob, "incorrect-password"), /Wrong password/);
    const tampered = Buffer.from(blob); tampered[tampered.length - 1] ^= 1;
    assert.throws(() => decrypt(tampered, secret), /Wrong password/);
    const recovered = path.join(dir, "recovered.db");
    const encryptedFile = path.join(dir, "download.db.gz.enc");
    fs.writeFileSync(encryptedFile, blob);
    const restored = await cli(["restore", encryptedFile, recovered], undefined, secret + "\n");
    assert.equal(restored.code, 0, restored.stdout + restored.stderr);
    assert.deepEqual(fs.readFileSync(recovered), zlib.gunzipSync(decrypt(blob, secret)));
    const copy = new DatabaseSync(recovered, { readOnly: true });
    try {
      assert.equal(copy.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.equal(copy.prepare("SELECT name FROM products").get().name, "منتج اختبار النسخ");
      assert.equal(copy.prepare("SELECT stock FROM products").get().stock, 12.5);
    } finally { copy.close(); }
    const st = JSON.parse((await ok(["status"])).stdout);
    assert.ok(st.lastVerifiedAt && st.lastUploadAt && st.nextBackupAt);
    assert.equal(st.lastSizeBytes, blob.length);
    assert.equal(st.overdue, false);
  });
  await t.test("restart respects due time; unchanged remote snapshot is checked", async () => {
    const before = requests;
    await ok(["--scheduled"]);
    assert.equal(requests, before);
    const oldUpload = config().lastUploadAt;
    edit({ lastVerifiedAt: "2020-01-01T00:00:00.000Z" });
    await ok(["--scheduled"]);
    assert.equal(writes, 1);
    assert.equal(config().lastUploadAt, oldUpload);
    assert.notEqual(config().lastVerifiedAt, "2020-01-01T00:00:00.000Z");
  });
  await t.test("deleted remote file is replaced, even with unchanged local data", async () => {
    files.clear();
    edit({ lastVerifiedAt: null });
    await ok(["--scheduled"]);
    assert.equal(writes, 2);
    assert.equal(files.size, 1);
  });
  await t.test("public repo and expired token fail visibly without false success", async () => {
    privateRepo = false;
    const publicResult = await cli(["--force"]);
    assert.notEqual(publicResult.code, 0);
    assert.match(config().lastError, /NOT private/);
    assert.equal(writes, 2);
    privateRepo = true; expired = true;
    const oldVerified = config().lastVerifiedAt;
    const expiredResult = await cli(["--scheduled"]);
    assert.notEqual(expiredResult.code, 0);
    assert.match(config().lastError, /401/);
    assert.equal(config().lastVerifiedAt, oldVerified);
    expired = false;
    await ok(["--scheduled"]);
    assert.equal(config().lastError, null);
    assert.equal(config().lastErrorAt, null);
  });
  await t.test("manual upload forces a new snapshot; retry handles a committed PUT with lost response", async () => {
    losePutResponse = true;
    await ok(["--force"]);
    assert.equal(writes, 3);
    assert.equal(config().lastError, null);
  });
  await t.test("active lock blocks concurrent config/upload; OS releases killed worker lock", async () => {
    const lock = path.join(configDir, "cloud-backup.lock");
    const guard = new DatabaseSync(lock);
    guard.exec("BEGIN IMMEDIATE");
    try {
      const result = await cli(["--force"]);
      assert.notEqual(result.code, 0);
      assert.match(result.stdout, /already running/);
      const configure = await cli(["configure"], { intervalHours: 24 });
      assert.notEqual(configure.code, 0);
      assert.equal(config().intervalHours, 1);
    } finally { guard.close(); }
    const child = spawn(process.execPath, ["-e", 'const db=new (require("node:sqlite").DatabaseSync)(process.argv[1]); db.exec("BEGIN IMMEDIATE"); console.log("locked"); setInterval(()=>{}, 1000);', lock], { stdio: ["ignore", "pipe", "ignore"] });
    await once(child.stdout, "data");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    await ok(["--scheduled"]);
  });
  await t.test("new repo/key cannot retain a misleading success from old backups", async () => {
    await ok(["configure"], { password: "new-encryption-key-for-future-backups" });
    const st = JSON.parse((await ok(["status"])).stdout);
    assert.equal(st.lastUploadAt, null);
    assert.equal(st.lastVerifiedAt, null);
    assert.equal(st.lastRemotePath, null);
  });
});

test("scheduler retries errors and is disabled without credentials", () => {
  assert.equal(backupDue({}), false);
  const cfg = { repo: "test/pos-backups", token, password: secret };
  assert.equal(backupDue(cfg), true);
  assert.equal(backupDue({ ...cfg, lastVerifiedAt: new Date().toISOString() }), false);
  assert.equal(backupDue({ ...cfg, lastVerifiedAt: new Date().toISOString(), lastError: "offline" }), true);
});

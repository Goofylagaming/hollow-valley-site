const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const session = require("express-session");

process.env.DB_PATH = ":memory:";
process.env.OWNER_STEAM_ID = "76561198038977506";
const { db } = require("../server/db");
const ownerRouter = require("../server/authOwner");
const totp = require("../server/services/totp");

test("TOTP matches the RFC 6238 SHA-1 vector and refuses replays", () => {
  const secret = totp.base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(totp.codeAt(secret, 1), "287082");
  assert.equal(totp.verify(secret, "287082", { now: 59_000 }), 1);
  assert.equal(totp.verify(secret, "287082", { now: 59_000, afterStep: 1 }), null);
  assert.equal(totp.verify(secret, "12345", { now: 59_000 }), null);
  assert.equal(totp.base32Decode(secret).toString(), "12345678901234567890");
});

test("owner can add, use and remove an authenticator code", async (t) => {
  db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(process.env.OWNER_STEAM_ID, "Owner");
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "test-session-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (req.session.userId) req.user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.userId);
    next();
  });
  app.post("/test-steam", (req, res) => {
    req.session.userId = db.prepare("SELECT id FROM users WHERE steam_id = ?").get(process.env.OWNER_STEAM_ID).id;
    req.session.steamVerifiedId = process.env.OWNER_STEAM_ID;
    req.session.steamVerifiedAt = Date.now();
    res.json({ ok: true });
  });
  app.use("/auth/owner", ownerRouter);
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(path, body, cookie) {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    return { response, json, cookie: response.headers.get("set-cookie")?.split(";")[0] || cookie };
  }
  const status = async () => (await fetch(`${base}/auth/owner/status`)).json();
  const credentials = { email: "owner@example.com", password: "very-long-owner-password-2026" };

  // Not Steam-verified: cannot start an authenticator.
  assert.equal((await post("/auth/owner/two-factor/new", {})).response.status, 403);

  let owner = await post("/test-steam", {});
  const started = await post("/auth/owner/two-factor/new", {}, owner.cookie);
  assert.equal(started.response.status, 200);
  assert.match(started.json.uri, /^otpauth:\/\/totp\//);
  const secret = started.json.secret;

  // A wrong code does not save anything and keeps the Steam verification.
  assert.equal((await post("/auth/owner/setup", { ...credentials, totpCode: "000000" }, owner.cookie)).response.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_logins").get().n, 0);

  const goodCode = totp.codeAt(secret, totp.currentStep());
  assert.equal((await post("/auth/owner/setup", { ...credentials, totpCode: goodCode }, owner.cookie)).response.status, 200);
  assert.equal((await status()).twoFactor, true);

  // Password alone is refused, without saying which part was wrong.
  const noCode = await post("/auth/owner/login", credentials);
  assert.equal(noCode.response.status, 401);
  assert.match(noCode.json.error, /authenticator code/);
  const wrongPassword = await post("/auth/owner/login", { ...credentials, password: "x".repeat(20), code: goodCode });
  assert.equal(wrongPassword.json.error, noCode.json.error);

  // The setup code was not stored as used, so a fresh code works once.
  const nextStep = totp.currentStep() + 1;
  const nextCode = totp.codeAt(secret, nextStep);
  assert.equal((await post("/auth/owner/login", { ...credentials, code: nextCode })).response.status, 200);
  assert.equal((await post("/auth/owner/login", { ...credentials, code: nextCode })).response.status, 401, "replayed code");

  // Resetting the password keeps the authenticator unless removal is ticked.
  owner = await post("/test-steam", {}, owner.cookie);
  assert.equal((await post("/auth/owner/setup", credentials, owner.cookie)).response.status, 200);
  assert.equal((await status()).twoFactor, true);
  owner = await post("/test-steam", {}, owner.cookie);
  assert.equal((await post("/auth/owner/setup", { ...credentials, removeTwoFactor: true }, owner.cookie)).response.status, 200);
  assert.equal((await status()).twoFactor, false);
  assert.equal((await post("/auth/owner/login", credentials)).response.status, 200);
});

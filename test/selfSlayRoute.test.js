const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/selfSlay");

const STEAM = "76561198000000001";

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/self-slay", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/self-slay`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

test("self-slay requires a signed-in user", async (t) => {
  const url = await withServer(t, null);
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
});

test("a user without a linked Steam account sees it switched off", async (t) => {
  const url = await withServer(t, { id: 1, steam_id: null });
  const body = await (await fetch(url)).json();
  assert.equal(body.enabled, false);
  assert.equal(body.steamLinked, false);
});

test("the session Steam ID is used, never one from the browser", async (t) => {
  let seen = null;
  stub(t, "requestSelfSlay", async (args) => {
    seen = args;
    return { ok: true, request: { status: "confirmed", message: "Self-slay applied to Rex." } };
  });
  const url = await withServer(t, { id: 1, steam_id: STEAM });
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true, steamId: "76561198999999999", supporter: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(seen.steamId, STEAM);
  assert.equal(seen.supporter, false);
});

test("a request without explicit confirmation is refused", async (t) => {
  let called = false;
  stub(t, "requestSelfSlay", async () => { called = true; return {}; });
  const url = await withServer(t, { id: 1, steam_id: STEAM });
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("automation refusals keep their status and state", async (t) => {
  stub(t, "requestSelfSlay", async () => {
    const error = new Error("Self-slay is on cooldown.");
    error.status = 429;
    error.payload = { error: "Self-slay is on cooldown.", code: "SELF_SLAY_COOLDOWN", state: { reason: "cooldown" } };
    throw error;
  });
  const url = await withServer(t, { id: 1, steam_id: STEAM });
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(response.status, 429);
  const body = await response.json();
  assert.equal(body.code, "SELF_SLAY_COOLDOWN");
  assert.equal(body.state.reason, "cooldown");
});

test("the page loads the self-slay panel hidden by default", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "mydinos.html"), "utf8");
  assert.match(html, /<section id="self-slay-panel"[^>]*hidden>/);
  assert.match(html, /\/assets\/self-slay\.js\?v=1/);
});

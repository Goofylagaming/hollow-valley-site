const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/privateMessages");

const ADMIN = "76561198000000951";

async function withServer(t, user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/private-messages", router);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/private-messages`;
}

function stub(t, fn) {
  const original = automation.privateMessages;
  automation.privateMessages = fn;
  t.after(() => { automation.privateMessages = original; });
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("message tools are staff-only", async (t) => {
  stub(t, async () => ({ ok: true }));
  const url = await withServer(t, { id: 1, steam_id: ADMIN });
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await post(`${url}/test`)).status, 403);
  assert.equal((await post(`${url}/probe`)).status, 403);
});

test("a test always goes to the admin's own Steam ID, whatever the browser sends", async (t) => {
  const calls = [];
  stub(t, async (action, body) => { calls.push({ action, body }); return { ok: true, result: "sent via SendNewChatMessage" }; });
  const url = await withServer(t, { id: 2, steam_id: ADMIN, is_admin: 1 });
  const response = await post(`${url}/test`, { steamId: "76561198000000999", style: "chat", text: "hello" });
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], { action: "test", body: { steamId: ADMIN, style: "chat", text: "hello" } });
  await post(`${url}/probe`, { steamId: "76561198000000999" });
  assert.deepEqual(calls[1], { action: "probe", body: { steamId: ADMIN } });
});

test("an admin without a linked Steam account is refused", async (t) => {
  stub(t, async () => ({ ok: true }));
  const url = await withServer(t, { id: 3, is_admin: 1 });
  assert.equal((await post(`${url}/test`)).status, 400);
});

test("the quests page shows the streak and staff tools without adding scripts", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const html = read("public/quests.html");
  const js = read("public/assets/quests.js");
  assert.match(html, /id="quest-streak"[^>]*hidden/);
  assert.match(html, /id="quest-messages-staff"[^>]*hidden/);
  assert.match(html, /quests\.js\?v=10/);
  assert.match(js, /if \(!panel \|\| !me\?\.user\?\.is_admin\) return;/);
  assert.match(js, /Missing one day pauses your streak; missing two resets it\./);
  assert.match(read("server/index.js"), /app\.use\("\/api\/private-messages", privateMessagesRouter\)/);
});

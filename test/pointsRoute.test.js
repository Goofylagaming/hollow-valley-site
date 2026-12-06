const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/points");

const PLAYER = "76561198000000801";
const OTHER = "76561198000000802";

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/points", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/points`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("points need a signed-in, Steam-linked player", async (t) => {
  assert.equal((await fetch(await withServer(t, null))).status, 401);
  assert.equal((await fetch(await withServer(t, { id: 1, steam_id: null }))).status, 400);
});

test("every points action uses the session Steam ID", async (t) => {
  const calls = [];
  stub(t, "getPoints", async (steam) => { calls.push(["state", steam]); return { enabled: true }; });
  stub(t, "pointsAction", async (action, body) => { calls.push([action, body.steamId]); return { ok: true }; });
  const url = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await post(`${url}/convert`, { points: 10, confirm: true, steamId: OTHER })).status, 200);
  assert.equal((await post(`${url}/crate`, { family: "valley", steamId: OTHER })).status, 200);
  assert.equal((await post(`${url}/skin`, { presetId: "sunset", steamId: OTHER })).status, 200);
  assert.deepEqual(calls, [["state", PLAYER], ["convert", PLAYER], ["crate", PLAYER], ["skin", PLAYER]]);
});

test("converting needs explicit confirmation because it cannot be reversed", async (t) => {
  let called = false;
  stub(t, "pointsAction", async () => { called = true; return {}; });
  const response = await post(`${await withServer(t, { id: 1, steam_id: PLAYER })}/convert`, { points: 10 });
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("automation refusals keep their status and code", async (t) => {
  stub(t, "pointsAction", async () => {
    const error = new Error("You can convert up to 500 points a day (0 left today).");
    error.status = 429;
    error.payload = { error: error.message, code: "CONVERT_DAILY_LIMIT" };
    throw error;
  });
  const response = await post(`${await withServer(t, { id: 1, steam_id: PLAYER })}/convert`, { points: 10, confirm: true });
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, "CONVERT_DAILY_LIMIT");
});

test("the wallet, skins and groups pages carry the points controls", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("public/wallet.html"), /\/assets\/valley-points\.js\?v=1/);
  assert.match(read("public/assets/valley-points.js"), /if \(!s\.enabled\) \{ panel\.hidden = true; return; \}/);
  assert.match(read("public/assets/skins.js"), /pointsState\?\.enabled && price > 0/);
  assert.match(read("public/assets/groups.js"), /data-pay="points"/);
});

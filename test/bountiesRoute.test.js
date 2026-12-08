const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/bounties");

const PLAYER = "76561198000000501";
const ADMIN = "76561198000000502";
const TARGET = "76561198000000503";
const BOUNTY = "0f8fad5b-d9cb-469f-a165-70867728950e";

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/bounties", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/bounties`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("anyone can see the board; signed-in viewers are identified", async (t) => {
  const seen = [];
  stub(t, "listBounties", async (viewer) => { seen.push(viewer); return { state: { enabled: true }, open: [], recent: [] }; });
  assert.equal((await fetch(await withServer(t, null))).status, 200);
  assert.equal((await fetch(await withServer(t, { id: 1, steam_id: PLAYER }))).status, 200);
  assert.deepEqual(seen, [null, PLAYER]);
});

test("placing a bounty needs sign-in, Steam, a target and confirmation, and uses the session Steam ID", async (t) => {
  let args = null;
  stub(t, "placeBounty", async (value) => { args = value; return { ok: true }; });
  assert.equal((await post(await withServer(t, null), {})).status, 401);
  assert.equal((await post(await withServer(t, { id: 1, steam_id: null }), { targetSteamId: TARGET, confirm: true })).status, 400);
  const url = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await post(url, { amount: 200, confirm: true })).status, 400);
  assert.equal((await post(url, { targetSteamId: TARGET, amount: 200 })).status, 400);
  assert.equal(args, null);
  assert.equal((await post(url, { targetSteamId: TARGET, amount: 200, confirm: true, steamId: ADMIN })).status, 200);
  assert.equal(args.steamId, PLAYER);
  assert.equal(args.targetSteamId, TARGET);
  assert.match(args.idempotencyKey, /^bounty:/);
});

test("staff bounty routes need an admin", async (t) => {
  let staffArgs = null;
  let cancelArgs = null;
  stub(t, "placeStaffBounty", async (value) => { staffArgs = value; return { ok: true }; });
  stub(t, "cancelBounty", async (id, value) => { cancelArgs = { id, ...value }; return { ok: true }; });
  stub(t, "listStaffBounties", async () => ({ bounties: [] }));
  const playerUrl = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await fetch(`${playerUrl}/admin/all`)).status, 403);
  assert.equal((await post(`${playerUrl}/admin`, { targetSteamId: TARGET, amount: 100 })).status, 403);
  assert.equal((await post(`${playerUrl}/admin/${BOUNTY}/cancel`)).status, 403);
  const adminUrl = await withServer(t, { id: 2, steam_id: ADMIN, is_admin: 1 });
  assert.equal((await post(`${adminUrl}/admin`, { targetSteamId: TARGET, amount: 1000, note: "Event" })).status, 200);
  assert.equal(staffArgs.steamId, ADMIN);
  assert.equal(staffArgs.note, "Event");
  assert.equal((await post(`${adminUrl}/admin/${BOUNTY}/cancel`)).status, 200);
  assert.deepEqual(cancelArgs, { id: BOUNTY, steamId: ADMIN });
});

test("automation refusals keep their status and code", async (t) => {
  stub(t, "placeBounty", async () => {
    const error = new Error("You do not have enough Valley Coin for that bounty.");
    error.status = 402;
    error.payload = { error: error.message, code: "INSUFFICIENT_FUNDS" };
    throw error;
  });
  const response = await post(await withServer(t, { id: 1, steam_id: PLAYER }), { targetSteamId: TARGET, amount: 200, confirm: true });
  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, "INSUFFICIENT_FUNDS");
});

test("the bounty page and leaderboard link are wired up and hidden until enabled", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("public/bounties.html"), /\/assets\/bounties\.js\?v=1/);
  assert.match(read("public/bounties.html"), /<div id="bounty-app" hidden>/);
  assert.match(read("public/leaderboard.html"), /<p id="leaderboard-bounty-link" hidden>/);
  assert.match(read("public/assets/home-roadmap.js"), /5: \{ status: '(building|partial|complete)'/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const { db } = require("../server/db");
const groups = require("../server/groupsStore");
const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/teleport");

const OWNER = "76561198000000101";
const MEMBER = "76561198000000102";
const OUTSIDER = "76561198000000103";
const LONER = "76561198000000104";

for (const [steam, name] of [[OWNER, "Owner"], [MEMBER, "Member"], [OUTSIDER, "Outsider"], [LONER, "Loner"]]) {
  db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steam, name);
}
const created = groups.createGroup(OWNER, "Teleport Testers");
groups.invite(OWNER, MEMBER);
const invite = groups.getState(MEMBER).incoming[0];
groups.actOnInvite(MEMBER, invite.id, "accept");
groups.createGroup(OUTSIDER, "Other Pack");
const GROUP_ID = created.current.id;

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/teleport", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/teleport`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

function post(url, body) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("teleport requires a signed-in user", async (t) => {
  const url = await withServer(t, null);
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await post(url, {})).status, 401);
});

test("a user without a linked Steam account sees teleport switched off", async (t) => {
  const url = await withServer(t, { id: 1, steam_id: null });
  const body = await (await fetch(url)).json();
  assert.equal(body.enabled, false);
  assert.equal(body.steamLinked, false);
});

test("a group member can teleport to another member of the same group", async (t) => {
  let seen = null;
  stub(t, "requestTeleport", async (args) => {
    seen = args;
    return { ok: true, request: { status: "confirmed", message: "Teleported your Rex to your group member." } };
  });
  const url = await withServer(t, { id: 2, steam_id: MEMBER });
  const response = await post(url, { confirm: true, targetSteamId: OWNER, steamId: OUTSIDER });
  assert.equal(response.status, 200);
  assert.deepEqual(seen, { steamId: MEMBER, targetSteamId: OWNER, groupId: GROUP_ID, payWith: "coins", supporterTier: null });
});

test("teleporting to a player outside your group is refused before automation", async (t) => {
  let called = false;
  stub(t, "requestTeleport", async () => { called = true; return {}; });
  const url = await withServer(t, { id: 2, steam_id: MEMBER });
  const response = await post(url, { confirm: true, targetSteamId: OUTSIDER });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /own group/);
  assert.equal(called, false);
});

test("a player without a group cannot teleport", async (t) => {
  let called = false;
  stub(t, "requestTeleport", async () => { called = true; return {}; });
  const url = await withServer(t, { id: 4, steam_id: LONER });
  const response = await post(url, { confirm: true, targetSteamId: OWNER });
  assert.equal(response.status, 403);
  assert.equal(called, false);
});

test("teleport needs explicit confirmation, a valid target and not yourself", async (t) => {
  let called = false;
  stub(t, "requestTeleport", async () => { called = true; return {}; });
  const url = await withServer(t, { id: 2, steam_id: MEMBER });
  assert.equal((await post(url, { targetSteamId: OWNER })).status, 400);
  assert.equal((await post(url, { confirm: true, targetSteamId: "123" })).status, 400);
  assert.equal((await post(url, { confirm: true, targetSteamId: MEMBER })).status, 400);
  assert.equal(called, false);
});

test("automation refusals keep their status and refund details", async (t) => {
  stub(t, "requestTeleport", async () => {
    const error = new Error("Your group member is not connected to the server.");
    error.status = 409;
    error.payload = { error: error.message, code: "TELEPORT_FAILED", refunded: true };
    throw error;
  });
  const url = await withServer(t, { id: 1, steam_id: OWNER });
  const response = await post(url, { confirm: true, targetSteamId: MEMBER });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "TELEPORT_FAILED");
  assert.equal(body.refunded, true);
});

test("the Groups page only shows teleport when the service reports it enabled", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "assets", "groups.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "groups.html"), "utf8");
  assert.match(js, /if\(!teleport\|\|!teleport\.enabled\|\|user\.steamId===steam\)return "";/);
  assert.match(js, /"\/api\/teleport",\{method:"POST"/);
  assert.match(html, /\/assets\/groups\.js\?v=6/);
});

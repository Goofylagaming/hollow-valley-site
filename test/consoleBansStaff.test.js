const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.DB_PATH = ":memory:";
process.env.OWNER_STEAM_ID = "76561198000000001";
const OWNER = "76561198000000001";
const STAFF = "76561198000000002";
const PLAYER = "76561198000000003";

const bans = require("../server/services/playerBans");
const access = require("../server/services/consoleAccess");

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { const id = req.get("x-test-user"); req.user = id ? { steam_id: id } : null; next(); });
  a.use("/api/console", access.requireConsole(), require("../server/routes/consoleTeam"));
  return a;
}
function listen(a) { return new Promise((r) => { const s = a.listen(0, "127.0.0.1", () => r(s)); }); }
async function call(server, user, path, body) {
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { "x-test-user": user || "" };
  if (body !== undefined) Object.assign(headers, { "content-type": "application/json", origin: base, "x-hv-console-action": "console-team-v1" });
  const res = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
function withEnv(t, vars) {
  const old = {};
  for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

test("strike ladder parses and falls back to the default on bad input", () => {
  assert.deepEqual(bans.parseLadder("2:60, 4:0"), [{ strikes: 2, minutes: 60 }, { strikes: 4, minutes: 0 }]);
  assert.equal(bans.parseLadder("nonsense")[0].strikes, 3);
  assert.equal(bans.parseLadder(undefined).length, 3);
});

test("bans and strikes refuse to work while switched off", () => {
  assert.throws(() => bans.ban({ steamId: PLAYER, reason: "x", minutes: 60, by: OWNER }, { env: {} }), /switched off/);
  assert.throws(() => bans.strike({ steamId: PLAYER, reason: "x", by: OWNER }, { env: {} }), /switched off/);
  assert.deepEqual(bans.enforce([PLAYER], { queueKick: () => assert.fail("no kick"), env: {} }), []);
});

test("timed ban ends on its own, can be lifted, and permanent wins over timed", () => {
  const env = { PLAYER_BANS_ENABLED: "1" };
  const now = Date.parse("2026-12-07T00:00:00Z");
  const target = "76561198000000010";
  const timed = bans.ban({ steamId: target, reason: "Spawn camping", minutes: 60, by: OWNER }, { now, env });
  assert.equal(timed.active, true);
  assert.equal(bans.activeBan(target, { now: now + 61 * 60_000 }), null);
  const perm = bans.ban({ steamId: target, reason: "Cheating", minutes: 0, by: OWNER }, { now, env });
  assert.equal(bans.activeBan(target, { now: now + 1000 }).id, perm.id);
  bans.unban({ banId: perm.id, reason: "Appeal accepted", by: OWNER }, { now: now + 2000, env });
  assert.equal(bans.activeBan(target, { now: now + 3000 }).id, timed.id);
  assert.throws(() => bans.unban({ banId: perm.id, reason: "again", by: OWNER }, { now: now + 4000, env }), /already ended/);
});

test("strikes expire and the ladder adds escalating bans", () => {
  const env = { PLAYER_BANS_ENABLED: "1", STRIKE_LADDER: "2:60,3:0", STRIKE_EXPIRY_DAYS: "30" };
  const target = "76561198000000011";
  const now = Date.parse("2026-12-07T00:00:00Z");
  assert.equal(bans.strike({ steamId: target, reason: "one", by: OWNER }, { now, env }).autoBan, null);
  const second = bans.strike({ steamId: target, reason: "two", by: OWNER }, { now: now + 1, env });
  assert.equal(second.activeStrikes, 2);
  assert.equal(second.autoBan.permanent, false);
  const third = bans.strike({ steamId: target, reason: "three", by: OWNER }, { now: now + 2, env });
  assert.equal(third.autoBan.permanent, true);
  // Old strikes fall away after the expiry window.
  const later = "76561198000000012";
  bans.strike({ steamId: later, reason: "old", by: OWNER }, { now, env });
  const fresh = bans.strike({ steamId: later, reason: "new", by: OWNER }, { now: now + 31 * 24 * 3600_000, env });
  assert.equal(fresh.activeStrikes, 1);
  assert.equal(fresh.autoBan, null);
});

test("enforcer kicks banned players once per retry window and skips everyone else", () => {
  const env = { PLAYER_BANS_ENABLED: "1" };
  const target = "76561198000000013";
  const now = Date.now();
  bans.ban({ steamId: target, reason: "Toxic", minutes: 1440, by: OWNER }, { now, env });
  const kicks = [];
  const queueKick = (id, reason) => kicks.push([id, reason]);
  assert.deepEqual(bans.enforce([{ steamId: target }, { steamId: "76561198000000099" }], { queueKick, now, env }), [target]);
  assert.match(kicks[0][1], /^Banned until /);
  assert.deepEqual(bans.enforce([{ steamId: target }], { queueKick, now: now + 10_000, env }), []);
  assert.deepEqual(bans.enforce([{ steamId: target }], { queueKick, now: now + 61_000, env }), [target]);
});

test("console API: strangers get 404, staff only when switched on, and each role keeps to its permissions", async (t) => {
  withEnv(t, { PLAYER_BANS_ENABLED: "1", CONSOLE_STAFF_ENABLED: null });
  const server = await listen(app());
  t.after(() => new Promise((r) => server.close(r)));

  assert.equal((await call(server, PLAYER, "/api/console/me")).status, 404);
  const ownerMe = await call(server, OWNER, "/api/console/me");
  assert.equal(ownerMe.body.owner, true);

  // Owner adds a helper while staff access is still off: the helper can't get in yet.
  const added = await call(server, OWNER, "/api/console/staff", { steamId: STAFF, name: "Rex Helper", role: "helper" });
  assert.equal(added.status, 201);
  assert.equal((await call(server, STAFF, "/api/console/me")).status, 404);

  process.env.CONSOLE_STAFF_ENABLED = "1";
  const helper = await call(server, STAFF, "/api/console/me");
  assert.equal(helper.status, 200);
  assert.equal(helper.body.role, "helper");

  // Helpers may strike but not ban, kick or manage staff.
  assert.equal((await call(server, STAFF, "/api/console/strikes", { steamId: PLAYER, reason: "Rule 3" })).status, 201);
  assert.equal((await call(server, STAFF, "/api/console/bans", { steamId: PLAYER, reason: "x", minutes: 60 })).status, 403);
  assert.equal((await call(server, STAFF, "/api/console/jobs", { action: "kick", params: { steamId: PLAYER } })).status, 403);
  assert.equal((await call(server, STAFF, "/api/console/staff", { steamId: PLAYER, name: "x", role: "admin" })).status, 403);
  assert.equal((await call(server, STAFF, "/api/console/audit")).status, 403);

  // Writes need the console header and a same-origin request.
  const base = "http://127.0.0.1:" + server.address().port;
  const forged = await fetch(base + "/api/console/strikes", { method: "POST", headers: { "x-test-user": STAFF, "content-type": "application/json", origin: "https://evil.example" , "x-hv-console-action": "console-team-v1" }, body: JSON.stringify({ steamId: PLAYER, reason: "x" }) });
  assert.equal(forged.status, 403);

  // Duty and the action log.
  const duty = await call(server, STAFF, "/api/console/duty", { on: true });
  assert.equal(duty.body.onDuty[0].steamId, STAFF);
  const log = await call(server, OWNER, "/api/console/audit");
  const actions = log.body.entries.map((e) => e.action);
  for (const a of ["staff_set", "strike", "duty_on"]) assert.ok(actions.includes(a), a);

  // Removing a member closes their duty and their access.
  assert.equal((await call(server, OWNER, `/api/console/staff/${STAFF}/remove`, {})).status, 200);
  assert.equal((await call(server, STAFF, "/api/console/me")).status, 404);
  assert.equal(access.dutyBoard().onDuty.length, 0);
});

test("custom roles accept only known permissions", () => {
  const owner = access.accessFor({ steam_id: OWNER });
  assert.throws(() => access.addStaff(owner, { steamId: STAFF, name: "x", role: "custom", permissions: ["finance.read"] }), /Unknown permission/);
  const m = access.addStaff(owner, { steamId: STAFF, name: "x", role: "custom", permissions: ["players.kick"] });
  assert.deepEqual(m.permissions, ["players.kick"]);
  assert.throws(() => access.addStaff({ steamId: STAFF, owner: false }, { steamId: PLAYER, name: "x", role: "admin" }), /Only the owner/);
});

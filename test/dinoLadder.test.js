const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
const world = require("../server/services/worldWatch");
const ladder = require("../server/services/dinoLadder");

const A = "76561198000000301";
const B = "76561198000000302";
const SEC = 1000; const MIN = 60 * SEC;
const ch = (steamId, species, growth) => ({ steamId, name: "P" + steamId.slice(-3), species, growth, health: 1000, location: { x: 0, y: 0, z: 0 } });

function setup({ online = true } = {}) {
  world._reset();
  for (const t of ["world_lives", "ladder_settings", "ladder_members", "ladder_growth", "ladder_grows", "ladder_unlocks", "ladder_holds"]) db.exec(`DELETE FROM ${t}`);
  const calls = [];
  const box = { calls, online, now: 1_800_000_000_000 };
  const rec = (kind) => (...args) => { if (!box.online) return null; calls.push([kind, ...args]); return { id: "job" }; };
  const actions = { message: rec("message"), slay: rec("slay"), credit: async (a) => { calls.push(["credit", a]); } };
  // One live sample, `ms` after the last one.
  box.see = (chars, ms = 10 * SEC) => {
    box.now += ms;
    return world.tick({ state: { online: true, characters: chars, players: [] }, now: box.now, env: {}, actions, features: [ladder] });
  };
  // Grow a dinosaur from hatchling to adult the honest way.
  box.grow = async (steamId, species) => { for (let g = 0; g <= 100; g += 4) await box.see([ch(steamId, species, g / 100)]); };
  box.of = (kind) => calls.filter((c) => c[0] === kind);
  return box;
}

test("compulsory: a new apex is warned, then removed; small dinosaurs and ones already alive are left alone", async () => {
  const t = setup();
  await t.see([ch(A, "Tyrannosaurus", 0.1)]);
  ladder.setMode("compulsory", t.now + 1);
  const both = (g) => [ch(A, "Tyrannosaurus", 0.1 + g), ch(B, "Triceratops", g)];
  await t.see(both(0.01));
  assert.deepEqual(t.of("message").map((c) => c[1]), [B], "A's Rex was alive before the switch");
  for (let i = 0; i < 17; i++) await t.see(both(0.01));
  assert.equal(t.of("slay").length, 0, "not before the 3 minutes are up");
  assert.equal(t.of("message").length, 2, "a final one minute warning");
  await t.see(both(0.01));
  assert.deepEqual(t.of("slay").map((c) => c[1]), [B]);
  // B switches to something small: nothing more happens.
  const calls = t.calls.length;
  for (let i = 0; i < 30; i++) await t.see([ch(B, "Dryosaurus", 0.01)]);
  assert.equal(t.calls.length, calls);
  assert.equal(ladder.staffList().holds[0].outcome, "removed");
});

test("picking the same apex again after a removal starts a fresh warning, every time", async () => {
  const t = setup();
  ladder.setMode("compulsory", t.now);
  for (let i = 0; i < 6 * 15; i++) await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  const kinds = t.calls.map((c) => c[0]);
  assert.ok(t.of("slay").length >= 3);
  for (let i = 1; i < kinds.length; i++) assert.notDeepEqual([kinds[i - 1], kinds[i]], ["slay", "slay"], "always a warning between removals");
});

test("nobody is removed without a warning, and logging back in warns again first", async () => {
  const t = setup({ online: false });
  ladder.setMode("compulsory", t.now);
  for (let i = 0; i < 30; i++) await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  assert.equal(ladder.staffList().holds.length, 0, "agent offline: the clock never started");
  t.online = true;
  await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  await t.see([], 20 * MIN);
  await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  assert.deepEqual(t.calls.map((c) => c[0]), ["message", "message"]);
  for (let i = 0; i < 6; i++) await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  assert.equal(t.of("slay").length, 1);
});

test("growing your way up: one tier 1 opens tier 2, two tier 2s open tier 3, coins paid once", async () => {
  const t = setup();
  ladder.setMode("compulsory", t.now);
  await t.grow(A, "Dryosaurus");
  assert.equal(ladder.unlockedTier(A), 2);
  await t.see([ch(A, "Dryosaurus", 1)], MIN);
  await t.grow(A, "Carnotaurus");
  assert.equal(ladder.unlockedTier(A), 2);
  assert.deepEqual(ladder.state(A).me.next, { tier: 3, done: 1, need: 2 });
  await t.grow(A, "Carnotaurus"); // died or entombed, and grown again
  assert.equal(ladder.unlockedTier(A), 3);
  await t.grow(A, "Tyrannosaurus");
  assert.equal(t.of("slay").length, 0);
  assert.deepEqual(t.of("credit").map((c) => [c[1].amount, c[1].rewardKey]), [[2000, `ladder:2:${A}`], [5000, `ladder:3:${A}`]]);
  // Taken away by staff and earned again: no second payout.
  ladder.setPlayerTier(A, 1);
  assert.equal(ladder.unlockedTier(A), 1);
  await t.grow(A, "Troodon");
  assert.equal(ladder.unlockedTier(A), 2);
  assert.equal(t.of("credit").length, 2);
});

test("bought growth and apexes grown while the ladder is off don't count; a stored dinosaur you grew does", async () => {
  const t = setup();
  await t.see([ch(A, "Dryosaurus", 0.02)]);
  await t.see([ch(A, "Dryosaurus", 0.9)]); // a bought one brought out of storage
  for (const g of [0.94, 0.98, 1]) await t.see([ch(A, "Dryosaurus", g)]);
  assert.equal(ladder.unlockedTier(A), 1);
  await t.grow(A, "Tyrannosaurus");
  assert.equal(ladder.unlockedTier(A), 1);
  for (let g = 0; g <= 60; g += 4) await t.see([ch(B, "Gallimimus", g / 100)]);
  for (let i = 0; i < 5; i++) await t.see([ch(B, "Troodon", 0.02)]);
  for (let g = 60; g <= 100; g += 4) await t.see([ch(B, "Gallimimus", g / 100)]);
  assert.equal(ladder.unlockedTier(B), 2);
  assert.equal(t.calls.length, 0, "no messages or coins while off");
});

test("opt-in limits only players who joined; off limits nobody", async () => {
  const t = setup();
  assert.throws(() => ladder.join({ steam_id: A }), /opt-in/);
  ladder.setMode("optin", t.now);
  ladder.join({ steam_id: A }, t.now);
  const apexes = [ch(A, "Tyrannosaurus", 0.01), ch(B, "Tyrannosaurus", 0.01)];
  await t.see(apexes);
  assert.deepEqual(t.of("message").map((c) => c[1]), [A]);
  ladder.setMode("off", t.now + 1);
  for (let i = 0; i < 30; i++) await t.see(apexes);
  assert.equal(t.of("slay").length, 0);
  ladder.setMode("compulsory", t.now + 1);
  for (let i = 0; i < 30; i++) await t.see(apexes);
  assert.equal(t.of("slay").length, 0, "both were alive before it became compulsory");
  assert.throws(() => ladder.leave(A), /everyone/);
});

test("dinosaurs grown before the ladder existed count once", async () => {
  const t = setup();
  const life = db.prepare("INSERT INTO world_lives (id, steam_id, species, started_at_ms, known_start, first_growth, last_growth, last_seen_ms, ended_at_ms) VALUES (?,?,?,?,1,?,?,?,?)");
  life.run("old-1", A, "Triceratops", 1, 0.01, 1, 2, 3);
  life.run("old-2", B, "Triceratops", 1, 0.95, 1, 2, 3);
  await t.see([]); await t.see([]);
  assert.equal(ladder.unlockedTier(A), 3);
  assert.equal(ladder.unlockedTier(B), 1, "only the last 5% was theirs");
  assert.equal(t.of("credit").length, 0);
});

test("settings and tiers are checked", () => {
  setup();
  assert.throws(() => ladder.setMode("on"), /off, opt-in/);
  assert.throws(() => ladder.saveSettings({ need2: 2, graceMinutes: 0 }), /2 to 15/);
  assert.equal(ladder.settings().need2, 1, "nothing saved when one value is wrong");
  assert.equal(ladder.saveSettings({ need3: "3" }).need3, 3);
  ladder.setTier("Allosaurus", 2);
  assert.equal(ladder.tierOf("BP_Allosaurus_C"), 2);
  assert.equal(ladder.tierOf("Somethingnewosaurus"), 1);
  assert.throws(() => ladder.setTier("Dragon", 1), /list/);
  assert.equal(ladder.tierList().flatMap((x) => x.species).length, require("../server/data/species.json").length);
});

test("storage: a locked dinosaur stays parked, an open one comes out", async () => {
  const t = setup();
  const automation = require("../server/services/automationWebsiteClient");
  const asked = [];
  const real = { list: automation.listStoredDinos, act: automation.requestDinoAction };
  automation.listStoredDinos = async () => ({ dinos: [{ slot: "rex1", species: "Tyrannosaurus" }, { slot: "dryo1", species: "Dryosaurus" }] });
  automation.requestDinoAction = async (_a, { slot }) => { asked.push(slot); return { request: { id: "r1" } }; };
  const app = express();
  app.use((req, _res, next) => { req.user = { steam_id: A }; next(); });
  app.use("/api/mydinos", require("../server/routes/mydinos"));
  const server = http.createServer(app).listen(0);
  const redeem = (slot) => fetch(`http://127.0.0.1:${server.address().port}/api/mydinos/stored/${slot}/redeem`, { method: "POST" });
  try {
    ladder.setMode("compulsory", t.now);
    const locked = await redeem("rex1");
    assert.equal(locked.status, 403);
    assert.match((await locked.json()).error, /stays safe in storage/);
    assert.equal((await redeem("dryo1")).status, 202);
    assert.equal((await redeem("gone")).status, 404);
    ladder.setMode("off");
    assert.equal((await redeem("rex1")).status, 202);
    assert.deepEqual(asked, ["dryo1", "rex1"]);
  } finally {
    server.close();
    Object.assign(automation, { listStoredDinos: real.list, requestDinoAction: real.act });
  }
});

test("storage waits while a removal is about to happen or just did", async () => {
  const t = setup();
  ladder.setMode("compulsory", t.now);
  for (let i = 0; i < 15; i++) await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  assert.throws(() => ladder.assertCanRedeem(A, "Dryosaurus", t.now), /being removed/);
  for (let i = 0; i < 4; i++) await t.see([ch(A, "Tyrannosaurus", 0.01)]);
  assert.equal(t.of("slay").length, 1);
  assert.throws(() => ladder.assertCanRedeem(A, "Dryosaurus", t.now), /being removed/);
  ladder.assertCanRedeem(A, "Dryosaurus", t.now + 3 * MIN);
});

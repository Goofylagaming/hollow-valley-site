const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
const care = require("../server/services/serverCare");
const alerts = require("../server/services/serverAlerts");
const management = require("../server/services/serverManagement");
const { db } = require("../server/db");

const T0 = Date.parse("2026-12-27T00:00:00Z");
const MIN = 60_000;
function health({ startedAt = T0, restart = "Ready", density = 2, live = true, connected = true, performance = null, backups = null } = {}) {
  return { connected, snapshot: {
    server: { processCount: 1, rconOwnedByGame: true, startedAt: new Date(startedAt).toISOString() },
    tasks: { scheduled_restart: restart }, settings: { aiDensity: density }, liveAiDensity: live, performance, backups,
  } };
}
function run(env) {
  db.exec("DELETE FROM server_care_state; DELETE FROM server_alert_state");
  const jobs = [], said = [];
  const go = (now, h, players = 0, queue = (j) => (j.action === "announce" ? said : jobs).push(j)) =>
    care.tick({ health: h, status: { online: true, playerCount: players }, now, env, queue });
  return { jobs, said, go };
}

test("both jobs are off by default and bad tiers fall back", () => {
  assert.equal(care.start({ env: {} }), null);
  assert.deepEqual(care.parseTiers("0:1,10:0.5"), [[0, 1], [10, 0.5]]);
  for (const bad of ["10:1", "0:1,5:2", "0:1,5:0.5,5:0.4", "x", "0:", "0:1,10"]) assert.deepEqual(care.parseTiers(bad), care.parseTiers(""));
});

test("corpse clean-up warns, waits, wipes, and starts over after a restart", () => {
  const { jobs, said, go } = run({ CORPSE_CLEANUP_ENABLED: "1" });
  go(T0 + 239 * MIN, health());
  assert.equal(said.length, 0);
  go(T0 + 240 * MIN, health());
  assert.equal(said.length, 1);
  go(T0 + 244 * MIN, health());
  go(T0 + 246 * MIN, health({ restart: "Running" }));
  assert.equal(jobs.length, 0);
  go(T0 + 247 * MIN, health(), 0, () => { throw new Error("busy"); });
  go(T0 + 248 * MIN, health());
  assert.deepEqual(jobs, [{ action: "wipe_corpses", params: {}, system: true }]);
  go(T0 + 249 * MIN, health());
  assert.equal(jobs.length, 1);
  go(T0 + 600 * MIN, health({ startedAt: T0 + 599 * MIN }));
  assert.equal(said.length, 1);
});

test("AI density follows the player count in the running game only", () => {
  const { jobs, go } = run({ AI_SCALING_ENABLED: "1" });
  go(T0, health(), 45);
  go(T0 + 4 * MIN, health(), 45);
  assert.equal(jobs.length, 0);
  go(T0 + 5 * MIN, health(), 45);
  assert.deepEqual(jobs[0], { action: "set_ai_density", params: { value: 1.2, liveOnly: true }, system: true });
  // A short dip doesn't change anything.
  go(T0 + 6 * MIN, health(), 5);
  go(T0 + 7 * MIN, health(), 45);
  go(T0 + 12 * MIN, health(), 5);
  go(T0 + 16 * MIN, health(), 5);
  assert.equal(jobs.length, 1);
  go(T0 + 17 * MIN, health(), 5);
  assert.equal(jobs[1].params.value, 2);
  // A season or staff change of the full amount is picked up.
  go(T0 + 18 * MIN, health({ density: 1 }), 45);
  go(T0 + 23 * MIN, health({ density: 1 }), 45);
  assert.equal(jobs[2].params.value, 0.6);
  // A restart puts the game back to the full amount, so it is lowered again.
  go(T0 + 30 * MIN, health({ density: 1, startedAt: T0 + 28 * MIN }), 45);
  go(T0 + 35 * MIN, health({ density: 1, startedAt: T0 + 28 * MIN }), 45);
  assert.equal(jobs.length, 4);
});

test("AI scaling waits for an agent that leaves Game.ini alone", () => {
  const { jobs, go } = run({ AI_SCALING_ENABLED: "1" });
  go(T0, health({ live: false }), 80);
  go(T0 + 30 * MIN, health({ live: false }), 80);
  assert.equal(jobs.length, 0);
  const params = management.CONSOLE_ACTIONS.set_ai_density.params;
  assert.deepEqual(params({ value: 1 }), { value: 1 });
  assert.deepEqual(params({ value: 1, liveOnly: true }), { value: 1, liveOnly: true });
});

test("alerts cover low memory, low frame rate and blank save files", () => {
  run({});
  const now = T0;
  const good = { totalMemoryMb: 64000, freeMemoryMb: 30000, avgFps: 30, fpsAt: new Date(now).toISOString() };
  const bad = { ...good, freeMemoryMb: 3000, avgFps: 8 };
  const backups = (damaged) => ({ task: "Ready", ok: true, at: new Date(now).toISOString(), damaged, lastGood: "20261227-080000" });
  assert.deepEqual(alerts.evaluate(health({ performance: good, backups: backups(0) }), { now }), []);
  const first = alerts.evaluate(health({ performance: bad, backups: backups(2) }), { now });
  assert.equal(first.length, 1);
  assert.match(first[0], /now blank.*Last good backup: 20261227-080000/);
  const second = alerts.evaluate(health({ performance: bad, backups: backups(0) }), { now });
  assert.deepEqual(second.length, 2);
  // An old frame-rate file or an older agent means unknown, not a problem.
  assert.equal(alerts.readings(health({ performance: bad }), { now: now + 10 * MIN }).fps, null);
  assert.equal(alerts.readings(health(), { now }).memory, null);
});

test("heartbeat cleans the new fields", () => {
  const snap = management.normalizeHeartbeat({ liveAiDensity: "yes", performance: { gameMemoryMb: 9000, avgFps: "x", fpsAt: "never", path: "C:\\x" },
    backups: { damaged: 1, lastGood: "..\\x" } });
  assert.equal(snap.liveAiDensity, false);
  assert.deepEqual(snap.performance, { gameMemoryMb: 9000, freeMemoryMb: null, totalMemoryMb: null, avgFps: null, minFps: null, fpsAt: null });
  assert.equal(snap.backups.damaged, 1);
  assert.equal(snap.backups.lastGood, null);
  const agent = fs.readFileSync(path.join(__dirname, "../scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(agent, /liveAiDensity = \$true/);
});

test("the empty restart waits for 30 empty minutes and 4 hours of uptime", () => {
  const { jobs, go } = run({ EMPTY_RESTART_ENABLED: "1" });
  // Empty from the start: uptime is what holds it back.
  go(T0, health());
  go(T0 + 239 * MIN, health());
  assert.equal(jobs.length, 0);
  go(T0 + 240 * MIN, health());
  assert.deepEqual(jobs, [{ action: "restart_now", params: {}, system: true }]);
  // Refused on the VPS: not asked again for another 30 minutes.
  go(T0 + 241 * MIN, health());
  assert.equal(jobs.length, 1);
  // A player joining, a restart countdown or a lost count starts the wait again.
  go(T0 + 260 * MIN, health(), 1);
  go(T0 + 261 * MIN, health());
  go(T0 + 280 * MIN, health(), null);
  go(T0 + 281 * MIN, health());
  go(T0 + 300 * MIN, health({ restart: "Running" }));
  go(T0 + 301 * MIN, health());
  go(T0 + 330 * MIN, health());
  assert.equal(jobs.length, 1);
  go(T0 + 331 * MIN, health());
  assert.equal(jobs.length, 2);
});

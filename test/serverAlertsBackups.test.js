const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
const alerts = require("../server/services/serverAlerts");
const management = require("../server/services/serverManagement");
const { db } = require("../server/db");

const URL = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789";
const ENV = { SERVER_ALERTS_ENABLED: "1", SERVER_ALERTS_WEBHOOK_URL: URL, SERVER_STATUS_CARD_ENABLED: "1" };

function health({ connected = true, count = 1, rcon = true, restart = "Ready", backupAt = new Date().toISOString(), backupOk = true } = {}) {
  return { connected, snapshot: {
    server: { processCount: count, rconOwnedByGame: rcon },
    tasks: { scheduled_restart: restart },
    backups: { task: "Ready", ok: backupOk, at: backupAt, latest: "20261207-120000" },
  } };
}
function fakeFetch() {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ id: "998877665544332211" }) };
  };
  fn.calls = calls;
  return fn;
}

test("alerts stay off without the switch or with a webhook that isn't Discord", () => {
  assert.equal(alerts.config({}).enabled, false);
  assert.equal(alerts.config({ SERVER_ALERTS_ENABLED: "1", SERVER_ALERTS_WEBHOOK_URL: "https://evil.example/hook" }).enabled, false);
  assert.equal(alerts.config(ENV).enabled, true);
});

test("a problem is reported only after two readings, restarts stay quiet, recovery is reported", () => {
  db.exec("DELETE FROM server_alert_state");
  let now = Date.parse("2026-12-07T02:00:00Z");
  assert.deepEqual(alerts.evaluate(health(), { now }), []);
  // One bad reading is not enough.
  assert.deepEqual(alerts.evaluate(health({ count: 0 }), { now: now += 60_000 }), []);
  assert.deepEqual(alerts.evaluate(health({ count: 0 }), { now: now += 60_000 }), ["The game server is not running."]);
  assert.deepEqual(alerts.evaluate(health(), { now: now += 60_000 }), []);
  assert.deepEqual(alerts.evaluate(health(), { now: now += 60_000 }), ["The game server is running again."]);
  // A restart countdown is announced, and the game going down during it is not.
  assert.deepEqual(alerts.evaluate(health({ restart: "Running" }), { now: now += 60_000 }), ["A server restart countdown has started."]);
  alerts.evaluate(health({ count: 0, restart: "Running" }), { now: now += 60_000 });
  assert.deepEqual(alerts.evaluate(health({ count: 0 }), { now: now += 60_000 }), []);
});

test("an old or failed backup raises a backup alert", () => {
  db.exec("DELETE FROM server_alert_state");
  const now = Date.parse("2026-12-07T12:00:00Z");
  alerts.evaluate(health({ backupAt: "2026-12-07T11:00:00Z" }), { now });
  alerts.evaluate(health({ backupAt: "2026-12-07T05:00:00Z" }), { now: now + 60_000 });
  const lines = alerts.evaluate(health({ backupAt: "2026-12-07T05:00:00Z" }), { now: now + 120_000 });
  assert.ok(lines.includes("Game save backups are failing or more than 6 hours old."));
});

test("tick posts alerts and keeps one status card message, editing it after 5 minutes", async () => {
  db.exec("DELETE FROM server_alert_state");
  const f = fakeFetch();
  const now = Date.parse("2026-12-07T02:00:00Z");
  const status = { playerCount: 12, maxPlayers: 100 };
  const first = await alerts.tick({ health: health(), status, now, env: ENV, fetchImpl: f });
  assert.equal(first.card, true);
  assert.equal(f.calls[0].method, "POST");
  assert.equal(f.calls[0].body.embeds[0].fields[1].value, "12 / 100");
  await alerts.tick({ health: health(), status, now: now + 60_000, env: ENV, fetchImpl: f });
  assert.equal(f.calls.length, 1, "no card edit inside 5 minutes");
  await alerts.tick({ health: health(), status, now: now + 6 * 60_000, env: ENV, fetchImpl: f });
  assert.equal(f.calls[1].method, "PATCH");
  assert.match(f.calls[1].url, /\/messages\/998877665544332211$/);
  assert.equal(f.calls.every((c) => !c.body.content || !/@/.test(c.body.content)), true);
});

test("heartbeat keeps only safe backup fields and the console can request a backup", () => {
  const snap = management.normalizeHeartbeat({ backups: {
    task: "Ready", ok: true, at: "2026-12-07T02:17:00Z", latest: "20261207-121700", files: 812, bytes: 1048576, count: 9,
    message: "Backed up 812 files. password=hunter2", path: "C:\\secret",
  } });
  assert.equal(snap.backups.latest, "20261207-121700");
  assert.equal(snap.backups.path, undefined);
  assert.doesNotMatch(snap.backups.message, /hunter2/);
  assert.equal(management.normalizeHeartbeat({ backups: { latest: "..\\..\\x" } }).backups.latest, null);
  assert.ok(management.CONSOLE_ACTIONS.backup_saves);
});

test("VPS scripts: backup is read-only on the game, restore refuses while the game runs", () => {
  const dir = path.join(__dirname, "..", "scripts", "windows");
  const backup = fs.readFileSync(path.join(dir, "HollowValley-SaveBackup.ps1"), "utf8");
  const restore = fs.readFileSync(path.join(dir, "Restore-HollowValleySaves.ps1"), "utf8");
  const agent = fs.readFileSync(path.join(dir, "HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.doesNotMatch(backup, /Stop-Process|Start-Process|\/MIR/);
  assert.match(backup, /StartsWith\(\$BackupRoot/);
  assert.match(restore, /The game server is running/);
  assert.match(restore, /-SkipSave/);
  assert.match(agent, /'backup_saves' \{/);
  assert.doesNotMatch(agent, /Restore-HollowValleySaves/);
});

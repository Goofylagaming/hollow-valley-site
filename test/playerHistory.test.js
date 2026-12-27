"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-player-history-"));
process.env.DB_PATH = path.join(dir, "test.sqlite");
process.env.PLAYER_HISTORY_ENABLED = "1";
const { db } = require("../server/db");
const history = require("../server/services/playerHistory");

const HOUR = 3600_000;
// 15:00 UTC on a Thursday, which is 1 AM on Friday in Brisbane.
const NOW = Date.parse("2026-12-03T15:30:00Z");
const state = (at, playerCount, extra = {}) => ({ configured: true, online: true, stale: false, playerCount, lastChecked: new Date(at).toISOString(), ...extra });
const add = (at, count, extra) => history.sample(state(at, count, extra), { now: at });

test.beforeEach(() => { db.exec("DELETE FROM player_history_hours"); history.reset(); });
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("an hour shows its average and peak, and missing hours stay empty", () => {
  add(NOW - 3 * HOUR, 4); add(NOW - 3 * HOUR + 60_000, 9); add(NOW, 2);
  const { available, points } = history.view("day", { now: NOW });
  assert.equal(available, true);
  assert.equal(points.length, 24);
  assert.deepEqual([points.at(-4).average, points.at(-4).peak], [6.5, 9]);
  assert.equal(points.at(-3).average, null);
  assert.equal(points.at(-1).average, 2);
  assert.equal(points.at(-1).at, "2026-12-03T15:00:00.000Z");
});

test("stale, offline, repeated or odd readings are never counted as zero players", () => {
  assert.equal(add(NOW, 0, { stale: true }), false);
  assert.equal(add(NOW, 0, { online: false }), false);
  assert.equal(add(NOW, 0, { configured: false }), false);
  assert.equal(add(NOW, "lots"), false);
  assert.equal(add(NOW, 3), true);
  assert.equal(add(NOW, 3), false);
  assert.equal(db.prepare("SELECT samples FROM player_history_hours").get().samples, 1);
});

test("days start at midnight in Brisbane", () => {
  add(Date.parse("2026-12-03T13:30:00Z"), 10); // Thursday 11:30 PM
  add(Date.parse("2026-12-03T14:30:00Z"), 2); // Friday 12:30 AM
  const { points } = history.view("month", { now: NOW });
  assert.equal(points.length, 30);
  assert.deepEqual(points.slice(-2).map((p) => p.average), [10, 2]);
  assert.equal(points.at(-1).at, "2026-12-03T14:00:00.000Z");
});

test("a year is 52 weeks, older hours are deleted, and unknown ranges fall back to a week", () => {
  add(NOW - 401 * 24 * HOUR, 50); add(NOW - 200 * 24 * HOUR, 7); add(NOW, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_history_hours").get().n, 2);
  const year = history.view("year", { now: NOW });
  assert.equal(year.points.length, 52);
  assert.equal(year.points.filter((p) => p.average != null).length, 2);
  assert.equal(history.view("__proto__", { now: NOW }).range, "week");
});

test("the graph is hidden while switched off or almost empty", () => {
  add(NOW, 5);
  assert.deepEqual(history.view("day", { now: NOW, env: {} }), { available: false });
  assert.equal(history.view("day", { now: NOW }).available, false);
});

test("the public route sends counts and nothing about players", async () => {
  const now = Date.now();
  add(now - 2 * HOUR, 3, { players: [{ name: "PRIVATE", steamId: "76561198000000001" }] }); add(now, 4);
  const app = express();
  app.use("/api/community-activity", require("../server/routes/communityActivity"));
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/community-activity/player-history?range=day`);
    const text = await response.text();
    assert.equal(JSON.parse(text).available, true);
    assert.match(response.headers.get("cache-control"), /max-age=300/);
    assert.doesNotMatch(text, /PRIVATE|7656/);
    assert.deepEqual(Object.keys(JSON.parse(text).points[0]).sort(), ["at", "average", "peak"]);
  } finally { server.close(); }
});

test("the Status page keeps the section hidden until there is data", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("public/status.html"), /data-hv-history-section hidden/);
  assert.match(read("server/index.js"), /services\/playerHistory"\)\.start/);
});

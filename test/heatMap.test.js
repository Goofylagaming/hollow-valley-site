"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-heat-map-"));
process.env.DB_PATH = path.join(dir, "test.sqlite");
process.env.SERVER_HEAT_MAP_ENABLED = "1";
const { db } = require("../server/db");
const heat = require("../server/services/heatMap");

const HOUR = 3600_000;
const START = 500_000 * HOUR;
const id = (n) => `765611980000000${String(n).padStart(2, "0")}`;
const at = (n, x = 0, y = 0) => ({ steamId: id(n), location: { x, y, z: 0 } });
const state = (now, characters) => ({ configured: true, online: true, stale: false, lastChecked: new Date(now).toISOString(), characters });
const later = (h) => ({ now: START + h * HOUR });

test.beforeEach(() => { db.exec("DELETE FROM heat_map_hours"); heat.reset(); });
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("a square needs three different players, however long two stay", () => {
  for (let m = 0; m < 30; m += 1) heat.sample(state(START + m * 60_000, [at(1), at(2)]), { now: START + m * 60_000 });
  assert.equal(heat.view("day", later(5)).cells.length, 0);
  heat.reset();
  heat.sample(state(START + 31 * 60_000, [at(3)]), { now: START + 31 * 60_000 });
  const { cells } = heat.view("day", later(5));
  assert.equal(cells.length, 1);
  assert.deepEqual(Object.keys(cells[0]).sort(), ["col", "level", "row"]);
});

test("the newest hour is never shown", () => {
  heat.sample(state(START + 59 * 60_000, [at(1), at(2), at(3)]), { now: START + 59 * 60_000 });
  assert.equal(heat.view("day", { now: START + 119 * 60_000 }).cells.length, 0);
  heat.reset();
  assert.equal(heat.view("day", later(2)).cells.length, 1);
});

test("stale, repeated or off-map positions are not counted", () => {
  const s = state(START, [at(1), at(2, 9_000_000)]);
  assert.equal(heat.sample({ ...s, stale: true }, { now: START }), 0);
  assert.equal(heat.sample(s, { now: START + 10 * 60_000 }), 0);
  assert.equal(heat.sample(s, { now: START }), 1);
  assert.equal(heat.sample(s, { now: START + 1000 }), 0);
});

test("standing still for an hour is capped, and Steam IDs are never stored", () => {
  for (let m = 0; m < 60; m += 1) heat.sample(state(START + m * 60_000, [at(1)]), { now: START + m * 60_000 });
  const rows = db.prepare("SELECT * FROM heat_map_hours").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].minutes, 15);
  assert.notEqual(rows[0].player, id(1));
  assert.ok(!JSON.stringify(rows).includes(id(1)));
});

test("the day and week views differ, and old rows are deleted", () => {
  heat.sample(state(START, [at(1), at(2), at(3)]), { now: START });
  assert.equal(heat.view("day", later(40)).cells.length, 0);
  assert.equal(heat.view("week", later(40)).cells.length, 1);
  assert.equal(heat.view("nonsense", later(40)).window, "week");
  const now = START + 200 * HOUR;
  heat.sample(state(now, [at(1)]), { now });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM heat_map_hours").get().n, 1);
});

test("switched off, it records and returns nothing, and the minimum can't go under three", () => {
  const env = { SERVER_HEAT_MAP_ENABLED: "0" };
  assert.equal(heat.sample(state(START, [at(1)]), { now: START, env }), 0);
  assert.deepEqual(heat.view("day", { env }), { enabled: false, cells: [] });
  assert.equal(heat.view("day", { now: START, env: { SERVER_HEAT_MAP_ENABLED: "1", SERVER_HEAT_MAP_MIN_PLAYERS: "1" } }).minPlayers, 3);
});

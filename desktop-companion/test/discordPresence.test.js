"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { activityFor, encode } = require("../src/discordPresence");

test("activity text shows the server and species only", () => {
  const a = activityFor({ species: "Tyrannosaurus", growthPct: 82, startedAt: 1700000000000, site: "https://hollowvalleyisle.com" });
  assert.equal(a.details, "Playing on Hollow Valley Isle");
  assert.equal(a.state, "Tyrannosaurus · 82% grown");
  assert.equal(a.timestamps.start, 1700000000);
  assert.deepEqual(a.buttons, [{ label: "Join Hollow Valley", url: "https://hollowvalleyisle.com" }]);
  assert.equal(activityFor({}).state, "The Isle: Evrima");
});

test("IPC frames are op, length, JSON", () => {
  const f = encode(1, { a: 1 });
  assert.equal(f.readInt32LE(0), 1);
  assert.equal(f.readInt32LE(4), 7);
  assert.equal(f.subarray(8).toString(), '{"a":1}');
});

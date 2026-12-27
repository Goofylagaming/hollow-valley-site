"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
const { forDeath, attach } = require("../server/services/fightRecap");
require("../server/services/damageLog");

const ME = "76561198000000001";
const RIVAL = "76561198000000002";
const DEATH = Date.parse("2026-12-27T10:00:00.000Z");
const iso = (seconds) => new Date(DEATH + seconds * 1000).toISOString();
let n = 0;
function hit(seconds, from, to, near = []) {
  const first = near[0] || {};
  db.prepare(`INSERT INTO damage_log (id, at_ms, victim_steam_id, health_before, health_after, attacker_steam_id, attacker_name, attacker_species, attacker_distance_m, nearby_json)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(`h${n += 1}`, DEATH + seconds * 1000, ME, from, to, first.steamId || null, first.name || null, first.species || null, first.m ?? null, JSON.stringify(near));
}
test.beforeEach(() => db.exec("DELETE FROM damage_log"));

test("lists health drops in order, naming only the closest player and no Steam IDs", () => {
  hit(-40, 1, 0.7, [{ steamId: RIVAL, name: "Mossy", species: "Carnotaurus", m: 4 }, { steamId: "76561198000000003", name: "Hidden", species: "Omniraptor", m: 30 }]);
  hit(-10, 0.7, 0.2);
  const fight = forDeath(ME, iso(0));
  assert.deepEqual(fight.drops, [
    { secondsBefore: 40, from: 100, to: 70, closest: { name: "Mossy", species: "Carnotaurus", distanceM: 4 }, othersNearby: 1 },
    { secondsBefore: 10, from: 70, to: 20, closest: null, othersNearby: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(fight), /7656119|Hidden/);
});

test("leaves out hits from an earlier life", () => {
  hit(-200, 0.5, 0);
  hit(-20, 1, 0.4);
  const [last, first] = attach(ME, [{ occurredAt: iso(0) }, { occurredAt: iso(-198) }]);
  assert.deepEqual(last.fight.drops.map((d) => d.secondsBefore), [20]);
  assert.deepEqual(first.fight.drops.map((d) => d.secondsBefore), [2]);
});

test("a death with no readings has no fight, and an error keeps the recap", () => {
  assert.equal(attach(ME, [{ id: "a", occurredAt: iso(0) }])[0].fight, null);
  const broken = () => { throw new Error("no table"); };
  assert.deepEqual(attach(ME, [{ id: "a", occurredAt: iso(0) }], { before: broken }), [{ id: "a", occurredAt: iso(0), fight: null }]);
});

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createCompanionTrades } = require("../server/services/companionTrades");

const ME = "76561198000000001", MOSSY = "76561198000000002";
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("trades list only what needs your answer, without Steam IDs, and refresh once a minute", async () => {
  let now = 1_000_000, calls = 0, broken = false;
  const swap = (id, status, starter, extra = {}) => ({ id, status, starterSteamId: starter, partnerSteamId: starter === ME ? MOSSY : ME, starterDino: { species: "Triceratops" }, partnerDino: { species: "Carnotaurus", offerId: "o" + id }, ...extra });
  const read = createCompanionTrades({
    listGifts: async () => { calls += 1; if (broken) throw new Error("down"); return { incoming: [{ id: "g1", status: "pending", senderSteamId: MOSSY, dino: { species: "Stegosaurus" } }, { id: "g2", status: "accepted", senderSteamId: MOSSY }] }; },
    listSwaps: async () => ({ swaps: [swap("1", "open", MOSSY), swap("2", "open", ME), swap("3", "proposed", ME), swap("4", "proposed", MOSSY)] }),
    listMatches: async () => [{ id: 7, species_id: "Allosaurus", price: 900, original_slot: "secret" }],
    nameOf: () => "Mossy", now: () => now,
  });
  assert.equal(read(ME), null);
  await settle(); await settle();
  const value = read(ME);
  assert.deepEqual(value.waiting.map((t) => [t.id, t.kind, t.species]), [["gift:g1", "gift", "Stegosaurus"], ["swap:1:open", "swap-offer", "Triceratops"], ["swap:3:o3", "swap-agree", "Carnotaurus"]]);
  assert.deepEqual(value.matches, [{ id: "7", species: "Allosaurus", price: 900 }]);
  assert.doesNotMatch(JSON.stringify(value), /7656|secret/);
  assert.equal(calls, 1);
  now += 60_000; broken = true;
  read(ME); await settle(); await settle();
  assert.equal(calls, 2);
  assert.equal(read(ME).waiting.length, 3, "a failed read keeps the last answer");
});

test("overlay distance, direction and heading", () => {
  const store = new Map();
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/assets/hv-dino-info.js"), "utf8"), { window, localStorage: { getItem: (k) => store.get(k) ?? null } });
  const D = window.HVDino, bounds = { minX: 0, maxX: 1_000_000, minY: 0, maxY: 1_000_000 }; // 10 km square
  const here = { left: 0.5, top: 0.5 };
  const to = (left, top) => { const g = D.guide(here, { left, top }, bounds); return [Math.round(g.metres), D.compassPoint(g.bearing)]; };
  assert.deepEqual([to(0.5, 0.4), to(0.6, 0.5), to(0.5, 0.6), to(0.4, 0.5), to(0.51, 0.49)], [[1000, "N"], [1000, "E"], [1000, "S"], [1000, "W"], [141, "NE"]]);
  assert.deepEqual([D.distanceText(141), D.distanceText(2340)], ["140 m", "2.3 km"]);
  const heading = D.headingTracker();
  assert.equal(heading(here, bounds, 0), null);
  assert.equal(heading({ left: 0.5001, top: 0.5 }, bounds, 1000), null, "one metre is noise");
  assert.equal(Math.round(heading({ left: 0.501, top: 0.5 }, bounds, 2000)), 90);
  assert.equal(Math.round(heading({ left: 0.501, top: 0.5 }, bounds, 20000)), 90);
  assert.equal(heading({ left: 0.501, top: 0.5 }, bounds, 30000), null, "standing still");
  assert.equal(heading({ left: 0.9, top: 0.9 }, bounds, 31000), null, "a teleport is not a heading");
  // The live map saves pins under this exact key.
  assert.ok(fs.readFileSync(path.join(__dirname, "../public/assets/livemap-pins.js"), "utf8").includes(`"${D.PINS_PREFIX}"`));
  store.set(D.PINS_PREFIX + ME, JSON.stringify([{ left: 0.1, top: 0.2 }, { left: "x" }]));
  assert.deepEqual(JSON.parse(JSON.stringify(D.pins(ME))), [{ name: "Pin 1", left: 0.1, top: 0.2 }]);
});

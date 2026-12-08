"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createLegacyStore } = require("../automation-platform/src/services/valleyLegacyStore");

const HOST = "76561198000000801", BABY = "76561198000000802", OTHER = "76561198000000803";

function setup(t, { enabled = true } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let time = Date.parse("2026-12-07T00:00:00Z");
  const s = createLegacyStore(db, { now: () => time, autoHatch: () => enabled });
  const p = (steamId, growth, x = 0, species = "Rex") => ({ steamId, name: "Fixture", species, growth, location: { x, y: 0 } });
  const tick = (players, gap = 60000) => { time += gap; s.snapshot(players, time); };
  tick([p(HOST, 1)]);
  const parentLife = s.mine(HOST).lives[0].id;
  const nest = s.createNest(HOST, { parent: parentLife, eggs: 2 });
  const request = s.requestEgg(BABY, "Hatchling", nest.id);
  return { s, db, p, tick, parentLife, nest, request };
}
const parentsOf = (db, child) => db.prepare("SELECT parent FROM vl_parents WHERE child=?").all(child).map((r) => r.parent);

test("an accepted nest request followed by a nearby hatchling links the lineage automatically", (t) => {
  const f = setup(t);
  f.s.manageNest(HOST, f.nest.id, { action: "accept", requestId: f.request.id });
  f.tick([f.p(HOST, 1), f.p(BABY, 0.02, 5000)]);
  const child = f.s.mine(BABY).lives[0];
  assert.deepEqual(parentsOf(f.db, child.id), [f.parentLife]);
  assert.equal(child.generation, 2);
  const event = JSON.parse(f.db.prepare("SELECT payload FROM vl_events WHERE id=?").get("hatch:" + child.id).payload);
  assert.match(event.evidence, /^auto:nest:/);
  assert.equal(f.db.prepare("SELECT status FROM vl_requests WHERE id=?").get(f.request.id).status, "hatched");
  // A later life of the same player is not linked again from the same request.
  f.tick([f.p(HOST, 1)], 60000);
  f.tick([f.p(HOST, 1), f.p(BABY, 0.02, 5000)]);
  const next = f.s.mine(BABY).lives.find((l) => l.id !== child.id);
  assert.deepEqual(parentsOf(f.db, next.id), []);
});

test("no link without acceptance, when too far away, too grown, the wrong species, late, or disabled", (t) => {
  const cases = [
    { name: "not accepted", accept: false },
    { name: "far", baby: (f) => f.p(BABY, 0.02, 20000) },
    { name: "grown", baby: (f) => f.p(BABY, 0.5, 5000) },
    { name: "species", baby: (f) => f.p(BABY, 0.02, 5000, "Stegosaurus") },
    { name: "late", gap: 61 * 60000 },
    { name: "disabled", enabled: false },
  ];
  for (const c of cases) {
    const f = setup(t, { enabled: c.enabled !== false });
    if (c.accept !== false) f.s.manageNest(HOST, f.nest.id, { action: "accept", requestId: f.request.id });
    if (c.gap) { for (let i = 0; i < Math.ceil(c.gap / 600000); i++) f.tick([f.p(HOST, 1)], c.gap / Math.ceil(c.gap / 600000)); }
    f.tick([f.p(HOST, 1), c.baby ? c.baby(f) : f.p(BABY, 0.02, 5000)]);
    const child = f.s.mine(BABY).lives[0];
    assert.deepEqual(parentsOf(f.db, child.id), [], c.name);
  }
});

test("someone else's hatchling near the nest is not linked", (t) => {
  const f = setup(t);
  f.s.manageNest(HOST, f.nest.id, { action: "accept", requestId: f.request.id });
  f.tick([f.p(HOST, 1), f.p(OTHER, 0.02, 5000)]);
  assert.deepEqual(parentsOf(f.db, f.s.mine(OTHER).lives[0].id), []);
});

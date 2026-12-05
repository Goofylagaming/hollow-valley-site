const test = require("node:test");
const assert = require("node:assert/strict");
const { catalog, archived, byKey, howToEdit } = require("../server/services/territoryZones");
const { regionAnchor } = require("../server/services/territoryGeometry");

test("South Plains and Swamp are active and the other two stay archived", () => {
  const zones = catalog();
  assert.deepEqual(zones.map((zone) => zone.key), ["south-plains", "swamp"]);
  assert.equal(zones[0].name, "South Plains");
  assert.equal(zones[0].active, true);
  assert.match(howToEdit, /server\/data\/territoryZones.json|centerLat/);
  const plains = byKey("south-plains");
  const anchor = regionAnchor("South Plains");
  assert.equal(plains.centerLat, anchor.lat);
  assert.equal(plains.centerLong, anchor.long);
  assert.equal(plains.geometry.claimRadius, 12);
  assert.ok(plains.claimRadius < plains.battlefieldRadius);
  assert.equal(plains.geometry.source, "event-config");
  assert.equal(byKey("South Plains")?.key, "south-plains");

  const swamp = byKey("swamp");
  assert.equal(swamp.active, true);
  assert.equal(swamp.centerLat, regionAnchor("Swamps").lat);
  assert.ok(swamp.claimRadius < swamp.battlefieldRadius);

  const stored = archived();
  assert.deepEqual(stored.map((zone) => zone.key), ["west-trail", "delta-highlands"]);
  assert.equal(stored.find((zone) => zone.key === "west-trail").centerLat, regionAnchor("West Rail").lat);
  for (const zone of stored) {
    assert.equal(zone.active, false);
    assert.match(zone.note, /archived for a later season/i);
    assert.equal(byKey(zone.key), null);
    assert.equal(byKey(zone.name), null);
    assert.equal(catalog().some((active) => active.key === zone.key), false);
  }
});

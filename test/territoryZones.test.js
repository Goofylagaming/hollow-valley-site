const test = require("node:test");
const assert = require("node:assert/strict");
const { catalog, archived, byKey, howToEdit } = require("../server/services/territoryZones");
const { regionAnchor } = require("../server/services/territoryGeometry");

test("South Plains, West Rail, Highland and Forks Plains are active and the rest stay archived", () => {
  const zones = catalog();
  assert.deepEqual(zones.map((zone) => zone.name), ["South Plains", "West Rail", "Highland", "Forks Plains"]);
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

  // Each active zone sits on its named Gateway region anchor.
  for (const [key, region] of [["west-trail", "West Rail"], ["highland", "Highland"], ["forks-plains", "Forks Plains"]]) {
    const zone = byKey(key);
    assert.equal(zone.active, true);
    assert.equal(byKey(region)?.key, key);
    assert.equal(zone.centerLat, regionAnchor(region).lat);
    assert.equal(zone.centerLong, regionAnchor(region).long);
    assert.ok(zone.claimRadius < zone.battlefieldRadius);
  }

  const stored = archived();
  assert.deepEqual(stored.map((zone) => zone.key), ["delta-highlands", "swamp"]);
  assert.equal(stored.find((zone) => zone.key === "swamp").centerLat, regionAnchor("Swamps").lat);
  for (const zone of stored) {
    assert.equal(zone.active, false);
    assert.match(zone.note, /archived for a later season/i);
    assert.equal(byKey(zone.key), null);
    assert.equal(byKey(zone.name), null);
    assert.equal(catalog().some((active) => active.key === zone.key), false);
  }
});

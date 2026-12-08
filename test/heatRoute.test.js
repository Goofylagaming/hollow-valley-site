const test = require("node:test");
const assert = require("node:assert/strict");
const { _test } = require("../server/routes/heat");

test("heat board strips coordinates down to a named region anchor", () => {
  const now = Date.parse("2026-12-07T08:00:00Z");
  const board = {
    state: { enabled: true },
    players: [
      { steamId: "76561198000000501", name: "Rexy", level: 2, levelName: "Wanted", heat: 4.2, lifeKills: 4,
        lastSeen: { x: -127500, y: -81200, at: "2026-12-07T07:52:00Z" } },
      { steamId: "76561198000000502", name: "Quiet", level: 1, levelName: "Dangerous", heat: 2.1, lifeKills: 2, lastSeen: null },
    ],
    you: null,
    honours: [],
  };
  const shaped = _test.shape(board, now);
  const [rexy, quiet] = shaped.players;
  assert.equal(rexy.region.name, "Highland");
  assert.equal(rexy.region.minutesAgo, 8);
  assert.ok(rexy.region.left > 0 && rexy.region.left < 1);
  assert.equal(JSON.stringify(shaped).includes("-127500"), false, "raw coordinates never reach the browser");
  assert.equal("lastSeen" in rexy, false);
  assert.equal(quiet.region, null);
});

test("a disabled or empty board stays safe", () => {
  assert.deepEqual(_test.shape(null).players, []);
  assert.equal(_test.shape(null).state.enabled, false);
});

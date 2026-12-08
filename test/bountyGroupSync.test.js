const test = require("node:test");
const assert = require("node:assert/strict");

test("bounty group sync is opt-in", () => {
  const sync = require("../server/services/bountyGroupSync");
  assert.equal(sync.start({ env: {} }), null);
  assert.ok(Array.isArray(sync.members()));
});

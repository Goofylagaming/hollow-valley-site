const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hv-pack-")), "pack.sqlite");
const { applyPack } = require("../server/services/voicePackGains");
const pack = require("../server/services/voicePack");

test("pack voice needs both players switched on", () => {
  const A = "76561198000000041";
  assert.equal(pack.isOn(A), false);
  pack.setOn(A, true);
  assert.equal(pack.isOn(A), true);
  assert.equal(pack.mates(A).size, 0); // not in a group
  pack.setOn(A, false);
  assert.equal(pack.isOn(A), false);
});

test("applyPack raises only pack mates and keeps near players louder", () => {
  const gains = [{ identity: "a", gain: 0, audible: false }, { identity: "b", gain: 0.95, audible: true }, { identity: "c", gain: 0, audible: false }];
  const out = applyPack(gains, new Set(["a", "b"]));
  assert.deepEqual(out.map((g) => [g.identity, g.gain, g.audible]), [["a", 0.8, true], ["b", 0.95, true], ["c", 0, false]]);
  assert.equal(applyPack(gains, new Set()), gains);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hv-care-panel-")), "site.sqlite");
const { levels } = require("../server/routes/dinoCare")._test;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("the care panel shows only the signed-in player's own dinosaur", () => {
  const status = { characters: [
    { steamId: "76561198000000001", species: "Triceratops", health: 0.9, hunger: 0.4, thirst: 0.6, location: { x: 1, y: 2 } },
    { steamId: "76561198000000002", species: "Carnotaurus", health: 1, hunger: 1, thirst: 1 },
  ] };
  assert.deepEqual(levels("76561198000000001", status), { species: "Triceratops", health: 0.9, hunger: 0.4, thirst: 0.6 });
  assert.equal(levels("76561198000000003", status), null);
  assert.deepEqual(levels("76561198000000002", { characters: [{ steamId: "76561198000000002" }] }), { species: null, health: null, hunger: null, thirst: null });
  assert.equal(levels("76561198000000001", null), null);
});

test("the website and the app draw every care service the server offers", () => {
  for (const file of ["public/assets/dino-care.js", "public/assets/companion.js"]) assert.match(read(file), /s\.blurb \|\|/);
  assert.match(read("server/routes/dinoCare.js"), /\["heal", "unstuck", "feed", "diet"\]/);
});

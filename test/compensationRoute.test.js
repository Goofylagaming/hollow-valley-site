const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("compensation routes are admin-only and send the signed-in staff Steam ID", () => {
  const source = read("server/routes/adminRestore.js");
  assert.match(source, /router\.get\("\/compensation", requireAdmin/);
  assert.match(source, /router\.post\("\/compensation", requireAdmin/);
  assert.match(source, /staffSteamId = String\(req\.user\?\.steam_id/);
  assert.match(source, /req\.body\?\.confirm !== true/);
});

test("compensation panel loads on the Dino restore page", () => {
  const html = read("public/adminrestore.html");
  assert.match(html, /id="compensation-panel"/);
  assert.match(html, /admin-compensation\.js\?v=1/);
  assert.doesNotThrow(() => new Function(read("public/assets/admin-compensation.js")));
});

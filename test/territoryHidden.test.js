"use strict";
// Territory Wars is hidden from players on the site and in the companion app
// unless TERRITORY_WARS_VISIBLE=1, even while the war itself is switched on.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
process.env.DB_PATH = ":memory:";
for (const name of ["ADMIN_TEST_ENABLED", "REDESIGN_ENABLED", "PLAYER_ACCESS_ENABLED"]) process.env["TERRITORY_WARS_" + name] = "1";
delete process.env.TERRITORY_WARS_VISIBLE;
process.env.COMPANION_ENABLED = "1";
const { createApp } = require("../server/index");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("hidden: player pages go to Groups and the player API is gone", async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const get = (url) => fetch(`http://127.0.0.1:${server.address().port}${url}`, { redirect: "manual" });
  try {
    for (const url of ["/territory-wars", "/groups/territory-wars/", "/groups/territory-wars/index.html"]) {
      const res = await get(url);
      assert.equal(res.status, 302, url);
      assert.equal(res.headers.get("location"), "/groups", url);
    }
    for (const url of ["/api/territory-wars/companion", "/api/territory-wars/state", "/api/live-map/territory-overlay/overlay-state"]) {
      assert.equal((await get(url)).status, 404, url);
    }
    const me = await (await get("/api/me")).json();
    assert.equal(me.territoryWarsVisible, false);
    assert.equal(me.territoryWarsAdminAccess, false);
    // The staff page keeps its own login check, and HerbyBot's endpoint its token check.
    assert.equal((await get("/adminterritorywars")).status, 401);
    assert.notEqual((await get("/api/territory-wars/internal/state")).status, 404);
  } finally { server.close(); }
});

test("hidden: every link and setting for it starts hidden in the markup", () => {
  const nav = read("public/partials/nav.html");
  assert.match(nav, /<div class="hv-menu-item" data-territory-wars hidden><a href="\/groups\/territory-wars\/">/);
  const app = read("public/companion.html");
  assert.match(app, /data-section="territory" data-territory-wars hidden/);
  for (const pref of ["data-ovpref", "data-alert"]) assert.match(app, new RegExp(`data-territory-wars hidden><input type="checkbox" ${pref}="territory"`));
  assert.match(read("public/livemap.html"), /id="territory-layer-row" data-territory-wars hidden/);
  assert.match(read("public/assets/home-roadmap.js"), /HIDDEN_FEATURES = \[19, 20, 31\]/);
});

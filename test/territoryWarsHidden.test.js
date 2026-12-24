const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
process.env.DB_PATH = ":memory:";
process.env.TERRITORY_WARS_ADMIN_TEST_ENABLED = "1";
process.env.TERRITORY_WARS_REDESIGN_ENABLED = "1";
process.env.TERRITORY_WARS_PLAYER_ACCESS_ENABLED = "1";
delete process.env.TERRITORY_WARS_VISIBLE;
const { db } = require("../server/db");
const { createApp } = require("../server/index");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function signIn(steamId, admin) {
  const userId = Number(db.prepare("INSERT INTO users (steam_id, username, is_admin) VALUES (?, ?, ?)")
    .run(steamId, "User " + steamId.slice(-3), admin ? 1 : 0).lastInsertRowid);
  const sid = crypto.randomBytes(16).toString("hex");
  const expires = Date.now() + 86400000;
  db.prepare("INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)")
    .run(sid, JSON.stringify({ cookie: { originalMaxAge: 86400000, expires: new Date(expires).toISOString() }, userId }), expires);
  const sig = crypto.createHmac("sha256", "dev-secret-change-me").update(sid).digest("base64").replace(/=+$/, "");
  return "connect.sid=" + encodeURIComponent("s:" + sid + "." + sig);
}

test("Territory Wars is hidden by default and one switch brings it back", async () => {
  const player = signIn("76561198000000911", false);
  const admin = signIn("76561198137456735", true);
  const server = await new Promise((resolve) => {
    const instance = createApp().listen(0, "127.0.0.1", () => resolve(instance));
  });
  const get = (url, cookie) => fetch("http://127.0.0.1:" + server.address().port + url, { redirect: "manual", headers: cookie ? { cookie } : {} });
  try {
    for (const cookie of [null, player, admin]) {
      const me = await (await get("/api/me", cookie)).json();
      assert.equal(me.territoryWarsVisible, false);
      assert.equal(me.territoryWarsAdminAccess, false);
      for (const url of ["/territory-wars", "/groups/territory-wars/"]) {
        const page = await get(url, cookie);
        assert.equal(page.status, 302, url);
        assert.equal(page.headers.get("location"), "/groups", url);
      }
      assert.equal((await get("/api/territory-wars/companion", cookie)).status, 404);
      assert.equal((await get("/api/live-map/territory-overlay/overlay-state", cookie)).status, 404);
    }
    for (const url of ["/api/territory-wars/state", "/api/territory-wars/invites"]) {
      assert.equal((await get(url, player)).status, 404);
      assert.equal((await get(url)).status, 404);
    }
    // The approved admins can still open the console page by address to test.
    assert.equal((await get("/adminterritorywars", admin)).status, 200);
    assert.equal((await get("/adminterritorywars", player)).status, 403);
    assert.equal((await get("/api/territory-wars/state", admin)).status, 200);

    process.env.TERRITORY_WARS_VISIBLE = "1";
    const me = await (await get("/api/me", admin)).json();
    assert.equal(me.territoryWarsVisible, true);
    assert.equal(me.territoryWarsAdminAccess, true);
    assert.equal((await get("/groups/territory-wars/", player)).status, 200);
    assert.equal((await get("/api/territory-wars/companion", player)).status, 200);
    assert.equal((await get("/territory-wars", player)).headers.get("location"), "/groups/territory-wars/");
  } finally {
    delete process.env.TERRITORY_WARS_VISIBLE;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("menu, map, app and overlay entries ship hidden until the server reveals them", () => {
  const nav = read("public/partials/nav.html");
  assert.match(nav, /data-territory-wars hidden><a href="\/groups\/territory-wars\/"/);
  assert.match(nav, /href="\/adminseasons" data-territory-wars hidden/);
  assert.match(read("public/livemap.html"), /id="territory-layer-row" data-territory-wars hidden/);
  const companion = read("public/companion.html");
  assert.match(companion, /data-section="territory" data-territory-wars hidden/);
  for (const attr of ["data-ovpref", "data-alert"]) {
    assert.match(companion, new RegExp(`data-territory-wars hidden><input type="checkbox" ${attr}="territory"`));
  }
  assert.match(read("public/overlay.html"), /if \(!\(await twVisible\)\) return;/);
  // These classes set display, which beats a plain hidden attribute.
  assert.match(read("public/assets/territory-map-overlay.css"), /#territory-layer-row\[hidden\]\{display:none!important\}/);
  assert.match(read("public/admin.html"), /id="territory-wars-admin-hub-link"[^>]* hidden style="display:none"/);
  assert.match(read("public/assets/profile.js"), /territoryVisible \|\| achievement\.id !== "territory-victory"/);
  assert.match(read("public/assets/common.js"), /node\.hidden = !me\.territoryWarsVisible/);
});

test("the homepage roadmap shows no Territory Wars entries or wording", () => {
  const make = (id) => ({
    id, dataset: {}, children: [], textContent: "", addEventListener() {}, querySelectorAll: () => [],
    append(...nodes) { this.children.push(...nodes); },
  });
  const nodes = { "home-roadmap-stages": make(), "roadmap-expand-all": make(), "roadmap-collapse-all": make() };
  vm.runInNewContext(read("public/assets/home-roadmap.js"), {
    document: { getElementById: (id) => nodes[id] || null, createElement: () => make() },
  });
  const ids = [], words = [];
  (function walk(node) {
    if (typeof node === "string") { words.push(node); return; }
    if (node.id) ids.push(node.id);
    words.push(node.textContent);
    node.children.forEach(walk);
  })(nodes["home-roadmap-stages"]);
  assert.equal(ids.length, 56);
  for (const id of [19, 20, 31]) assert.ok(!ids.includes("roadmap-feature-" + id));
  assert.ok(ids.includes("roadmap-feature-16"));
  assert.doesNotMatch(words.join("\n"), /territor|\bwar\b/i);
  assert.match(words.join("\n"), /pack voice/);
});

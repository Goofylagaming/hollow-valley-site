"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cd = require("../server/services/communityDiscord");

test("moved community pages map to Discord links, with a safe invite fallback", () => {
  assert.deepEqual({ ...cd.MOVED_PAGES }, {
    community: "find-a-group", recruitment: "find-a-group", updates: "news", activity: "results",
  });
  assert.equal(cd.linkFor("news", {}), cd.INVITE_URL);
  const env = { DISCORD_LINK_NEWS: "https://discord.com/channels/1/2" };
  assert.equal(cd.linkFor("news", env), "https://discord.com/channels/1/2");
  for (const bad of ["http://discord.com/x", "https://evil.example/discord.com", "javascript:alert(1)"]) {
    assert.equal(cd.linkFor("news", { DISCORD_LINK_NEWS: bad }), cd.INVITE_URL);
  }
  assert.equal(cd.linkFor("nope", env), null);
  assert.equal(cd.enabled({}), true);
  assert.equal(cd.enabled({ COMMUNITY_ON_DISCORD: "0" }), false);
});

test("Events page stays on the website (sign-ups, rewards, staff tools) and is in My Valley", () => {
  assert.ok(!Object.hasOwn(cd.MOVED_PAGES, "events"));
  const nav = fs.readFileSync(path.join(__dirname, "..", "public/partials/nav.html"), "utf8");
  // Dec 2026: event sign-ups sit with everything else that earns coins.
  const earn = nav.slice(nav.indexOf('id="earn-submenu"'), nav.indexOf('id="my-stuff-nav-group"'));
  assert.match(earn, /href="\/events"/);
  const community = nav.slice(nav.indexOf('id="community-submenu"'), nav.indexOf('id="valley-legacy-nav"'));
  for (const gone of ['href="/community"', 'href="/recruitment"', 'href="/updates"', 'href="/activity"', 'href="/events"']) {
    assert.ok(!community.includes(gone), gone + " should have left the Community menu");
  }
  assert.match(community, /href="\/#roadmap"/, "Roadmap stays on the website");
});

test("news and result posts never ping and use stable request IDs", async () => {
  const calls = [];
  const automation = { queueAdminConsoleAnnouncement: async (p) => { calls.push(p); return { queued: true }; } };
  const update = { id: "u1", title: "Patch @everyone", summary: "Hi <@123> and @here", referenceUrl: "https://x.example" };
  const r1 = await cd.postNews(update, "76561198000000000", { automation, env: {} });
  await cd.postNews(update, "76561198000000000", { automation, env: {} });
  assert.equal(r1.queued, true);
  assert.equal(calls[0].requestId, calls[1].requestId);
  assert.match(calls[0].requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(calls[0].targets, ["announcements"]);
  const text = calls[0].title + " " + calls[0].message;
  assert.doesNotMatch(text, /@(everyone|here)|<@[&!]?\d+>/i);

  await cd.postEventResult({ eventKey: "rex-hunt", title: "Rex hunt", summary: "Great night", winners: ["Pack A", "Chromie"] },
    "76561198000000000", { automation, env: {} });
  assert.deepEqual(calls[2].targets, ["results"]);
  assert.match(calls[2].message, /• Pack A/);
  assert.match(calls[2].title, /^Event results: Rex hunt/);
});

test("Discord posting is best-effort and can be switched off", async () => {
  const failing = { queueAdminConsoleAnnouncement: async () => { throw new Error("down"); } };
  const quiet = { warn() {} };
  assert.deepEqual(await cd.postNews({ id: "u2", title: "t" }, "1", { automation: failing, env: {}, log: quiet }),
    { queued: false, reason: "error" });
  let called = false;
  const spy = { queueAdminConsoleAnnouncement: async () => { called = true; } };
  await cd.postNews({ id: "u3", title: "t" }, "1", { automation: spy, env: { COMMUNITY_DISCORD_POSTS_ENABLED: "0" } });
  assert.equal(called, false);
});

test("old pages redirect to Discord and come back with COMMUNITY_ON_DISCORD=0", async (t) => {
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-community-discord-"));
  process.env.DB_PATH = process.env.DB_PATH || path.join(dir, "test.sqlite");
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-session-secret-community-discord-123456";
  let createApp;
  try { ({ createApp } = require("../server/index")); } catch (error) { t.skip("app cannot load here: " + error.message); return; }
  const app = createApp();
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const previous = process.env.COMMUNITY_ON_DISCORD;
  t.after(() => { if (previous === undefined) delete process.env.COMMUNITY_ON_DISCORD; else process.env.COMMUNITY_ON_DISCORD = previous; });
  delete process.env.COMMUNITY_ON_DISCORD;
  process.env.DISCORD_LINK_FIND_GROUP = "https://discord.com/channels/1/22";
  t.after(() => delete process.env.DISCORD_LINK_FIND_GROUP);
  for (const [page, target] of [["/recruitment", "/discord/find-a-group"], ["/community.html", "/discord/find-a-group"],
    ["/updates", "/discord/news"], ["/activity", "/discord/results"]]) {
    const res = await fetch(base + page, { redirect: "manual" });
    assert.equal(res.status, 302, page);
    assert.equal(res.headers.get("location"), target, page);
  }
  const hop = await fetch(base + "/discord/find-a-group", { redirect: "manual" });
  assert.equal(hop.headers.get("location"), "https://discord.com/channels/1/22");
  const events = await fetch(base + "/events", { redirect: "manual" });
  assert.equal(events.status, 200, "/events stays on the website");
  process.env.COMMUNITY_ON_DISCORD = "0";
  const restored = await fetch(base + "/updates", { redirect: "manual" });
  assert.equal(restored.status, 200);
});

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
const liveFeed = require("../server/routes/liveFeed");
const loot = require("../server/services/lootDrops");
const queueSkip = require("../server/services/supporterQueueSkip");
const nesting = require("../server/services/nestingLeaderboard");
const { packCheck } = require("../server/routes/packCheck");
const viewers = require("../server/services/viewerRewards");
const streamers = require("../server/services/streamers");
const apps = require("../server/services/staffApplications");
const dinoGuides = require("../server/services/dinoGuides");
const access = require("../server/services/consoleAccess");
const management = require("../server/services/serverManagement");

const A = "76561198000000101";
const B = "76561198000000102";
const C = "76561198000000103";
// Game positions: fromRconLocation swaps x/y, so lat = location.y / 1000.
const at = (lat, long) => ({ x: long * 1000, y: lat * 1000, z: 0 });

// ------------------------------------------------------------------ #50
test("live feed: off by default, then species counts without positions or SteamIDs", () => {
  assert.equal(liveFeed.enabled({}), false);
  const counts = liveFeed.speciesCounts({ characters: [
    { steamId: A, species: "Tenontosaurus", location: at(1, 1) },
    { steamId: B, species: "Tenontosaurus" },
    { steamId: C, species: "Allosaurus" },
  ] });
  assert.deepEqual(counts, [{ species: "Tenontosaurus", count: 2 }, { species: "Allosaurus", count: 1 }]);
  assert.equal(JSON.stringify(counts).includes("7656"), false);
});

test("website chat: needs both switches and Steam, is rate limited, and staff can hide", () => {
  const env = { LIVE_FEED_ENABLED: "1", WEB_CHAT_ENABLED: "1" };
  const user = { steam_id: A, username: "Rex\u0000Queen" };
  assert.throws(() => liveFeed.post(user, "hi", { env: { LIVE_FEED_ENABLED: "1" } }), /not open/);
  assert.throws(() => liveFeed.post({ username: "x" }, "hi", { env }), /Steam/);
  assert.throws(() => liveFeed.post(user, "   ", { env }), /Write a message/);
  assert.throws(() => liveFeed.post(user, "x".repeat(301), { env }), /under 300/);
  const now = Date.now();
  const sent = liveFeed.post(user, "hello\nvalley", { env, now });
  assert.equal(sent.name, "Rex Queen");
  assert.equal(sent.message, "hello valley");
  assert.throws(() => liveFeed.post(user, "again", { env, now: now + 1000 }), /too quickly/);
  liveFeed.post(user, "later", { env, now: now + 6000 });
  assert.deepEqual(liveFeed.webChat().map((m) => m.message), ["hello valley", "later"]);
  liveFeed.hide(sent.id, "staff");
  assert.deepEqual(liveFeed.webChat().map((m) => m.message), ["later"]);
  assert.equal(JSON.stringify(liveFeed.webChat()).includes(A), false);
});

test("live feed route returns kills and global chat from the automation service", async () => {
  const express = require("express");
  process.env.LIVE_FEED_ENABLED = "1";
  liveFeed._resetCache();
  const app = express();
  app.use("/api/live-feed", liveFeed.createRouter({ client: {
    getPublicKillFeed: async () => ({ cards: [{ summary: "Rex killed Teno.", occurredAt: "2026-12-07T03:00:00Z" }] }),
    getGlobalChat: async () => ({ messages: [{ id: "m1", name: "Teno", message: "gg", at: "2026-12-07T03:01:00Z" }], lastReceivedAt: "2026-12-07T03:01:05Z" }),
  } }));
  const server = app.listen(0);
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/live-feed`)).json();
    assert.equal(body.enabled, true);
    assert.equal(body.kills[0].summary, "Rex killed Teno.");
    assert.equal(body.gameChat[0].message, "gg");
    assert.equal(body.webChatEnabled, false);
  } finally { server.close(); delete process.env.LIVE_FEED_ENABLED; }
});

// ------------------------------------------------------------------ #51
test("loot drops: placed at a region, claimed by the closest dinosaur in range, paid once", async () => {
  const env = { LOOT_DROPS_ENABLED: "1", LOOT_DROP_RADIUS: "3", LOOT_DROP_COINS: "400" };
  assert.throws(() => loot.place({ by: "x" }, { env: {} }), /switched off/);
  assert.throws(() => loot.place({ region: "Atlantis", by: "x" }, { env }), /Unknown region/);
  assert.throws(() => loot.place({ lat: 900, long: 0, by: "x" }, { env }), /between -600 and 600/);
  const now = Date.now();
  const drop = loot.place({ lat: 100, long: 200, by: "staff" }, { env, now });
  assert.equal(drop.coins, 400);
  assert.equal(drop.status, "active");
  const credits = [];
  const credit = async (c) => { credits.push(c); };
  // Out of range: nothing.
  assert.deepEqual(await loot.tick({ characters: [{ steamId: A, name: "Far", location: at(110, 200) }], env, now: now + 1000, credit }), []);
  const won = await loot.tick({ characters: [
    { steamId: A, name: "Close", species: "Dryosaurus", location: at(101, 200) },
    { steamId: B, name: "Closer", species: "Hypsilophodon", location: at(100.5, 200) },
  ], env, now: now + 2000, credit });
  assert.deepEqual(won.map((w) => w.steamId), [B]);
  assert.deepEqual(credits, [{ steamId: B, amount: 400, rewardKey: `loot:${drop.id}` }]);
  // Claimed drops aren't claimed again.
  assert.deepEqual(await loot.tick({ characters: [{ steamId: A, location: at(100, 200) }], env, now: now + 3000, credit }), []);
  assert.equal(loot.list({ now: now + 3000 }).recentClaims[0].claimedBy, "Closer");
});

test("loot drops: failed payments retry, unclaimed drops expire, and the active cap holds", async () => {
  const env = { LOOT_DROPS_ENABLED: "1", LOOT_DROPS_MAX_ACTIVE: "1", LOOT_DROP_MINUTES: "5" };
  const now = Date.now() + 10 * 60_000;
  const drop = loot.place({ region: "Highland", by: "staff", random: () => 0.5 }, { env, now });
  assert.equal(drop.region, "Highland");
  assert.deepEqual(drop.coords, { lat: -127, long: -80 });
  assert.throws(() => loot.place({ by: "staff" }, { env, now }), /already 1 active/);
  let fail = true;
  const paid = [];
  const credit = async (c) => { if (fail) throw new Error("wallet down"); paid.push(c.rewardKey); };
  await loot.tick({ characters: [{ steamId: C, name: "Steg", location: at(-127, -80) }], env, now: now + 1000, credit });
  fail = false;
  await loot.tick({ characters: [], env, now: now + 2000, credit });
  assert.deepEqual(paid, [`loot:${drop.id}`]);
  const second = loot.place({ region: "Delta", by: "staff" }, { env, now: now + 3000 });
  assert.equal(loot.list({ now: now + 3000 + 6 * 60_000 }).active.some((d) => d.id === second.id), false);
});

// ------------------------------------------------------------------ #52
test("queue skip: only active paid supporters at the minimum tier, synced when the list changes", () => {
  if (!db.prepare("PRAGMA table_info(supporter_subscriptions)").all().some((c) => c.name === "stripe_status")) {
    db.exec("ALTER TABLE supporter_subscriptions ADD COLUMN stripe_status TEXT");
  }
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const add = (steam, tier, status, renews = future) => {
    const id = db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steam, "u" + steam.slice(-3)).lastInsertRowid;
    db.prepare("INSERT INTO supporter_subscriptions (user_id, tier, renews_at, stripe_status) VALUES (?,?,?,?)").run(id, tier, renews, status);
  };
  add("76561198000000201", "supporter", "active");
  add("76561198000000202", "legend", "active");
  add("76561198000000203", "guardian", "canceled");
  add("76561198000000204", "guardian", "active", new Date(Date.now() - 86_400_000).toISOString());
  const env = { SUPPORTER_QUEUE_SKIP_ENABLED: "1" };
  assert.deepEqual(queueSkip.eligibleSteamIds({ env }), ["76561198000000201", "76561198000000202"]);
  assert.deepEqual(queueSkip.eligibleSteamIds({ env: { ...env, SUPPORTER_QUEUE_MIN_TIER: "guardian" } }), ["76561198000000202"]);
  const jobs = [];
  const queue = (job) => { jobs.push(job); return { id: "job-" + jobs.length }; };
  assert.equal(queueSkip.sync({ queue, env: {} }).reason, "off");
  assert.equal(queueSkip.sync({ queue, env }).queued, true);
  assert.deepEqual(jobs[0], { action: "sync_vips", params: { steamIds: ["76561198000000201", "76561198000000202"] }, system: true });
  assert.equal(queueSkip.sync({ queue, env }).reason, "unchanged");
  assert.equal(queueSkip.sync({ queue, env, now: Date.now() + 2 * 86_400_000 }).queued, true, "re-sent daily");
  // A queue failure doesn't record the list, so the next run tries again.
  add("76561198000000205", "supporter", "active");
  assert.throws(() => queueSkip.sync({ queue: () => { throw new Error("agent offline"); }, env }), /agent offline/);
  assert.equal(queueSkip.sync({ queue, env }).count, 3);
});

test("queue skip: the console job validates the SteamID list and needs settings.edit", () => {
  assert.equal(access.ACTION_PERMISSIONS.sync_vips, "settings.edit");
  const source = require("node:fs").readFileSync(require.resolve("../server/services/serverManagement.js"), "utf8");
  assert.match(source, /sync_vips: \{ label: "Sync supporter queue skip"/);
  const agent = require("node:fs").readFileSync(require.resolve("../scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(agent, /v0\.7 keeps the supporter queue-skip list/);
  assert.match(agent, /'sync_vips' \{/);
  assert.match(agent, /TIGameStateBase/);
  assert.match(agent, /hand-added VIP/);
  assert.equal(typeof management.queueConsoleAction, "function");
});

// ------------------------------------------------------------------ #54
test("nesting: Brisbane weeks start Monday 00:00 AEST", () => {
  // Wednesday 9 Dec 2026 12:00 AEST -> Monday 7 Dec 00:00 AEST = Sunday 6 Dec 14:00Z.
  assert.equal(new Date(nesting.weekStart(Date.parse("2026-12-09T02:00:00Z"))).toISOString(), "2026-12-06T14:00:00.000Z");
  // Monday 00:30 AEST is still in the new week.
  assert.equal(new Date(nesting.weekStart(Date.parse("2026-12-06T14:30:00Z"))).toISOString(), "2026-12-06T14:00:00.000Z");
  assert.equal(new Date(nesting.weekStart(Date.parse("2026-12-06T13:59:00Z"))).toISOString(), "2026-11-29T14:00:00.000Z");
});

test("nesting: last week's top nesters are paid once, below the minimum gets nothing", async () => {
  const env = { NESTING_LEADERBOARD_ENABLED: "1", NESTING_PRIZES: "3000,2000,1000", NESTING_MIN_HATCHLINGS: "2" };
  const now = Date.parse("2026-12-09T02:00:00Z");
  const asked = [];
  const client = { getNestingLeaderboard: async (q) => { asked.push(q); return { rows: [
    { steamId: A, name: "Mama Maia", hatchlings: 5 }, { steamId: B, name: "Teno Dad", hatchlings: 2 }, { steamId: C, name: "One Egg", hatchlings: 1 },
  ] }; } };
  const credits = [];
  const credit = async (c) => { credits.push(c); };
  assert.equal(await nesting.settle({ client, credit, env, now }), 2);
  assert.equal(asked[0].from, Date.parse("2026-11-29T14:00:00Z"));
  assert.equal(asked[0].to, Date.parse("2026-12-06T14:00:00Z"));
  assert.deepEqual(credits.map((c) => [c.steamId, c.amount]), [[A, 3000], [B, 2000]]);
  assert.match(credits[0].rewardKey, /^nesting:\d+:r1$/);
  assert.equal(await nesting.settle({ client, credit, env, now: now + 60_000 }), 0, "not paid twice");
  const board = await nesting.board(client, { now });
  assert.deepEqual(board.lastWeekPrizes.map((p) => p.amount), [3000, 2000]);
  assert.equal(JSON.stringify(board).includes(A), false, "no SteamIDs in the public board");
});

// ------------------------------------------------------------------ #56
test("pack check: counts only your group near you, against published limits", () => {
  const groupsStore = require("../server/groupsStore");
  const original = groupsStore.getState;
  groupsStore.getState = (id) => ({ current: id === A ? { name: "Herd", members: [{ steamId: A }, { steamId: B }, { steamId: C }] } : null });
  try {
    const status = { characters: [
      { steamId: A, name: "Me", species: "Tenontosaurus", location: at(10, 10) },
      { steamId: B, name: "Mate", species: "Tenontosaurus", location: at(15, 10) },
      { steamId: C, name: "Far mate", species: "Tenontosaurus", location: at(200, 10) },
      { steamId: "76561198000000999", name: "Stranger", species: "Tenontosaurus", location: at(10, 11) },
    ] };
    const policy = { published: true, rules: [], packs: [{ speciesId: "tenontosaurus", maxMembers: 1, note: "" }], compatibility: [] };
    const r = packCheck(A, { status, env: {}, policy });
    assert.equal(r.online, true);
    assert.deepEqual(r.nearby.map((n) => n.name), ["Me", "Mate"]);
    assert.equal(r.checks[0].status, "over-limit");
    assert.equal(JSON.stringify(r).includes("Stranger"), false);
    assert.equal(JSON.stringify(r).includes("location"), false);
    assert.deepEqual(packCheck(B, { status: { characters: [] }, env: {}, policy }), { online: false });
  } finally { groupsStore.getState = original; }
});

// ------------------------------------------------------------------ #57
test("viewer rewards: Twitch link needs a matching state, and one Twitch account per player", async () => {
  const env = { VIEWER_REWARDS_ENABLED: "1", TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "sec", TWITCH_REDIRECT_URI: "https://hollowvalleyisle.com/api/viewer-rewards/callback" };
  const session = {};
  const url = viewers.linkUrl(session, env);
  assert.match(url, /^https:\/\/id\.twitch\.tv\/oauth2\/authorize\?/);
  assert.match(url, new RegExp("state=" + session.twitchLinkState));
  const fetchImpl = (login, id) => async (u) => String(u).includes("/oauth2/token")
    ? { ok: true, json: async () => ({ access_token: "user-token" }) }
    : { ok: true, json: async () => ({ data: [{ id, login }] }) };
  await assert.rejects(viewers.completeLink({ twitchLinkState: "abc" }, A, { code: "c", state: "nope" }, { env, fetchImpl: fetchImpl("viewer1", "111") }), /expired/);
  const s1 = {}; viewers.linkUrl(s1, env);
  assert.deepEqual(await viewers.completeLink(s1, A, { code: "c", state: s1.twitchLinkState }, { env, fetchImpl: fetchImpl("Viewer1", "111") }), { twitchLogin: "viewer1" });
  const s2 = {}; viewers.linkUrl(s2, env);
  await assert.rejects(viewers.completeLink(s2, B, { code: "c", state: s2.twitchLinkState }, { env, fetchImpl: fetchImpl("viewer1", "111") }), /already linked/);
  assert.equal(viewers.mine(A, { env }).linked, "viewer1");
});

test("viewer rewards: linked chatters earn per full hour up to the daily cap, never on their own stream", async () => {
  const env = { VIEWER_REWARDS_ENABLED: "1", TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "sec", TWITCH_BOT_USER_ID: "999", TWITCH_BOT_REFRESH_TOKEN: "r",
    VIEWER_COINS_PER_HOUR: "50", VIEWER_DAILY_HOURS: "1" };
  // Streamer C is approved and live; viewer A (linked as 111) and the streamer's own linked account are in chat.
  const now0 = Date.now();
  db.prepare("INSERT INTO streamers (steam_id, twitch_login, status, created_at_ms) VALUES (?,?,?,?)").run(C, "hvstreamer", "approved", now0);
  db.prepare("INSERT INTO twitch_links (steam_id, twitch_user_id, twitch_login, linked_at_ms) VALUES (?,?,?,?)").run(C, "777", "hvstreamer", now0);
  viewers._resetBotToken();
  const fetchImpl = async (u) => String(u).includes("/oauth2/token")
    ? { ok: true, json: async () => ({ access_token: "bot", expires_in: 3600 }) }
    : { ok: true, status: 200, json: async () => ({ data: [{ user_id: "111" }, { user_id: "777" }, { user_id: "555" }], pagination: {} }) };
  const credits = [];
  const credit = async (c) => { credits.push(c); };
  let now = now0;
  for (let i = 0; i < 15; i += 1) {
    db.prepare(`INSERT INTO streamer_sessions (stream_id, steam_id, twitch_login, first_seen_ms, last_seen_ms, live, broadcaster_id)
      VALUES ('s1', ?, 'hvstreamer', ?, ?, 1, '777') ON CONFLICT(stream_id) DO UPDATE SET last_seen_ms=excluded.last_seen_ms`).run(C, now0, now);
    await viewers.tick({ env, fetchImpl, credit, now });
    now += 5 * 60_000;
  }
  assert.deepEqual(credits.map((c) => [c.steamId, c.amount]), [[A, 50]], "one hour paid to the viewer only, capped at 1 a day");
  assert.match(credits[0].rewardKey, new RegExp(`^viewer:${A}:\\d{4}-\\d{2}-\\d{2}:h1$`));
  assert.equal(typeof streamers.liveSessions, "function");
});

test("viewer rewards: a channel where the bot isn't a moderator is skipped", async () => {
  const env = { VIEWER_REWARDS_ENABLED: "1", TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "sec", TWITCH_BOT_USER_ID: "999", TWITCH_BOT_REFRESH_TOKEN: "r" };
  const fetchImpl = async (u) => String(u).includes("/oauth2/token")
    ? { ok: true, json: async () => ({ access_token: "bot", expires_in: 3600 }) } : { ok: false, status: 403, json: async () => ({}) };
  db.prepare("UPDATE streamer_sessions SET last_seen_ms=? WHERE stream_id='s1'").run(Date.now());
  const r = await viewers.tick({ env, fetchImpl, credit: async () => {} });
  assert.deepEqual(r.skipped, ["hvstreamer"]);
});

// ------------------------------------------------------------------ #58
test("staff applications: one open application, adults only, and staff decisions", () => {
  const env = { STAFF_APPLICATIONS_ENABLED: "1", STAFF_APPLICATION_COOLDOWN_DAYS: "30" };
  const good = { name: "Rexy", discord: "rexy", timezone: "Brisbane", hoursPerWeek: 6, adult: true,
    experience: "Moderated a 200 player Isle server for a year.", why: "I want to help new herbivores settle in." };
  assert.throws(() => apps.apply(A, good, { env: {} }), /closed/);
  assert.throws(() => apps.apply(A, { ...good, adult: false }, { env }), /18 or older/);
  assert.throws(() => apps.apply(A, { ...good, why: "short" }, { env }), /Why you want to join/);
  const now = Date.now();
  const app = apps.apply(A, good, { env, now });
  assert.equal(app.status, "pending");
  assert.throws(() => apps.apply(A, good, { env, now }), /already have/);
  assert.equal(apps.list()[0].discord, "rexy");
  const decided = apps.decide(app.id, "declined", "owner", "Not yet", { now });
  assert.equal(decided.status, "declined");
  assert.throws(() => apps.decide(app.id, "accepted", "owner"), /isn't waiting/);
  assert.throws(() => apps.apply(A, good, { env, now: now + 86_400_000 }), /30 days/);
  assert.equal(apps.apply(A, good, { env, now: now + 31 * 86_400_000 }).status, "pending");
  assert.equal(apps.mine(A, { env }).application.status, "pending");
  assert.equal("discord" in apps.mine(A, { env }).application, false, "player view doesn't echo staff fields");
});

// ------------------------------------------------------------------ #59
test("dino guides: drafts stay private, publishing needs two sections", () => {
  assert.throws(() => dinoGuides.save("godzilla", {}, false, "staff"), /Unknown species/);
  dinoGuides.save("tenontosaurus", { diet: "Ferns and low shrubs." }, false, "staff");
  assert.equal(dinoGuides.publicList().find((s) => s.id === "tenontosaurus").guide, null);
  assert.throws(() => dinoGuides.save("tenontosaurus", { diet: "Ferns." }, true, "staff"), /two sections/);
  dinoGuides.save("tenontosaurus", { diet: "Ferns.", tips: "Stay with the herd.", bogus: "x" }, true, "staff");
  const pub = dinoGuides.publicList().find((s) => s.id === "tenontosaurus");
  assert.equal(pub.guide.tips, "Stay with the herd.");
  assert.equal("bogus" in pub.guide, false);
  assert.ok(dinoGuides.publicList().every((s) => s.id && s.name));
});

// ------------------------------------------------------------------ console
test("console permissions: new community permissions are in the role presets", () => {
  for (const p of ["chat.moderate", "events.loot", "applications.review", "guides.edit"]) assert.ok(access.PERMISSIONS[p], p);
  assert.ok(access.ROLES.helper.includes("chat.moderate"));
  assert.ok(!access.ROLES.helper.includes("events.loot"));
  assert.ok(access.ROLES.admin.includes("applications.review"));
});

test("loot drop message gives the grid cell and exact Lat/Long", () => {
  const { dropMessage } = require("../server/services/lootDrops");
  const msg = dropMessage({ region: "North Plains", coords: { lat: -345, long: 353 }, coins: 500 }, { minutes: 60 });
  assert.match(msg, /^LOOT DROP at [A-T]\d{1,2} \(Lat -345, Long 353\) near North Plains! 500 Valley Coin/);
  assert.ok(msg.length <= 200, msg.length);
});

test("loot drop carcass job targets the drop spot with an allowed species", () => {
  const { carcassJob, CARCASS_SPECIES } = require("../server/services/lootDrops");
  const job = carcassJob({ coords: { lat: -345, long: 353 } }, () => 0);
  assert.equal(job.action, "loot_carcass");
  assert.equal(job.system, true);
  assert.deepEqual(job.params, { x: -345000, y: 353000, species: CARCASS_SPECIES[0], growth: 1 });
  const clean = management.CONSOLE_ACTIONS.loot_carcass.params(job.params);
  assert.deepEqual(clean, job.params);
  assert.throws(() => management.CONSOLE_ACTIONS.loot_carcass.params({ ...job.params, species: "Tyrannosaurus" }), /allowlist/);
  assert.throws(() => management.CONSOLE_ACTIONS.loot_carcass.params({ ...job.params, growth: 0.2 }), /Growth/);
});

test("loot drop guard job targets the drop spot", () => {
  const { guardJob } = require("../server/services/lootDrops");
  const job = guardJob({ coords: { lat: -277.9, long: 229.3 } });
  assert.deepEqual(job, { action: "loot_guard", params: { x: -277900, y: 229300 }, system: true });
  assert.deepEqual(management.CONSOLE_ACTIONS.loot_guard.params(job.params), job.params);
});

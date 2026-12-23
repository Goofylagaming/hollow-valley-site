const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
const herd = require("../server/services/herdEvents");
const boss = require("../server/services/bossEvents");
const automation = require("../automation-platform/src/services/consoleAnnouncementService");

const A = "76561198038977506", B = "76561198137456735";
const line = (type, seq, extra = {}) => ({ type, seq, id: "herd-1798000000", at: 1, species: "Tenontosaurus", from: "South Plains", to: "Swamp", left: 6, players: [], ...extra });
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test("herd: notices go to valley-feed once and pass the automation service's rules", async () => {
  const posts = []; const feed = async (p) => { posts.push(p); };
  const events = [line("herd_start", 1), line("herd_arrived", 2, { left: 4 })];
  assert.deepEqual(await herd.receive(events, { env: {}, feed }), { handled: 2, posted: 2, paid: 0 });
  assert.match(posts[0].message, /Tenontosaurus herd is leaving South Plains for Swamp.*500 Valley Coin/);
  assert.match(posts[1].message, /reached Swamp with 4 still standing/);
  for (const p of posts) assert.deepEqual(automation.validate(p).targets, ["kill-feed"]);
  assert.notEqual(posts[0].requestId, posts[1].requestId);
  assert.deepEqual(await herd.receive(events, { env: {}, feed }), { handled: 0, posted: 0, paid: 0 });
});

test("herd: each player is paid once per migration", async () => {
  const credits = []; const credit = async (c) => { credits.push(c); };
  const id = "herd-1798000100";
  await herd.receive([line("herd_kill", 2, { id, players: [A, A, "bad"] })], { env: {}, credit });
  await herd.receive([line("herd_kill", 3, { id, players: [A] }), line("herd_escort", 4, { id, players: [A, B] })], { env: {}, credit });
  assert.deepEqual(credits.map((c) => [c.steamId, c.amount]), [[A, 500], [B, 500]]);
  assert.ok(credits.every((c) => /^(streamer|viewer|nesting|loot|arena|invite):[\w:-]{8,100}$/.test(c.rewardKey)), "key passes the wallet allowlist");
});

test("herd: failed payouts are retried, switches work, feed trouble does not stop pay", async () => quiet(async () => {
  let down = true; const credits = [];
  const credit = async (c) => { if (down) throw new Error("wallet down"); credits.push(c); };
  const id = "herd-1798000200";
  assert.equal((await herd.receive([line("herd_escort", 1, { id, players: [A] })], { env: {}, credit })).paid, 0);
  down = false;
  const r = await herd.receive([line("herd_arrived", 2, { id })], { env: { HERD_REWARD_COINS: "900" }, credit, feed: async () => { throw new Error("bot down"); } });
  assert.deepEqual(r, { handled: 1, posted: 0, paid: 1 });
  assert.equal(credits[0].amount, 500, "amount is fixed when earned");
  const off = await herd.receive([line("herd_kill", 1, { id: "herd-1798000300", players: [B] }), line("herd_start", 2, { id: "herd-1798000300" })],
    { env: { HERD_REWARDS_ENABLED: "0", HERD_FEED_ENABLED: "0" }, credit, feed: async () => assert.fail("feed is off") });
  assert.deepEqual(off, { handled: 2, posted: 0, paid: 0 });
}));

test("herd: bad lines are dropped and boss lines are left alone", async () => {
  assert.equal(herd.clean(line("herd_start", 1, { species: "x@everyone" })), null);
  assert.equal(herd.clean(line("herd_start", 0)), null);
  assert.equal(herd.clean(line("herd_start", 1, { id: "../x" })), null);
  assert.equal(herd.clean({ type: "died", id: "1700-1" }), null);
  assert.equal(boss.clean(line("herd_kill", 1)), null);
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.ok(!script.includes("events = @($events)"), "@() on a List throws in PowerShell 5.1");
  for (const type of ["herd_start", "herd_kill", "herd_escort", "herd_arrived", "herd_gone"]) assert.ok(script.includes(`'${type}'`));
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
const boss = require("../server/services/bossEvents");

const URL = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789";
const A = "76561198038977506", B = "76561198137456735";

function fakeFetch(log) {
  return async (url, init) => { log.push({ url, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({}) }; };
}

test("boss events: Discord once per event, rewards once per player", async () => {
  const posts = [], credits = [];
  const credit = async (a) => { credits.push(a); };
  const env = { BOSS_DISCORD_WEBHOOK_URL: URL };
  const appeared = { type: "appeared", id: "1700-1", at: 1, x: -277000, y: 230000, nearby: [] };
  const died = { type: "died", id: "1700-1", at: 2, x: -277000, y: 230000, lived: 300, nearby: [A, B, B, "bad", "x"] };
  let r = await boss.receive([appeared, died, { type: "nope", id: "x" }], { env, fetchImpl: fakeFetch(posts), credit });
  assert.deepEqual(r, { handled: 2, posted: 2, paid: 2 });
  assert.match(posts[0].body.content, /Boss Rex has appeared/);
  assert.match(posts[1].body.content, /fallen.*after 5 min.*2 players nearby.*1,000 Valley Coin/);
  assert.deepEqual(posts[0].body.allowed_mentions, { parse: [] });
  assert.deepEqual(credits.map((c) => c.rewardKey), [`loot:boss-1700-1-${A}`, `loot:boss-1700-1-${B}`]);
  assert.ok(credits.every((c) => c.amount === 1000));
  assert.ok(credits.every((c) => /^(streamer|viewer|nesting|loot|arena|invite):[\w:-]{8,100}$/.test(c.rewardKey)), "key passes the wallet allowlist");
  r = await boss.receive([died], { env, fetchImpl: fakeFetch(posts), credit });
  assert.deepEqual(r, { handled: 0, posted: 0, paid: 0 }, "agent retries are no-ops");
});

test("boss events: failed rewards are retried, webhook and rewards can be off", async () => {
  let fail = true; const credits = [];
  const credit = async (a) => { if (fail) throw new Error("wallet down"); credits.push(a); };
  const died = { type: "died", id: "1800-2", at: 2, x: 0, y: 0, lived: 60, nearby: [A] };
  let r = await boss.receive([died], { env: {}, fetchImpl: () => { throw new Error("no webhook expected"); }, credit });
  assert.deepEqual(r, { handled: 1, posted: 0, paid: 0 });
  fail = false;
  r = await boss.receive([died], { env: {}, credit });
  assert.equal(r.paid, 1);
  assert.equal(boss.config({ BOSS_REWARDS_ENABLED: "0" }).rewards, false);
  assert.equal(boss.config({ BOSS_REWARD_COINS: "2500" }).coins, 2500);
  assert.equal(boss.config({ BOSS_DISCORD_WEBHOOK_URL: "https://evil.example/x" }).webhook, null);
});

test("agent relays boss events: announce once, post known fields only", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const fn = script.slice(script.indexOf("function Send-BossEvents"), script.indexOf("function Send-HerbiCareMessages"));
  assert.match(fn, /Invoke-HVRcon -Code 0x10/);
  assert.match(fn, /-gt 120/, "stale lines are dropped");
  assert.ok(fn.indexOf("Remove-Item -LiteralPath $stash") < fn.indexOf("Send-Json -Path '/boss-events'"), "stash removed before posting");
  assert.match(script, /\$null = Send-BossEvents/);
});

test("wild AI packs: events channel via HerbyBot, no rewards, bad fields dropped", async () => {
  const sent = [], credits = [];
  const announce = async (a) => { sent.push(a); };
  const credit = async (a) => { credits.push(a); };
  const pack = { type: "wildgroup", id: "1900-sq3", at: 3, x: -277000, y: 230000, species: "Rex", count: 4, sizes: "100/88/60/40", nearby: [A] };
  const bad = [{ ...pack, id: "1900-sq4", species: "<@1>" }, { ...pack, id: "1900-sq5", count: 40 }, { ...pack, id: "1900-sq6", sizes: "1;2" }];
  let r = await boss.receive([pack, ...bad], { env: {}, announce, credit });
  assert.deepEqual(r, { handled: 1, posted: 1, paid: 0 });
  assert.equal(sent[0].kind, "wildgroup");
  assert.equal(sent[0].id, "1900-sq3");
  assert.match(sent[0].message, /Wild pack spotted.*4 Rex \(100\/88\/60\/40% growth\)/);
  assert.equal(credits.length, 0);
  r = await boss.receive([pack], { env: {}, announce, credit });
  assert.equal(r.handled, 0, "retries do not post twice");
  r = await boss.receive([{ ...pack, id: "1900-sq9" }], { env: { EVENTAI_DISCORD_ALERTS: "0" }, announce, credit });
  assert.deepEqual(r, { handled: 1, posted: 0, paid: 0 }, "EVENTAI_DISCORD_ALERTS=0 stops HerbyBot posts");
});

test("agent relays wild pack lines with fixed regexes", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const fn = script.slice(script.indexOf("function Send-BossEvents"), script.indexOf("function Send-HerbiCareMessages"));
  assert.match(fn, /'appeared', 'died', 'wildgroup'/);
  assert.ok(fn.includes(String.raw`$_ -match '\S'`), "blank-line filter keeps JSON lines");
  assert.ok(fn.includes(String.raw`'^[\w-]{3,40}$'`), "id regex");
  assert.ok(fn.includes(String.raw`'^\d{17}$'`), "steam regex");
  assert.match(fn, /WILD PACK SPOTTED/);
});

test("automation route queues EventAI alerts for the events channel without mentions", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "automation-platform/src/routes/adminRoutes.js"), "utf8");
  const route = src.slice(src.indexOf("router.post('/eventai/alert'"), src.indexOf("router.post('/discord/announce'"));
  assert.match(route, /destination: 'event-announcement'/);
  assert.match(route, /@\(everyone\|here\)/);
  assert.match(route, /nonce: \('eventai-'/);
});

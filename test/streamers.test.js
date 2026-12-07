const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
const streamers = require("../server/services/streamers");
const { db } = require("../server/db");

const ENV = { STREAMERS_ENABLED: "1", TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "secret",
  STREAMERS_DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789",
  STREAMER_COINS_PER_HOUR: "250", STREAMER_DAILY_HOURS: "2" };
const A = "76561198000000001";
const B = "76561198000000002";

function twitch(streams) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith("https://id.twitch.tv/")) return { ok: true, status: 200, json: async () => ({ access_token: "t", expires_in: 3600 }) };
    if (String(url).startsWith("https://api.twitch.tv/")) return { ok: true, status: 200, json: async () => ({ data: streams() }) };
    return { ok: true, status: 204, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}
const stream = (over = {}) => ({ id: "4001", user_login: "rexqueen", type: "live", game_name: "The Isle", title: "Hollow Valley herbi life", viewer_count: 12, started_at: "2026-12-07T02:00:00Z", ...over });

test("registration is closed while switched off and validates channel names", () => {
  assert.throws(() => streamers.register(A, "rexqueen", { env: {} }), /not open/);
  assert.throws(() => streamers.register(A, "x!", { env: ENV }), /Twitch channel/);
  const s = streamers.register(A, "https://www.twitch.tv/RexQueen", { env: ENV });
  assert.equal(s.twitchLogin, "rexqueen");
  assert.equal(s.status, "pending");
  assert.throws(() => streamers.register(B, "rexqueen", { env: ENV }), /already registered/);
});

test("only approved channels streaming The Isle with the keyword count", () => {
  assert.equal(streamers.qualifies(stream(), "Hollow Valley"), true);
  assert.equal(streamers.qualifies(stream({ game_name: "Ark" }), "Hollow Valley"), false);
  assert.equal(streamers.qualifies(stream({ title: "Dino Den grind" }), "Hollow Valley"), false);
});

test("a live stream is announced once and pays each full hour up to the daily cap", async () => {
  db.exec("DELETE FROM streamer_sessions; DELETE FROM streamer_payouts;");
  streamers._resetToken();
  streamers.review(A, "approved", B);
  const credits = [];
  const credit = async (args) => { credits.push(args); };
  const f = twitch(() => [stream()]);
  let now = Date.parse("2026-12-07T02:00:00Z");
  let r = await streamers.tick({ now, env: ENV, fetchImpl: f, credit });
  assert.equal(r.live, 1);
  assert.equal(r.announced, 1);
  // Poll every 3 minutes for 3.5 hours.
  for (let i = 0; i < 70; i += 1) { now += 3 * 60_000; r = await streamers.tick({ now, env: ENV, fetchImpl: f, credit }); }
  assert.equal(f.calls.filter((c) => c.url.startsWith("https://discord.com")).length, 1, "announced once");
  assert.equal(credits.length, 2, "daily cap of 2 hours");
  assert.deepEqual(credits.map((c) => c.rewardKey), ["streamer:4001:h1", "streamer:4001:h2"]);
  assert.equal(streamers.liveNow({ now })[0].twitchLogin, "rexqueen");
});

test("a long gap between polls is not counted, and offline streams drop off", async () => {
  db.exec("DELETE FROM streamer_sessions; DELETE FROM streamer_payouts;");
  const credits = [];
  let live = true;
  const f = twitch(() => (live ? [stream({ id: "5001" })] : []));
  let now = Date.parse("2026-12-08T02:00:00Z");
  await streamers.tick({ now, env: ENV, fetchImpl: f, credit: async (a) => credits.push(a) });
  now += 5 * 3600_000; // website was down for 5 hours
  await streamers.tick({ now, env: ENV, fetchImpl: f, credit: async (a) => credits.push(a) });
  assert.equal(credits.length, 0);
  live = false;
  await streamers.tick({ now: now + 60_000, env: ENV, fetchImpl: f, credit: async (a) => credits.push(a) });
  assert.equal(streamers.liveNow({ now: now + 60_000 }).length, 0);
});

test("a failed payout is retried with the same key", async () => {
  db.exec("DELETE FROM streamer_sessions; DELETE FROM streamer_payouts;");
  const f = twitch(() => [stream({ id: "6001" })]);
  let now = Date.parse("2026-12-09T02:00:00Z");
  let fail = true;
  const keys = [];
  const credit = async (a) => { keys.push(a.rewardKey); if (fail) throw new Error("automation down"); };
  await streamers.tick({ now, env: ENV, fetchImpl: f, credit });
  for (let i = 0; i < 21; i += 1) { now += 3 * 60_000; await streamers.tick({ now, env: ENV, fetchImpl: f, credit }); }
  fail = false;
  now += 3 * 60_000;
  await streamers.tick({ now, env: ENV, fetchImpl: f, credit });
  assert.ok(keys.length >= 2);
  assert.ok(keys.every((k) => k === "streamer:6001:h1"));
  assert.equal(db.prepare("SELECT status FROM streamer_payouts WHERE reward_key='streamer:6001:h1'").get().status, "paid");
});

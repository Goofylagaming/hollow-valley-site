"use strict";

// Stream viewer rewards (roadmap #57).
//
// Players link their Twitch account on /streamers (Twitch sign-in, no extra
// permissions). Every few minutes, for each approved streamer who is live on
// Hollow Valley (#47), the website asks Twitch who is in that stream's chat,
// using a Hollow Valley Twitch bot account that the streamer has made a
// moderator (/mod <bot>). Linked players seen in chat earn
// VIEWER_COINS_PER_HOUR Valley Coin (default 50) for each full hour, up to
// VIEWER_DAILY_HOURS (default 2) a Brisbane day. A streamer never earns viewer
// rewards on their own stream.
//
// Off unless VIEWER_REWARDS_ENABLED=1. Needs TWITCH_CLIENT_ID/SECRET (as #47),
// TWITCH_REDIRECT_URI (…/api/viewer-rewards/callback) for linking, and
// TWITCH_BOT_USER_ID + TWITCH_BOT_REFRESH_TOKEN (scope moderator:read:chatters)
// for the chatters list.
const { randomBytes } = require("node:crypto");
const { db } = require("../db");
const streamers = require("./streamers");

const TICK_MINUTES = 5;

db.exec(`
  CREATE TABLE IF NOT EXISTS twitch_links (
    steam_id TEXT PRIMARY KEY,
    twitch_user_id TEXT NOT NULL UNIQUE,
    twitch_login TEXT NOT NULL,
    linked_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS viewer_watch (
    steam_id TEXT NOT NULL,
    day TEXT NOT NULL,
    minutes REAL NOT NULL DEFAULT 0,
    hours_paid INTEGER NOT NULL DEFAULT 0,
    last_tick_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (steam_id, day)
  );
  CREATE TABLE IF NOT EXISTS viewer_payouts (
    reward_key TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
    error TEXT,
    created_at_ms INTEGER NOT NULL
  );
`);

function config(env = process.env) {
  const n = (v, d, lo, hi) => { const x = Number(v); return Number.isSafeInteger(x) && x >= lo && x <= hi ? x : d; };
  return {
    enabled: env.VIEWER_REWARDS_ENABLED === "1",
    coinsPerHour: n(env.VIEWER_COINS_PER_HOUR, 50, 1, 5000),
    dailyHours: n(env.VIEWER_DAILY_HOURS, 2, 1, 12),
    linkConfigured: Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && /^https:\/\//.test(String(env.TWITCH_REDIRECT_URI || ""))),
    botConfigured: Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && /^\d{1,20}$/.test(String(env.TWITCH_BOT_USER_ID || "")) && env.TWITCH_BOT_REFRESH_TOKEN),
  };
}

function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

// ------------------------------------------------------------ account linking
function linkUrl(session, env = process.env) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.linkConfigured) reject("Twitch linking isn't available yet.", 404);
  const state = randomBytes(18).toString("hex");
  session.twitchLinkState = state;
  const params = new URLSearchParams({ client_id: env.TWITCH_CLIENT_ID, redirect_uri: env.TWITCH_REDIRECT_URI, response_type: "code", scope: "", state });
  return "https://id.twitch.tv/oauth2/authorize?" + params;
}

async function completeLink(session, steamId, { code, state }, { env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const expected = session.twitchLinkState;
  delete session.twitchLinkState;
  if (!expected || typeof state !== "string" || state !== expected) reject("That Twitch sign-in expired. Try linking again.");
  if (!/^\d{17}$/.test(String(steamId || ""))) reject("Link your Steam account first.");
  const tokenRes = await fetchImpl("https://id.twitch.tv/oauth2/token", { method: "POST", body: new URLSearchParams({
    client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET, code: String(code || ""), grant_type: "authorization_code", redirect_uri: env.TWITCH_REDIRECT_URI,
  }) });
  if (!tokenRes.ok) reject("Twitch didn't accept the sign-in. Try again.", 502);
  const { access_token: accessToken } = await tokenRes.json();
  const userRes = await fetchImpl("https://api.twitch.tv/helix/users", { headers: { "Client-Id": env.TWITCH_CLIENT_ID, Authorization: "Bearer " + accessToken } });
  if (!userRes.ok) reject("Couldn't read your Twitch account.", 502);
  const user = (await userRes.json()).data?.[0];
  if (!user || !/^\d{1,20}$/.test(String(user.id)) || !/^[a-zA-Z0-9_]{3,25}$/.test(String(user.login))) reject("Couldn't read your Twitch account.", 502);
  const taken = db.prepare("SELECT steam_id FROM twitch_links WHERE twitch_user_id=?").get(String(user.id));
  if (taken && taken.steam_id !== String(steamId)) reject("That Twitch account is already linked to another player.", 409);
  db.prepare(`INSERT INTO twitch_links (steam_id, twitch_user_id, twitch_login, linked_at_ms) VALUES (?,?,?,?)
    ON CONFLICT(steam_id) DO UPDATE SET twitch_user_id=excluded.twitch_user_id, twitch_login=excluded.twitch_login, linked_at_ms=excluded.linked_at_ms`)
    .run(String(steamId), String(user.id), String(user.login).toLowerCase(), now);
  return { twitchLogin: String(user.login).toLowerCase() };
}

function unlink(steamId) {
  db.prepare("DELETE FROM twitch_links WHERE steam_id=?").run(String(steamId));
}

function mine(steamId, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  const link = db.prepare("SELECT twitch_login FROM twitch_links WHERE steam_id=?").get(String(steamId));
  const today = db.prepare("SELECT minutes, hours_paid FROM viewer_watch WHERE steam_id=? AND day=?").get(String(steamId), streamers.brisbaneDay(now));
  return {
    enabled: cfg.enabled && cfg.linkConfigured,
    linked: link ? link.twitch_login : null,
    coinsPerHour: cfg.coinsPerHour,
    dailyHours: cfg.dailyHours,
    todayMinutes: Math.floor(today?.minutes || 0),
    todayHoursPaid: today?.hours_paid || 0,
  };
}

// ------------------------------------------------------------ chatters
let botToken = null;
async function botAccessToken(env, fetchImpl) {
  if (botToken && botToken.expiresAt > Date.now() + 60_000) return botToken.value;
  const res = await fetchImpl("https://id.twitch.tv/oauth2/token", { method: "POST", body: new URLSearchParams({
    client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: env.TWITCH_BOT_REFRESH_TOKEN,
  }) });
  if (!res.ok) throw new Error("Twitch bot sign-in failed (" + res.status + ")");
  const json = await res.json();
  botToken = { value: json.access_token, expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000 };
  return botToken.value;
}

async function chatters(broadcasterId, env, fetchImpl) {
  const ids = new Set();
  let cursor = "";
  for (let page = 0; page < 10; page += 1) {
    const params = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: env.TWITCH_BOT_USER_ID, first: "1000" });
    if (cursor) params.set("after", cursor);
    const res = await fetchImpl("https://api.twitch.tv/helix/chat/chatters?" + params, {
      headers: { "Client-Id": env.TWITCH_CLIENT_ID, Authorization: "Bearer " + await botAccessToken(env, fetchImpl) },
    });
    if (res.status === 401) botToken = null;
    // 403: the bot isn't a moderator in that channel. Skip the stream, don't fail the rest.
    if (!res.ok) return { ok: false, status: res.status, ids };
    const json = await res.json();
    for (const c of json.data || []) if (/^\d{1,20}$/.test(String(c.user_id))) ids.add(String(c.user_id));
    cursor = json.pagination?.cursor || "";
    if (!cursor) break;
  }
  return { ok: true, ids };
}

async function tick({ now = Date.now(), env = process.env, fetchImpl = globalThis.fetch, credit } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.botConfigured) return { watched: 0, paid: 0, skipped: [] };
  const links = new Map(db.prepare("SELECT steam_id, twitch_user_id FROM twitch_links").all().map((r) => [r.twitch_user_id, r.steam_id]));
  const watching = new Set();
  const skipped = [];
  for (const s of streamers.liveSessions({ now })) {
    const result = await chatters(s.broadcaster_id, env, fetchImpl);
    if (!result.ok) { skipped.push(s.twitch_login); continue; }
    for (const id of result.ids) {
      const steamId = links.get(id);
      if (steamId && steamId !== s.steam_id) watching.add(steamId);
    }
  }
  const day = streamers.brisbaneDay(now);
  let paid = 0;
  for (const steamId of watching) {
    db.prepare("INSERT OR IGNORE INTO viewer_watch (steam_id, day) VALUES (?,?)").run(steamId, day);
    const row = db.prepare("SELECT * FROM viewer_watch WHERE steam_id=? AND day=?").get(steamId, day);
    // One credit per tick however many streams they're in, and never more than the time since the last tick.
    const add = row.last_tick_ms ? Math.min(TICK_MINUTES, Math.max(0, (now - row.last_tick_ms) / 60_000)) : TICK_MINUTES;
    db.prepare("UPDATE viewer_watch SET minutes=minutes+?, last_tick_ms=? WHERE steam_id=? AND day=?").run(add, now, steamId, day);
    paid += await payHours(steamId, day, cfg, now, credit);
  }
  return { watched: watching.size, paid, skipped };
}

async function payHours(steamId, day, cfg, now, credit) {
  if (typeof credit !== "function") return 0;
  const row = db.prepare("SELECT * FROM viewer_watch WHERE steam_id=? AND day=?").get(steamId, day);
  const earned = Math.min(cfg.dailyHours, Math.floor(row.minutes / 60));
  let count = 0;
  for (let hour = row.hours_paid + 1; hour <= earned; hour += 1) {
    const key = `viewer:${steamId}:${day}:h${hour}`;
    db.prepare("INSERT OR IGNORE INTO viewer_payouts (reward_key, steam_id, amount, status, created_at_ms) VALUES (?,?,?,'pending',?)")
      .run(key, steamId, cfg.coinsPerHour, now);
    try {
      await credit({ steamId, amount: cfg.coinsPerHour, rewardKey: key });
      db.prepare("UPDATE viewer_payouts SET status='paid', error=NULL WHERE reward_key=?").run(key);
      db.prepare("UPDATE viewer_watch SET hours_paid=? WHERE steam_id=? AND day=?").run(hour, steamId, day);
      count += 1;
    } catch (error) {
      db.prepare("UPDATE viewer_payouts SET status='failed', error=? WHERE reward_key=?").run(String(error.message).slice(0, 200), key);
      break;
    }
  }
  return count;
}

function start({ credit, intervalMs = TICK_MINUTES * 60_000, env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.botConfigured) return null;
  const timer = setInterval(() => {
    tick({ env, credit }).catch((error) => console.warn("[viewer-rewards]", error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, linkUrl, completeLink, unlink, mine, tick, start, _resetBotToken: () => { botToken = null; } };

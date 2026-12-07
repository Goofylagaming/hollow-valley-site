"use strict";

// Streamer program (roadmap #47).
//
// Players add their Twitch channel; staff approve it. Every few minutes the
// website asks Twitch which approved channels are live playing The Isle with
// the server's name in the title (STREAMER_TITLE_KEYWORD, default
// "Hollow Valley"). A qualifying stream:
//   - is shown on /streamers and in the "Live now" list,
//   - is announced once in Discord (STREAMERS_DISCORD_WEBHOOK_URL),
//   - earns the streamer STREAMER_COINS_PER_HOUR Valley Coin (default 250) for
//     each full hour live, up to STREAMER_DAILY_HOURS (default 3) a Brisbane day.
//
// Viewer watch rewards are not included: Twitch can't tell us who is watching
// without each viewer linking their Twitch account, which is a later step.
//
// Off unless STREAMERS_ENABLED=1. Live checks also need TWITCH_CLIENT_ID and
// TWITCH_CLIENT_SECRET (a Twitch developer application).
const { db } = require("../db");

const STEAM_ID = /^\d{17}$/;
const TWITCH_LOGIN = /^[a-zA-Z0-9_]{4,25}$/;
const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{15,22}\/[\w-]{20,100}$/;
const THE_ISLE_GAME_NAME = "The Isle";
const MAX_GAP_MINUTES = 6;

db.exec(`
  CREATE TABLE IF NOT EXISTS streamers (
    steam_id TEXT PRIMARY KEY,
    twitch_login TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
    created_at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    reviewed_at_ms INTEGER
  );
  CREATE TABLE IF NOT EXISTS streamer_sessions (
    stream_id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    twitch_login TEXT NOT NULL,
    title TEXT,
    started_at TEXT,
    first_seen_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    live INTEGER NOT NULL DEFAULT 1,
    viewers INTEGER NOT NULL DEFAULT 0,
    qualified_minutes REAL NOT NULL DEFAULT 0,
    hours_paid INTEGER NOT NULL DEFAULT 0,
    announced INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_streamer_sessions_steam ON streamer_sessions (steam_id, first_seen_ms DESC);
  CREATE TABLE IF NOT EXISTS streamer_payouts (
    reward_key TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    day TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
    created_at_ms INTEGER NOT NULL,
    error TEXT
  );
`);

// #57 viewer rewards need the broadcaster's Twitch user id for the chatters list.
if (!db.prepare("PRAGMA table_info(streamer_sessions)").all().some((c) => c.name === "broadcaster_id")) {
  db.exec("ALTER TABLE streamer_sessions ADD COLUMN broadcaster_id TEXT");
}

function reject(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function config(env = process.env) {
  const int = (v, d, min, max) => { const n = Number(v); return v != null && v !== "" && Number.isInteger(n) && n >= min && n <= max ? n : d; };
  const hook = String(env.STREAMERS_DISCORD_WEBHOOK_URL || "").trim();
  return {
    enabled: env.STREAMERS_ENABLED === "1",
    twitchConfigured: Boolean(String(env.TWITCH_CLIENT_ID || "").trim() && String(env.TWITCH_CLIENT_SECRET || "").trim()),
    keyword: String(env.STREAMER_TITLE_KEYWORD || "Hollow Valley").trim().slice(0, 40) || "Hollow Valley",
    coinsPerHour: int(env.STREAMER_COINS_PER_HOUR, 250, 0, 10000),
    dailyHours: int(env.STREAMER_DAILY_HOURS, 3, 0, 24),
    webhook: WEBHOOK.test(hook) ? hook : null,
  };
}

// Calendar day in Brisbane (UTC+10, no daylight saving) for the daily cap.
function brisbaneDay(ms) {
  return new Date(ms + 10 * 3600_000).toISOString().slice(0, 10);
}

function publicStreamer(row) {
  return row ? {
    steamId: row.steam_id, twitchLogin: row.twitch_login, status: row.status,
    url: `https://www.twitch.tv/${row.twitch_login}`,
  } : null;
}

function mine(steamId) {
  if (!STEAM_ID.test(String(steamId || ""))) reject("Sign in with Steam first.", 400);
  return publicStreamer(db.prepare("SELECT * FROM streamers WHERE steam_id=?").get(String(steamId)));
}

function register(steamId, twitchLogin, { now = Date.now(), env = process.env } = {}) {
  if (!config(env).enabled) reject("The streamer program is not open yet.", 503);
  if (!STEAM_ID.test(String(steamId || ""))) reject("Sign in with Steam first.", 400);
  const login = String(twitchLogin || "").trim().replace(/^https?:\/\/(www\.)?twitch\.tv\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!TWITCH_LOGIN.test(login)) reject("Enter your Twitch channel name (4 to 25 letters, numbers or underscores).");
  const taken = db.prepare("SELECT steam_id FROM streamers WHERE twitch_login=?").get(login);
  if (taken && taken.steam_id !== String(steamId)) reject("That Twitch channel is already registered to another player.", 409);
  // Changing the channel sends it back for approval.
  db.prepare(`INSERT INTO streamers (steam_id, twitch_login, status, created_at_ms) VALUES (?,?,'pending',?)
    ON CONFLICT(steam_id) DO UPDATE SET twitch_login=excluded.twitch_login, status='pending', created_at_ms=excluded.created_at_ms,
      reviewed_by=NULL, reviewed_at_ms=NULL`).run(String(steamId), login, now);
  return mine(steamId);
}

function remove(steamId) {
  db.prepare("DELETE FROM streamers WHERE steam_id=?").run(String(steamId || ""));
  return true;
}

function review(steamId, decision, by, { now = Date.now() } = {}) {
  if (!["approved", "rejected"].includes(decision)) reject("Choose approve or reject.");
  const row = db.prepare("SELECT * FROM streamers WHERE steam_id=?").get(String(steamId || ""));
  if (!row) reject("Unknown streamer.", 404);
  db.prepare("UPDATE streamers SET status=?, reviewed_by=?, reviewed_at_ms=? WHERE steam_id=?").run(decision, String(by), now, row.steam_id);
  return publicStreamer(db.prepare("SELECT * FROM streamers WHERE steam_id=?").get(row.steam_id));
}

function listAll() {
  return db.prepare("SELECT * FROM streamers ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at_ms DESC LIMIT 500")
    .all().map((r) => {
      const today = brisbaneDay(Date.now());
      const paid = db.prepare("SELECT COALESCE(SUM(amount),0) AS c FROM streamer_payouts WHERE steam_id=? AND status='paid'").get(r.steam_id).c;
      const todayPaid = db.prepare("SELECT COUNT(*) AS n FROM streamer_payouts WHERE steam_id=? AND day=? AND status='paid'").get(r.steam_id, today).n;
      return { ...publicStreamer(r), coinsEarned: paid, hoursPaidToday: todayPaid };
    });
}

function liveNow({ now = Date.now() } = {}) {
  return db.prepare(`SELECT s.* FROM streamer_sessions s JOIN streamers t ON t.steam_id = s.steam_id AND t.status='approved'
    WHERE s.live=1 AND s.last_seen_ms >= ? ORDER BY s.viewers DESC`).all(now - MAX_GAP_MINUTES * 60_000)
    .map((s) => ({ twitchLogin: s.twitch_login, title: s.title, viewers: s.viewers, startedAt: s.started_at, url: `https://www.twitch.tv/${s.twitch_login}` }));
}

// ---------------------------------------------------------------- Twitch
let token = null;
async function twitchToken(env, fetchImpl) {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const body = new URLSearchParams({ client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET, grant_type: "client_credentials" });
  const res = await fetchImpl("https://id.twitch.tv/oauth2/token", { method: "POST", body });
  if (!res.ok) throw new Error("Twitch sign-in failed (" + res.status + ")");
  const data = await res.json();
  token = { value: String(data.access_token), expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return token.value;
}

async function liveStreams(logins, env, fetchImpl) {
  const out = [];
  for (let i = 0; i < logins.length; i += 100) {
    const params = new URLSearchParams();
    for (const l of logins.slice(i, i + 100)) params.append("user_login", l);
    const res = await fetchImpl("https://api.twitch.tv/helix/streams?" + params, {
      headers: { "Client-Id": env.TWITCH_CLIENT_ID, Authorization: "Bearer " + await twitchToken(env, fetchImpl) },
    });
    if (res.status === 401) token = null;
    if (!res.ok) throw new Error("Twitch streams lookup failed (" + res.status + ")");
    out.push(...((await res.json()).data || []));
  }
  return out;
}

function qualifies(stream, keyword) {
  return stream?.type === "live"
    && String(stream.game_name || "").toLowerCase() === THE_ISLE_GAME_NAME.toLowerCase()
    && String(stream.title || "").toLowerCase().includes(keyword.toLowerCase());
}

// One poll: update sessions from Twitch's answer, announce new streams, pay hours.
async function tick({ now = Date.now(), env = process.env, fetchImpl = globalThis.fetch, credit } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.twitchConfigured) return { live: 0, announced: 0, paid: 0 };
  const approved = db.prepare("SELECT steam_id, twitch_login FROM streamers WHERE status='approved'").all();
  const byLogin = new Map(approved.map((r) => [r.twitch_login, r.steam_id]));
  const streams = approved.length ? await liveStreams([...byLogin.keys()], env, fetchImpl) : [];
  const seen = new Set();
  let announced = 0;
  let paid = 0;
  for (const s of streams) {
    const login = String(s.user_login || "").toLowerCase();
    const steamId = byLogin.get(login);
    if (!steamId || !qualifies(s, cfg.keyword) || !/^\d{1,30}$/.test(String(s.id))) continue;
    seen.add(String(s.id));
    const row = db.prepare("SELECT * FROM streamer_sessions WHERE stream_id=?").get(String(s.id));
    const title = String(s.title || "").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 140);
    const viewers = Math.max(0, Math.min(1e6, Number(s.viewer_count) || 0));
    if (!row) {
      db.prepare(`INSERT INTO streamer_sessions (stream_id, steam_id, twitch_login, title, started_at, first_seen_ms, last_seen_ms, viewers)
        VALUES (?,?,?,?,?,?,?,?)`).run(String(s.id), steamId, login, title, String(s.started_at || ""), now, now, viewers);
    } else {
      // Count only the time between polls, never a long gap (the site was down, or the stream dropped).
      const gap = Math.min(MAX_GAP_MINUTES, Math.max(0, (now - row.last_seen_ms) / 60_000));
      db.prepare("UPDATE streamer_sessions SET title=?, last_seen_ms=?, live=1, viewers=?, qualified_minutes=qualified_minutes+? WHERE stream_id=?")
        .run(title, now, viewers, gap, row.stream_id);
    }
    if (/^\d{1,20}$/.test(String(s.user_id || ""))) {
      db.prepare("UPDATE streamer_sessions SET broadcaster_id=? WHERE stream_id=?").run(String(s.user_id), String(s.id));
    }
    const session = db.prepare("SELECT * FROM streamer_sessions WHERE stream_id=?").get(String(s.id));
    if (!session.announced && cfg.webhook) {
      try {
        const res = await fetchImpl(cfg.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          content: `🔴 **${login}** is live on Hollow Valley: ${title}\nhttps://www.twitch.tv/${login}`,
          allowed_mentions: { parse: [] },
        }) });
        if (res.ok) { db.prepare("UPDATE streamer_sessions SET announced=1 WHERE stream_id=?").run(session.stream_id); announced += 1; }
      } catch (error) { console.warn("[streamers] announce failed:", error.message); }
    }
    paid += await payHours(session, cfg, now, credit);
  }
  db.prepare(`UPDATE streamer_sessions SET live=0 WHERE live=1 AND stream_id NOT IN (${[...seen].map(() => "?").join(",") || "''"})`).run(...seen);
  return { live: seen.size, announced, paid };
}

async function payHours(session, cfg, now, credit) {
  if (typeof credit !== "function" || cfg.coinsPerHour <= 0) return 0;
  let count = 0;
  const earned = Math.floor(session.qualified_minutes / 60);
  for (let hour = session.hours_paid + 1; hour <= earned; hour += 1) {
    const day = brisbaneDay(now);
    const today = db.prepare("SELECT COUNT(*) AS n FROM streamer_payouts WHERE steam_id=? AND day=? AND status!='failed'").get(session.steam_id, day).n;
    if (today >= cfg.dailyHours) break;
    const key = `streamer:${session.stream_id}:h${hour}`;
    db.prepare("INSERT OR IGNORE INTO streamer_payouts (reward_key, steam_id, day, amount, status, created_at_ms) VALUES (?,?,?,?,'pending',?)")
      .run(key, session.steam_id, day, cfg.coinsPerHour, now);
    try {
      await credit({ steamId: session.steam_id, amount: cfg.coinsPerHour, rewardKey: key });
      db.prepare("UPDATE streamer_payouts SET status='paid', error=NULL WHERE reward_key=?").run(key);
      db.prepare("UPDATE streamer_sessions SET hours_paid=? WHERE stream_id=?").run(hour, session.stream_id);
      count += 1;
    } catch (error) {
      // The key makes a retry safe: the wallet ignores a key it has already paid.
      db.prepare("UPDATE streamer_payouts SET status='failed', error=? WHERE reward_key=?").run(String(error.message).slice(0, 200), key);
      break;
    }
  }
  return count;
}

function start({ credit, intervalMs = 3 * 60_000, env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.twitchConfigured) return null;
  const timer = setInterval(() => {
    tick({ env, credit }).catch((error) => console.warn("[streamers]", error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

// Live, approved streams with their Twitch ids, for viewer rewards (#57).
function liveSessions({ now = Date.now() } = {}) {
  return db.prepare(`SELECT s.stream_id, s.steam_id, s.twitch_login, s.broadcaster_id FROM streamer_sessions s
    JOIN streamers t ON t.steam_id = s.steam_id AND t.status='approved'
    WHERE s.live=1 AND s.last_seen_ms >= ? AND s.broadcaster_id IS NOT NULL`).all(now - MAX_GAP_MINUTES * 60_000);
}

module.exports = { config, brisbaneDay, mine, register, remove, review, listAll, liveNow, liveSessions, qualifies, tick, start, twitchAppToken: (env, f) => twitchToken(env, f), _resetToken: () => { token = null; } };

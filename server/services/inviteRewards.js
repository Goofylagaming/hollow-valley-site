"use strict";

// Invite rewards (roadmap #48). INVITE_REWARDS_ENABLED=1.
//
// Every Steam-linked player gets a personal invite link
// (hollowvalleyisle.com/join/<code>). A friend who opens it and then signs in
// on the website within INVITE_NEW_ACCOUNT_DAYS (default 3) of creating their
// website account is recorded as invited. If, in the INVITE_STAY_DAYS
// (default 7) after that, the friend plays on the server on at least
// INVITE_ACTIVE_DAYS (default 4) different days, both get Valley Coin:
// INVITE_REWARD_COINS (default 2,000) to the inviter and INVITE_FRIEND_COINS
// (default 1,000) to the friend, once (reward keys invite:...). An inviter can
// earn at most INVITE_MONTHLY_CAP (default 10) rewards per month.
//
// About Discord: counting who joined the Discord through whose invite needs
// the Discord bot to watch every join, which the website can't do. The link
// above works for everyone, and the landing page offers the Discord invite in
// DISCORD_INVITE_URL so the friend can join both.
const { randomBytes } = require("node:crypto");
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS invite_codes (
    steam_id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    created_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invite_claims (
    friend_steam_id TEXT PRIMARY KEY,
    inviter_steam_id TEXT NOT NULL,
    friend_name TEXT,
    claimed_at_ms INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','qualified','expired','capped')),
    qualified_at_ms INTEGER,
    inviter_paid INTEGER NOT NULL DEFAULT 0,
    friend_paid INTEGER NOT NULL DEFAULT 0,
    pay_error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_invite_claims_inviter ON invite_claims (inviter_steam_id, claimed_at_ms DESC);
  CREATE TABLE IF NOT EXISTS invite_activity (
    steam_id TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (steam_id, day)
  );
`);

const name = "inviteRewards";
const BRISBANE_OFFSET_MS = 10 * 3600_000;
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.INVITE_REWARDS_ENABLED === "1",
    newAccountDays: num(env.INVITE_NEW_ACCOUNT_DAYS, 3, 1, 30),
    stayDays: num(env.INVITE_STAY_DAYS, 7, 1, 60),
    activeDays: Math.round(num(env.INVITE_ACTIVE_DAYS, 4, 1, 30)),
    inviterCoins: Math.round(num(env.INVITE_REWARD_COINS, 2000, 0, 100000)),
    friendCoins: Math.round(num(env.INVITE_FRIEND_COINS, 1000, 0, 100000)),
    monthlyCap: Math.round(num(env.INVITE_MONTHLY_CAP, 10, 1, 1000)),
    discordUrl: /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,40}$/.test(String(env.DISCORD_INVITE_URL || "")) ? env.DISCORD_INVITE_URL : null,
  };
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
const day = (ms) => new Date(ms + BRISBANE_OFFSET_MS).toISOString().slice(0, 10);
const STEAM = /^\d{17}$/;

function codeFor(steamId) {
  if (!STEAM.test(String(steamId))) reject("Link your Steam account first.", 403);
  const row = db.prepare("SELECT code FROM invite_codes WHERE steam_id=?").get(String(steamId));
  if (row) return row.code;
  for (let i = 0; i < 5; i++) {
    const code = randomBytes(6).toString("base64url").replace(/[-_]/g, "").slice(0, 8).toUpperCase();
    if (code.length < 8) continue;
    try {
      db.prepare("INSERT INTO invite_codes (steam_id, code, created_at_ms) VALUES (?,?,?)").run(String(steamId), code, Date.now());
      return code;
    } catch { /* code taken: try another */ }
  }
  reject("Couldn't make an invite code. Try again.", 500);
}
function inviterOf(code) {
  const c = String(code || "").toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(c)) return null;
  return db.prepare("SELECT steam_id FROM invite_codes WHERE code=?").get(c)?.steam_id || null;
}
function inviterName(steamId) {
  return db.prepare("SELECT username FROM users WHERE steam_id=?").get(String(steamId))?.username || "A Hollow Valley player";
}

function state(user, { env = process.env, now = Date.now() } = {}) {
  const cfg = config(env);
  const steamId = String(user?.steam_id || "");
  if (!cfg.enabled || !STEAM.test(steamId)) return { enabled: cfg.enabled, steamLinked: STEAM.test(steamId), rules: publicRules(cfg) };
  const friends = db.prepare("SELECT * FROM invite_claims WHERE inviter_steam_id=? ORDER BY claimed_at_ms DESC LIMIT 50").all(steamId).map((c) => ({
    name: c.friend_name, status: c.status, since: new Date(c.claimed_at_ms).toISOString(),
    activeDays: activeDays(c.friend_steam_id, c.claimed_at_ms, cfg),
    decidesBy: new Date(c.claimed_at_ms + cfg.stayDays * 86_400_000).toISOString(),
  }));
  const mine = db.prepare("SELECT * FROM invite_claims WHERE friend_steam_id=?").get(steamId);
  return {
    enabled: true, steamLinked: true, code: codeFor(steamId), link: `/join/${codeFor(steamId)}`, rules: publicRules(cfg), friends,
    invitedBy: mine ? { name: inviterName(mine.inviter_steam_id), status: mine.status, activeDays: activeDays(steamId, mine.claimed_at_ms, cfg) } : null,
  };
}
function publicRules(cfg) {
  return { stayDays: cfg.stayDays, activeDays: cfg.activeDays, inviterCoins: cfg.inviterCoins, friendCoins: cfg.friendCoins, monthlyCap: cfg.monthlyCap, discordUrl: cfg.discordUrl };
}

function activeDays(steamId, sinceMs, cfg) {
  return db.prepare("SELECT COUNT(*) AS n FROM invite_activity WHERE steam_id=? AND day>=? AND day<=?")
    .get(String(steamId), day(sinceMs), day(sinceMs + cfg.stayDays * 86_400_000)).n;
}

function landing(code, { env = process.env } = {}) {
  const cfg = config(env);
  const inviter = cfg.enabled ? inviterOf(code) : null;
  return { enabled: cfg.enabled, valid: Boolean(inviter), inviter: inviter ? inviterName(inviter) : null, rules: publicRules(cfg) };
}

function claim(user, code, { env = process.env, now = Date.now() } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) reject("Invite rewards are switched off.", 404);
  const steamId = String(user?.steam_id || "");
  if (!STEAM.test(steamId)) reject("Sign in with Steam to accept the invite.", 403);
  const inviter = inviterOf(code);
  if (!inviter) reject("That invite link isn't valid.", 404);
  if (inviter === steamId) reject("You can't invite yourself.");
  if (db.prepare("SELECT 1 FROM invite_claims WHERE friend_steam_id=?").get(steamId)) reject("You've already accepted an invite.", 409);
  const created = Date.parse(String(user.created_at || "").replace(" ", "T") + "Z");
  if (!Number.isFinite(created) || now - created > cfg.newAccountDays * 86_400_000) reject("Invites are for new players: your account is older than that.", 409);
  db.prepare("INSERT INTO invite_claims (friend_steam_id, inviter_steam_id, friend_name, claimed_at_ms, status) VALUES (?,?,?,?, 'pending')")
    .run(steamId, inviter, String(user.username || "New player").slice(0, 40), now);
  return state(user, { env, now });
}

// worldWatch feature: record play days for pending friends, then settle.
async function observe(ctx) {
  const cfg = config(ctx.env);
  if (!cfg.enabled) return null;
  const pending = new Set(db.prepare("SELECT friend_steam_id FROM invite_claims WHERE status='pending'").all().map((r) => r.friend_steam_id));
  const today = day(ctx.now);
  for (const c of ctx.chars) if (pending.has(c.steamId) && c.species) db.prepare("INSERT OR IGNORE INTO invite_activity (steam_id, day) VALUES (?,?)").run(c.steamId, today);
  return settle({ now: ctx.now, env: ctx.env, credit: ctx.actions?.credit });
}

async function settle({ now = Date.now(), env = process.env, credit } = {}) {
  const cfg = config(env);
  const done = [];
  for (const c of db.prepare("SELECT * FROM invite_claims WHERE status='pending'").all()) {
    const days = activeDays(c.friend_steam_id, c.claimed_at_ms, cfg);
    if (days >= cfg.activeDays) {
      const monthStart = Date.parse(day(now).slice(0, 7) + "-01T00:00:00Z") - BRISBANE_OFFSET_MS;
      const used = db.prepare("SELECT COUNT(*) AS n FROM invite_claims WHERE inviter_steam_id=? AND status='qualified' AND qualified_at_ms>=?").get(c.inviter_steam_id, monthStart).n;
      db.prepare("UPDATE invite_claims SET status=?, qualified_at_ms=? WHERE friend_steam_id=?").run(used >= cfg.monthlyCap ? "capped" : "qualified", now, c.friend_steam_id);
      done.push(c.friend_steam_id);
    } else if (now > c.claimed_at_ms + cfg.stayDays * 86_400_000 + 86_400_000) {
      db.prepare("UPDATE invite_claims SET status='expired' WHERE friend_steam_id=?").run(c.friend_steam_id);
    }
  }
  if (typeof credit === "function") {
    for (const c of db.prepare("SELECT * FROM invite_claims WHERE status IN ('qualified','capped') AND (inviter_paid=0 OR friend_paid=0)").all()) {
      try {
        if (!c.inviter_paid && c.status === "qualified" && cfg.inviterCoins > 0) {
          await credit({ steamId: c.inviter_steam_id, amount: cfg.inviterCoins, rewardKey: `invite:inviter:${c.friend_steam_id}` });
        }
        db.prepare("UPDATE invite_claims SET inviter_paid=1 WHERE friend_steam_id=?").run(c.friend_steam_id);
        if (!c.friend_paid && cfg.friendCoins > 0) {
          await credit({ steamId: c.friend_steam_id, amount: cfg.friendCoins, rewardKey: `invite:friend:${c.friend_steam_id}` });
        }
        db.prepare("UPDATE invite_claims SET friend_paid=1, pay_error=NULL WHERE friend_steam_id=?").run(c.friend_steam_id);
      } catch (error) {
        db.prepare("UPDATE invite_claims SET pay_error=? WHERE friend_steam_id=?").run(String(error.message).slice(0, 200), c.friend_steam_id);
      }
    }
  }
  return done;
}

function staffList(limit = 100) {
  return db.prepare("SELECT * FROM invite_claims ORDER BY claimed_at_ms DESC LIMIT ?").all(limit).map((c) => ({
    friend: c.friend_name, friendSteamId: c.friend_steam_id, inviterSteamId: c.inviter_steam_id, inviter: inviterName(c.inviter_steam_id),
    status: c.status, since: new Date(c.claimed_at_ms).toISOString(), paid: Boolean(c.inviter_paid && c.friend_paid), error: c.pay_error,
  }));
}

module.exports = { name, config, codeFor, inviterOf, state, landing, claim, observe, settle, staffList };

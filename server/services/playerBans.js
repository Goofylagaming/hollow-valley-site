"use strict";

// Bans and strikes (roadmap #36).
//
// The website keeps the ban list. A banned player who is seen online is kicked
// through the console's existing, proven RCON kick; the game's own RCON ban
// command is not used because its argument format is not verified on our server.
// That keeps timed bans and unbans exact: a ban ends when its time ends.
//
// Strikes expire after STRIKE_EXPIRY_DAYS (default 30). When a player's active
// strikes reach a step of STRIKE_LADDER ("count:minutes,..."; 0 minutes means
// permanent), a ban is added automatically. Default: 3 = 1 day, 5 = 7 days,
// 7 = permanent.
//
// Off unless PLAYER_BANS_ENABLED=1. Enforcement kicks also need the console's
// write gates (HV_MANAGEMENT_WRITES_ENABLED and the VPS agent's -AllowTaskWrites).
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

const STEAM_ID = /^\d{17}$/;
const DAY_MS = 24 * 3600_000;
const MAX_BAN_MINUTES = 365 * 24 * 60;

db.exec(`
  CREATE TABLE IF NOT EXISTS player_bans (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    player_name TEXT,
    reason TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('staff','strikes')),
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER,
    lifted_at_ms INTEGER,
    lifted_by TEXT,
    lift_reason TEXT,
    last_kick_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_player_bans_steam ON player_bans (steam_id, created_at_ms DESC);
  CREATE TABLE IF NOT EXISTS player_strikes (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    removed_at_ms INTEGER,
    removed_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_player_strikes_steam ON player_strikes (steam_id, created_at_ms DESC);
`);

function enabled(env = process.env) {
  return env.PLAYER_BANS_ENABLED === "1";
}

function reject(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function steamId(value) {
  const id = String(value == null ? "" : value).trim();
  if (!STEAM_ID.test(id)) reject("A valid 17-digit Steam ID is required.");
  return id;
}

function text(value, label, max) {
  const t = String(value == null ? "" : value).replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (!t) reject(`${label} is required.`);
  if (t.length > max) reject(`${label} must be ${max} characters or fewer.`);
  return t;
}

function config(env = process.env) {
  const days = Number(env.STRIKE_EXPIRY_DAYS);
  return {
    enabled: enabled(env),
    strikeExpiryDays: Number.isFinite(days) && days >= 1 && days <= 365 ? Math.round(days) : 30,
    ladder: parseLadder(env.STRIKE_LADDER),
  };
}

// "3:1440,5:10080,7:0" -> [{ strikes: 3, minutes: 1440 }, ...] sorted by strikes.
function parseLadder(raw) {
  const fallback = [{ strikes: 3, minutes: 1440 }, { strikes: 5, minutes: 10080 }, { strikes: 7, minutes: 0 }];
  if (raw == null || String(raw).trim() === "") return fallback;
  const steps = [];
  for (const part of String(raw).split(",")) {
    const m = /^\s*(\d{1,2})\s*:\s*(\d{1,6})\s*$/.exec(part);
    if (!m) return fallback;
    const strikes = Number(m[1]);
    const minutes = Number(m[2]);
    if (strikes < 1 || minutes > MAX_BAN_MINUTES) return fallback;
    steps.push({ strikes, minutes });
  }
  steps.sort((a, b) => a.strikes - b.strikes);
  return steps.length ? steps : fallback;
}

function isActiveBan(row, now) {
  return row && row.lifted_at_ms == null && (row.expires_at_ms == null || row.expires_at_ms > now);
}

function publicBan(row, now = Date.now()) {
  if (!row) return null;
  return {
    id: row.id,
    steamId: row.steam_id,
    playerName: row.player_name || null,
    reason: row.reason,
    source: row.source,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at_ms).toISOString(),
    expiresAt: row.expires_at_ms == null ? null : new Date(row.expires_at_ms).toISOString(),
    permanent: row.expires_at_ms == null,
    active: isActiveBan(row, now),
    liftedAt: row.lifted_at_ms == null ? null : new Date(row.lifted_at_ms).toISOString(),
    liftedBy: row.lifted_by || null,
    liftReason: row.lift_reason || null,
  };
}

function publicStrike(row, now = Date.now()) {
  return {
    id: row.id,
    steamId: row.steam_id,
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at_ms).toISOString(),
    expiresAt: new Date(row.expires_at_ms).toISOString(),
    active: row.removed_at_ms == null && row.expires_at_ms > now,
    removedAt: row.removed_at_ms == null ? null : new Date(row.removed_at_ms).toISOString(),
  };
}

function activeBan(id, { now = Date.now() } = {}) {
  const rows = db.prepare("SELECT * FROM player_bans WHERE steam_id=? AND lifted_at_ms IS NULL ORDER BY created_at_ms DESC").all(steamId(id));
  // The ban that ends last wins (a permanent ban beats any timed one).
  let best = null;
  for (const r of rows) {
    if (!isActiveBan(r, now)) continue;
    if (!best || r.expires_at_ms == null || (best.expires_at_ms != null && r.expires_at_ms > best.expires_at_ms)) best = r;
    if (best.expires_at_ms == null) break;
  }
  return best;
}

function activeStrikes(id, now = Date.now()) {
  return db.prepare("SELECT * FROM player_strikes WHERE steam_id=? AND removed_at_ms IS NULL AND expires_at_ms > ? ORDER BY created_at_ms ASC")
    .all(steamId(id), now);
}

function insertBan({ steam, name, reason, source, by, minutes, now }) {
  const id = randomUUID();
  db.prepare(`INSERT INTO player_bans (id, steam_id, player_name, reason, source, created_by, created_at_ms, expires_at_ms)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, steam, name || null, reason, source, by, now, minutes === 0 ? null : now + minutes * 60_000);
  return db.prepare("SELECT * FROM player_bans WHERE id=?").get(id);
}

function ban({ steamId: target, playerName = null, reason, minutes, by }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Bans are switched off.", 503);
  const steam = steamId(target);
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 0 || n > MAX_BAN_MINUTES) reject("Ban length must be 0 (permanent) or up to 365 days in minutes.");
  const row = insertBan({
    steam, name: playerName ? text(playerName, "Player name", 60) : null,
    reason: text(reason, "Reason", 200), source: "staff", by: steamId(by), minutes: n, now,
  });
  return publicBan(row, now);
}

function unban({ banId, reason, by }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Bans are switched off.", 503);
  const row = db.prepare("SELECT * FROM player_bans WHERE id=?").get(String(banId || ""));
  if (!row) reject("Unknown ban.", 404);
  if (!isActiveBan(row, now)) reject("That ban has already ended.", 409);
  db.prepare("UPDATE player_bans SET lifted_at_ms=?, lifted_by=?, lift_reason=? WHERE id=?")
    .run(now, steamId(by), text(reason, "Reason", 200), row.id);
  return publicBan(db.prepare("SELECT * FROM player_bans WHERE id=?").get(row.id), now);
}

// Brings a ban's end forward. It can never make a ban longer.
function shorten({ banId, minutes }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Bans are switched off.", 503);
  const row = db.prepare("SELECT * FROM player_bans WHERE id=?").get(String(banId || ""));
  if (!row) reject("Unknown ban.", 404);
  if (!isActiveBan(row, now)) reject("That ban has already ended.", 409);
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 1 || n > MAX_BAN_MINUTES) reject("Choose a new ban length of up to 365 days.");
  const end = now + n * 60_000;
  if (row.expires_at_ms != null && end >= row.expires_at_ms) reject("That would not make the ban shorter.", 409);
  db.prepare("UPDATE player_bans SET expires_at_ms=? WHERE id=?").run(end, row.id);
  return publicBan({ ...row, expires_at_ms: end }, now);
}

function banById(id, { now = Date.now() } = {}) {
  return publicBan(db.prepare("SELECT * FROM player_bans WHERE id=?").get(String(id || "")), now);
}

// Adds a strike, then applies the highest ladder step the player has reached
// that is not already covered by an equal or longer strike ban.
function strike({ steamId: target, reason, by }, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) reject("Strikes are switched off.", 503);
  const steam = steamId(target);
  const id = randomUUID();
  db.prepare(`INSERT INTO player_strikes (id, steam_id, reason, created_by, created_at_ms, expires_at_ms)
    VALUES (?,?,?,?,?,?)`).run(id, steam, text(reason, "Reason", 200), steamId(by), now, now + cfg.strikeExpiryDays * DAY_MS);
  const count = activeStrikes(steam, now).length;
  let autoBan = null;
  const step = [...cfg.ladder].reverse().find((s) => count >= s.strikes);
  if (step) {
    const wantedEnd = step.minutes === 0 ? Infinity : now + step.minutes * 60_000;
    const current = activeBan(steam, { now });
    const currentEnd = current ? (current.expires_at_ms == null ? Infinity : current.expires_at_ms) : 0;
    if (wantedEnd > currentEnd) {
      autoBan = publicBan(insertBan({
        steam, name: null, reason: `${count} active strikes`, source: "strikes", by: steamId(by),
        minutes: step.minutes, now,
      }), now);
    }
  }
  return { strike: publicStrike(db.prepare("SELECT * FROM player_strikes WHERE id=?").get(id), now), activeStrikes: count, autoBan };
}

function removeStrike({ strikeId, by }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Strikes are switched off.", 503);
  const row = db.prepare("SELECT * FROM player_strikes WHERE id=?").get(String(strikeId || ""));
  if (!row) reject("Unknown strike.", 404);
  if (row.removed_at_ms != null) reject("That strike was already removed.", 409);
  db.prepare("UPDATE player_strikes SET removed_at_ms=?, removed_by=? WHERE id=?").run(now, steamId(by), row.id);
  return publicStrike(db.prepare("SELECT * FROM player_strikes WHERE id=?").get(row.id), now);
}

function playerRecord(target, { now = Date.now() } = {}) {
  const steam = steamId(target);
  return {
    steamId: steam,
    activeBan: publicBan(activeBan(steam, { now }), now),
    bans: db.prepare("SELECT * FROM player_bans WHERE steam_id=? ORDER BY created_at_ms DESC LIMIT 50").all(steam).map((r) => publicBan(r, now)),
    strikes: db.prepare("SELECT * FROM player_strikes WHERE steam_id=? ORDER BY created_at_ms DESC LIMIT 50").all(steam).map((r) => publicStrike(r, now)),
    activeStrikes: activeStrikes(steam, now).length,
  };
}

function listActiveBans({ now = Date.now() } = {}) {
  return db.prepare("SELECT * FROM player_bans WHERE lifted_at_ms IS NULL AND (expires_at_ms IS NULL OR expires_at_ms > ?) ORDER BY created_at_ms DESC LIMIT 500")
    .all(now).map((r) => publicBan(r, now));
}

function steamIdOf(entry) {
  const id = String(entry?.steamId ?? entry?.SteamId ?? entry?.PlayerID ?? entry?.playerId ?? entry ?? "").trim();
  return STEAM_ID.test(id) ? id : null;
}

// Finds banned players in the online list and asks queueKick to remove them.
// A player is kicked at most once per KICK_RETRY_MS, so a failed kick is retried
// on a later sweep without flooding the job queue.
const KICK_RETRY_MS = 60_000;
function enforce(onlinePlayers, { queueKick, now = Date.now(), env = process.env } = {}) {
  if (!enabled(env) || typeof queueKick !== "function") return [];
  const kicked = [];
  const seen = new Set();
  for (const entry of Array.isArray(onlinePlayers) ? onlinePlayers : []) {
    const steam = steamIdOf(entry);
    if (!steam || seen.has(steam)) continue;
    seen.add(steam);
    const row = activeBan(steam, { now });
    if (!row) continue;
    if (row.last_kick_at_ms != null && now - row.last_kick_at_ms < KICK_RETRY_MS) continue;
    const until = row.expires_at_ms == null ? "permanently" : `until ${new Date(row.expires_at_ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    try {
      const appeal = env.HV_SUPPORT_TICKETS_ENABLED === "true" ? ". Appeal at hollowvalleyisle.com/support" : "";
      queueKick(steam, `Banned ${until}${appeal}`);
      db.prepare("UPDATE player_bans SET last_kick_at_ms=? WHERE id=?").run(now, row.id);
      kicked.push(steam);
    } catch (error) {
      // Another kick still pending, or writes off: try again on the next sweep.
      if (error?.status === 500) console.warn("[player-bans] kick failed:", error.message);
    }
  }
  return kicked;
}

function start({ getOnline, queueKick, intervalMs = 30_000, env = process.env } = {}) {
  if (!enabled(env)) return null;
  const timer = setInterval(() => {
    try { enforce(getOnline(), { queueKick, env }); }
    catch (error) { console.warn("[player-bans] sweep warning:", error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = {
  enabled, config, parseLadder, ban, unban, shorten, banById, strike, removeStrike,
  activeBan: (id, o) => publicBan(activeBan(id, o)), playerRecord, listActiveBans, enforce, start,
};

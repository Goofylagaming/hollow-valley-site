"use strict";

// Server care: small jobs that keep the game server light. Each has its own
// switch and all are off by default.
//
// Timed corpse clean-up (CORPSE_CLEANUP_ENABLED=1)
//   Every CORPSE_CLEANUP_HOURS (default 4) of game uptime the website warns
//   players in game, then CORPSE_CLEANUP_WARN_MINUTES (default 5) later queues
//   the console's existing "wipe corpses" action. It never runs during a
//   restart countdown, and the clock starts again with each game start.
//
// AI that follows the player count (AI_SCALING_ENABLED=1)
//   The AI density in Game.ini (set by staff or by the weekly season) stays the
//   full amount. While the server is busy the live density is lowered to a
//   share of it: AI_SCALING_TIERS, default "0:1,20:0.8,40:0.6,70:0.4", read as
//   "from 20 players, 80%". Only the running game is changed, never Game.ini,
//   so a restart always returns to the full amount. The player count has to
//   stay in a new tier for AI_SCALING_HOLD_MINUTES (default 5) first.
//   Needs a VPS agent that reports liveAiDensity (v0.9.5).
//
// Restart while empty (EMPTY_RESTART_ENABLED=1)
//   The game crashes when it reaches 65,536 replicated objects, and every such
//   crash so far came with nobody online. After EMPTY_RESTART_MINUTES (default
//   30) empty, on a game that has run EMPTY_RESTART_MIN_HOURS (default 4), this
//   queues the console's existing "Restart now (server empty)" action. The VPS
//   checks again that nobody is online and saves before it stops the game.
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS server_care_state (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
`);

const DEFAULT_TIERS = Object.freeze([[0, 1], [20, 0.8], [40, 0.6], [70, 0.4]]);

function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }

// "0:1,20:0.8" -> [[0,1],[20,0.8]]. Anything malformed falls back to the default.
function parseTiers(text) {
  if (!text) return DEFAULT_TIERS;
  const tiers = String(text).split(",").map((part) => part.split(":").map((v) => (v.trim() === "" ? NaN : Number(v))));
  const ok = tiers[0]?.[0] === 0 && tiers.every((t, i) => t.length === 2 && Number.isInteger(t[0]) && t[0] <= 1000
    && t[1] >= 0 && t[1] <= 1 && (i === 0 || t[0] > tiers[i - 1][0]));
  return ok ? tiers : DEFAULT_TIERS;
}

function config(env = process.env) {
  return {
    corpses: env.CORPSE_CLEANUP_ENABLED === "1",
    corpseHours: num(env.CORPSE_CLEANUP_HOURS, 4, 1, 24),
    corpseWarnMinutes: num(env.CORPSE_CLEANUP_WARN_MINUTES, 5, 1, 30),
    ai: env.AI_SCALING_ENABLED === "1",
    tiers: parseTiers(env.AI_SCALING_TIERS),
    aiHoldMinutes: num(env.AI_SCALING_HOLD_MINUTES, 5, 1, 60),
    emptyRestart: env.EMPTY_RESTART_ENABLED === "1",
    emptyMinutes: num(env.EMPTY_RESTART_MINUTES, 30, 10, 240),
    emptyMinHours: num(env.EMPTY_RESTART_MIN_HOURS, 4, 1, 12),
  };
}

function load(key) {
  const row = db.prepare("SELECT value_json FROM server_care_state WHERE key=?").get(key);
  return row ? JSON.parse(row.value_json) : null;
}
function save(key, value) {
  db.prepare("INSERT INTO server_care_state (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json")
    .run(key, JSON.stringify(value));
}

// The running game, or null when it is down, restarting or can't be seen.
function runningGame(health) {
  const snap = health?.snapshot;
  if (!health?.connected || snap?.server?.processCount !== 1) return null;
  if (snap.tasks?.scheduled_restart === "Running") return null;
  const startedAt = Date.parse(snap.server.startedAt || "");
  return Number.isFinite(startedAt) ? { snap, startedAt } : null;
}

function corpseStep({ health, now, cfg, queue }) {
  const game = runningGame(health);
  if (!game) return null;
  const saved = load("corpses");
  // A new game start (a few seconds of clock noise aside) has no old bodies.
  const same = saved && Math.abs(saved.startedAt - game.startedAt) < 60_000;
  const state = same ? saved : { startedAt: game.startedAt, lastAt: game.startedAt, warnedAt: null };
  if (!same) save("corpses", state);
  if (state.warnedAt == null) {
    if (now - state.lastAt < cfg.corpseHours * 3600_000) return null;
    // Throws when the message can't be queued, so bodies are never cleared unannounced.
    queue({ action: "announce", system: true, params: { message: `Old bodies will be cleared in ${cfg.corpseWarnMinutes} minutes. Finish your meal.` } });
    save("corpses", { ...state, warnedAt: now });
    return "warned";
  }
  if (now - state.warnedAt < cfg.corpseWarnMinutes * 60_000) return null;
  // A failed queue (busy or offline agent) throws and is tried again next time.
  queue({ action: "wipe_corpses", params: {}, system: true });
  save("corpses", { ...state, lastAt: now, warnedAt: null });
  return "wiped";
}

function shareFor(players, tiers) {
  let share = tiers[0][1];
  for (const [from, value] of tiers) if (players >= from) share = value;
  return share;
}

function aiStep({ health, status, now, cfg, queue }) {
  const game = runningGame(health);
  const base = game?.snap.settings?.aiDensity;
  if (!game || game.snap.liveAiDensity !== true || !Number.isFinite(base) || base < 0 || base > 2) return null;
  if (!status?.online || !Number.isInteger(status.playerCount)) return null;
  const share = shareFor(status.playerCount, cfg.tiers);
  const saved = load("ai");
  // After a restart, or when staff or a season change Game.ini, the game is at the full amount.
  const fresh = !saved || saved.base !== base || Math.abs(saved.startedAt - game.startedAt) >= 60_000;
  const state = fresh ? { startedAt: game.startedAt, base, share: 1, wanted: null, since: null } : saved;
  if (share === state.share) {
    if (fresh || state.wanted !== null) save("ai", { ...state, wanted: null, since: null });
    return null;
  }
  if (state.wanted !== share) { save("ai", { ...state, wanted: share, since: now }); return null; }
  if (now - state.since < cfg.aiHoldMinutes * 60_000) return null;
  const value = Math.round(base * share * 10) / 10;
  queue({ action: "set_ai_density", params: { value, liveOnly: true }, system: true });
  save("ai", { ...state, share, wanted: null, since: null });
  return value;
}

function emptyStep({ health, status, now, cfg, queue }) {
  const game = runningGame(health);
  const saved = load("empty");
  // Any player, or a count that can't be trusted, starts the wait again.
  if (!game || !status?.online || status.playerCount !== 0) { if (saved) save("empty", null); return null; }
  if (!saved || Math.abs(saved.startedAt - game.startedAt) >= 60_000) {
    save("empty", { startedAt: game.startedAt, since: now });
    return null;
  }
  if (now - saved.since < cfg.emptyMinutes * 60_000 || now - game.startedAt < cfg.emptyMinHours * 3600_000) return null;
  // If the restart is refused or cancelled on the VPS, wait the full time before trying again.
  save("empty", { ...saved, since: now });
  queue({ action: "restart_now", params: {}, system: true });
  return "restarted";
}

function tick({ health, status, now = Date.now(), env = process.env, queue } = {}) {
  const cfg = config(env);
  const out = { corpses: null, ai: null, empty: null };
  if (cfg.corpses) {
    try { out.corpses = corpseStep({ health, now, cfg, queue }); }
    catch (error) { console.warn("[server-care] corpses:", error.message); }
  }
  if (cfg.ai) {
    try { out.ai = aiStep({ health, status, now, cfg, queue }); }
    catch (error) { console.warn("[server-care] ai:", error.message); }
  }
  if (cfg.emptyRestart) {
    try { out.empty = emptyStep({ health, status, now, cfg, queue }); }
    catch (error) { console.warn("[server-care] empty restart:", error.message); }
  }
  return out;
}

function start({ getHealth, getStatus, queue, intervalMs = 60_000, env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.corpses && !cfg.ai && !cfg.emptyRestart) return null;
  const timer = setInterval(() => tick({ health: getHealth(), status: getStatus(), env, queue }), intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, parseTiers, shareFor, tick, start };

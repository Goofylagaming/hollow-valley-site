"use strict";

// Arena Nights (roadmap #46). ARENA_NIGHTS_ENABLED=1.
//
// A weekly fight night at the arena spot staff saved in game. Staff set the
// day, Brisbane start time, length and prizes in the console. Players sign up
// on /world. At the start, every signed-up player who is online with a live
// dinosaur is moved to the arena (spread around the saved spot by the game
// mod) and the server is told the fight is on.
//
// Scoring comes from the #39 damage log: damage dealt to other signed-up
// players inside the arena circle. The top scorer wins ARENA prize coins;
// every signed-up player who spent at least 5 minutes in the arena gets the
// participation coins. Paid once each (reward key arena:<night>:<steam>).
// Needs DAMAGE_LOG_ENABLED=1 for scores.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS arena_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    weekday INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    prize INTEGER NOT NULL,
    participation INTEGER NOT NULL,
    radius_m INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO arena_settings (id, weekday, start_time, minutes, prize, participation, radius_m) VALUES (1, 6, '20:00', 30, 5000, 250, 150);
  CREATE TABLE IF NOT EXISTS arena_nights (
    id TEXT PRIMARY KEY,
    starts_at_ms INTEGER NOT NULL UNIQUE,
    ends_at_ms INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('scheduled','running','finished','cancelled')),
    reminded INTEGER NOT NULL DEFAULT 0,
    note TEXT
  );
  CREATE TABLE IF NOT EXISTS arena_signups (
    night_id TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    name TEXT,
    signed_at_ms INTEGER NOT NULL,
    dealt REAL NOT NULL DEFAULT 0,
    taken REAL NOT NULL DEFAULT 0,
    present_ms INTEGER NOT NULL DEFAULT 0,
    moved INTEGER NOT NULL DEFAULT 0,
    reward INTEGER NOT NULL DEFAULT 0,
    reward_status TEXT,
    PRIMARY KEY (night_id, steam_id)
  );
`);

const name = "arenaNights";
const BRISBANE_OFFSET_MS = 10 * 3600_000; // Brisbane has no daylight saving.
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function enabled(env = process.env) { return env.ARENA_NIGHTS_ENABLED === "1"; }
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function settings() { return db.prepare("SELECT * FROM arena_settings WHERE id=1").get(); }

function saveSettings(input) {
  const weekday = Number(input.weekday);
  const time = String(input.startTime || "");
  const minutes = Number(input.minutes);
  const prize = Number(input.prize);
  const participation = Number(input.participation);
  const radius = Number(input.radiusM);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) reject("Choose a day.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) reject("Start time is HH:MM (24 hour, Brisbane).");
  if (!Number.isInteger(minutes) || minutes < 10 || minutes > 180) reject("Length is 10 to 180 minutes.");
  if (!Number.isInteger(prize) || prize < 0 || prize > 100000) reject("Winner prize is 0 to 100,000 coins.");
  if (!Number.isInteger(participation) || participation < 0 || participation > 10000) reject("Participation coins are 0 to 10,000.");
  if (!Number.isInteger(radius) || radius < 30 || radius > 1000) reject("Arena radius is 30 to 1,000 m.");
  db.prepare("UPDATE arena_settings SET weekday=?, start_time=?, minutes=?, prize=?, participation=?, radius_m=? WHERE id=1").run(weekday, time, minutes, prize, participation, radius);
  // Re-plan the next night with the new schedule if nobody has signed up yet.
  const next = db.prepare("SELECT * FROM arena_nights WHERE status='scheduled' ORDER BY starts_at_ms LIMIT 1").get();
  if (next && !db.prepare("SELECT 1 FROM arena_signups WHERE night_id=?").get(next.id)) db.prepare("DELETE FROM arena_nights WHERE id=?").run(next.id);
  return settings();
}

// The next start time (UTC ms) for the weekly slot, at or after `now`.
function nextStart(now, s = settings()) {
  const [h, m] = s.start_time.split(":").map(Number);
  const local = new Date(now + BRISBANE_OFFSET_MS);
  for (let d = 0; d <= 7; d++) {
    const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + d, h, m));
    if (day.getUTCDay() !== s.weekday) continue;
    const startUtc = day.getTime() - BRISBANE_OFFSET_MS;
    if (startUtc > now) return startUtc;
  }
  return null;
}

function ensureNext(now) {
  const s = settings();
  const open = db.prepare("SELECT * FROM arena_nights WHERE status IN ('scheduled','running') ORDER BY starts_at_ms LIMIT 1").get();
  if (open) return open;
  const start = nextStart(now, s);
  db.prepare("INSERT OR IGNORE INTO arena_nights (id, starts_at_ms, ends_at_ms, status) VALUES (?,?,?,'scheduled')").run(randomUUID(), start, start + s.minutes * 60_000);
  return db.prepare("SELECT * FROM arena_nights WHERE starts_at_ms=?").get(start);
}

function publicNight(n, steamId = null) {
  if (!n) return null;
  const signups = db.prepare("SELECT * FROM arena_signups WHERE night_id=? ORDER BY dealt DESC, present_ms DESC").all(n.id);
  return {
    id: n.id, status: n.status, startsAt: new Date(n.starts_at_ms).toISOString(), endsAt: new Date(n.ends_at_ms).toISOString(), note: n.note,
    signedUp: signups.length, imIn: Boolean(steamId && signups.some((x) => x.steam_id === steamId)),
    board: n.status === "scheduled" ? signups.map((x) => ({ name: x.name }))
      : signups.map((x) => ({ name: x.name, damage: Math.round(x.dealt), minutes: Math.floor(x.present_ms / 60_000), reward: x.reward || 0 })),
  };
}

function state(steamId = null, { env = process.env, now = Date.now() } = {}) {
  const s = settings();
  const on = enabled(env);
  const world = require("./worldWatch");
  const next = on ? ensureNext(now) : null;
  const last = db.prepare("SELECT * FROM arena_nights WHERE status='finished' ORDER BY starts_at_ms DESC LIMIT 1").get();
  return {
    enabled: on,
    schedule: { day: DAYS[s.weekday], weekday: s.weekday, startTime: s.start_time, minutes: s.minutes, prize: s.prize, participation: s.participation, radiusM: s.radius_m },
    arena: world.listPoints("arena")[0] || null,
    next: publicNight(next, steamId), last: publicNight(last, steamId),
  };
}

function signUp(user, { env = process.env, now = Date.now(), leave = false } = {}) {
  if (!enabled(env)) reject("Arena Nights are switched off.", 404);
  const steamId = String(user?.steam_id || "");
  if (!/^\d{17}$/.test(steamId)) reject("Link your Steam account first.", 403);
  const n = ensureNext(now);
  if (n.status !== "scheduled") reject("Sign-ups for this night are closed.", 409);
  if (leave) db.prepare("DELETE FROM arena_signups WHERE night_id=? AND steam_id=?").run(n.id, steamId);
  else db.prepare("INSERT OR IGNORE INTO arena_signups (night_id, steam_id, name, signed_at_ms) VALUES (?,?,?,?)").run(n.id, steamId, String(user.username || "Player").slice(0, 40), now);
  return state(steamId, { env, now });
}

function cancelNext(note) {
  const n = db.prepare("SELECT * FROM arena_nights WHERE status IN ('scheduled','running') ORDER BY starts_at_ms LIMIT 1").get();
  if (!n) reject("No arena night is planned.", 404);
  db.prepare("UPDATE arena_nights SET status='cancelled', note=? WHERE id=?").run(String(note || "Cancelled by staff").slice(0, 200), n.id);
}

async function payout(n, credit) {
  const rows = db.prepare("SELECT * FROM arena_signups WHERE night_id=? AND reward>0 AND (reward_status IS NULL OR reward_status='failed')").all(n.id);
  for (const r of rows) {
    if (typeof credit !== "function") break;
    try {
      await credit({ steamId: r.steam_id, amount: r.reward, rewardKey: `arena:${n.id}:${r.steam_id}` });
      db.prepare("UPDATE arena_signups SET reward_status='paid' WHERE night_id=? AND steam_id=?").run(n.id, r.steam_id);
    } catch (error) {
      db.prepare("UPDATE arena_signups SET reward_status='failed' WHERE night_id=? AND steam_id=?").run(n.id, r.steam_id);
      console.warn("[arena] payout:", error.message);
    }
  }
}

async function observe(ctx) {
  if (!enabled(ctx.env)) return null;
  const s = settings();
  const world = require("./worldWatch");
  const n = ensureNext(ctx.now);
  const arena = db.prepare("SELECT * FROM world_points WHERE kind='arena' AND active=1 LIMIT 1").get();
  if (n.status === "scheduled") {
    if (!n.reminded && ctx.now >= n.starts_at_ms - 10 * 60_000) {
      ctx.actions?.announce("Arena Night starts in 10 minutes! Signed-up players will be moved to the arena. Sign up at hollowvalleyisle.com/world");
      db.prepare("UPDATE arena_nights SET reminded=1 WHERE id=?").run(n.id);
    }
    if (ctx.now < n.starts_at_ms) return { status: "scheduled" };
    if (!arena) {
      db.prepare("UPDATE arena_nights SET status='cancelled', note='No arena spot saved' WHERE id=?").run(n.id);
      return { status: "cancelled" };
    }
    db.prepare("UPDATE arena_nights SET status='running' WHERE id=?").run(n.id);
    for (const su of db.prepare("SELECT * FROM arena_signups WHERE night_id=?").all(n.id)) {
      const c = ctx.chars.find((x) => x.steamId === su.steam_id && x.species);
      if (!c) continue;
      ctx.actions?.teleport(c.steamId, arena, "arena");
      db.prepare("UPDATE arena_signups SET moved=1 WHERE night_id=? AND steam_id=?").run(n.id, su.steam_id);
    }
    ctx.actions?.announce(`Arena Night has started! ${s.minutes} minutes. Most damage dealt wins ${s.prize} Valley Coin.`);
    return { status: "running", started: true };
  }
  // Running: score this tick, then finish at the end time.
  const signed = new Map(db.prepare("SELECT steam_id FROM arena_signups WHERE night_id=?").all(n.id).map((r) => [r.steam_id, true]));
  const inArena = (c) => arena && c?.loc && Math.hypot(c.loc.x - arena.x, c.loc.y - arena.y) / 100 <= s.radius_m;
  const dt = ctx.prev ? Math.min(30_000, ctx.now - ctx.prev.at) : 0;
  for (const c of ctx.chars) {
    if (signed.has(c.steamId) && inArena(c) && dt > 0) db.prepare("UPDATE arena_signups SET present_ms=present_ms+? WHERE night_id=? AND steam_id=?").run(dt, n.id, c.steamId);
  }
  for (const hit of ctx.hits || []) {
    if (!signed.has(hit.victim.steamId) || !hit.attacker || !signed.has(hit.attacker.steamId) || !inArena(hit.victim)) continue;
    db.prepare("UPDATE arena_signups SET taken=taken+? WHERE night_id=? AND steam_id=?").run(hit.lost, n.id, hit.victim.steamId);
    db.prepare("UPDATE arena_signups SET dealt=dealt+? WHERE night_id=? AND steam_id=?").run(hit.lost, n.id, hit.attacker.steamId);
  }
  if (ctx.now < n.ends_at_ms) return { status: "running" };
  db.prepare("UPDATE arena_signups SET reward=? WHERE night_id=? AND present_ms>=?").run(s.participation, n.id, 5 * 60_000);
  const winner = db.prepare("SELECT * FROM arena_signups WHERE night_id=? AND dealt>0 ORDER BY dealt DESC, present_ms DESC LIMIT 1").get(n.id);
  if (winner) db.prepare("UPDATE arena_signups SET reward=reward+? WHERE night_id=? AND steam_id=?").run(s.prize, n.id, winner.steam_id);
  db.prepare("UPDATE arena_nights SET status='finished' WHERE id=?").run(n.id);
  ctx.actions?.announce(winner ? `Arena Night is over! ${winner.name} wins ${s.prize} Valley Coin. Results on hollowvalleyisle.com/world` : "Arena Night is over. No winner this time.");
  await payout(n, ctx.actions?.credit);
  return { status: "finished", winner: winner?.steam_id || null };
}

// Retry payouts that failed (called by the console or the next tick).
async function retryPayouts(credit) {
  for (const n of db.prepare("SELECT * FROM arena_nights WHERE status='finished' ORDER BY starts_at_ms DESC LIMIT 5").all()) await payout(n, credit);
}

module.exports = { name, enabled, settings, saveSettings, nextStart, state, signUp, cancelNext, observe, retryPayouts, DAYS };

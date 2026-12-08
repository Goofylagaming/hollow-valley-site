"use strict";

// AFK and cheat checks (roadmap #38), run by worldWatch every tick.
//
// AFK (AFK_CHECKS_ENABLED=1):
//  - Sitting at the spawn screen: a player who is connected but has had no
//    dinosaur for AFK_SPAWN_MINUTES (default 15) is kicked so the slot frees up.
//  - Idle dinosaur: one that hasn't moved more than about 2 m for
//    AFK_IDLE_MINUTES (default 45) gets a private warning 5 minutes before,
//    then is kicked.
//  Both only while at least AFK_MIN_PLAYERS (default 1) are online. Console
//  staff are never kicked. A kick only disconnects: the dinosaur is kept.
//
// Cheat flags (CHEAT_FLAGS_ENABLED=1): never acts on its own, only records a
// flag for staff to review in the console:
//  - speed: moved faster than CHEAT_SPEED_MPS (default 40 m/s) between two
//    samples a few seconds apart;
//  - teleport: jumped more than CHEAT_TELEPORT_M (default 1500 m) in one
//    sample, when the website didn't move them (spawn choice, arena, group
//    teleport) and it wasn't a new dinosaur.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS afk_state (
    steam_id TEXT PRIMARY KEY,
    since_ms INTEGER NOT NULL,
    kind TEXT NOT NULL,
    anchor_x REAL, anchor_y REAL,
    warned INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS cheat_flags (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    name TEXT,
    species TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('speed','teleport')),
    detail TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    reviewed_at_ms INTEGER,
    review_note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cheat_flags_time ON cheat_flags (at_ms DESC);
  CREATE TABLE IF NOT EXISTS afk_kicks (
    steam_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    at_ms INTEGER NOT NULL
  );
`);

const name = "afkCheats";
const IDLE_RADIUS = 200; // game units (2 m)

function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    afk: env.AFK_CHECKS_ENABLED === "1",
    cheats: env.CHEAT_FLAGS_ENABLED === "1",
    spawnMinutes: num(env.AFK_SPAWN_MINUTES, 15, 3, 240),
    idleMinutes: num(env.AFK_IDLE_MINUTES, 45, 10, 480),
    minPlayers: num(env.AFK_MIN_PLAYERS, 1, 1, 500),
    speedMps: num(env.CHEAT_SPEED_MPS, 40, 10, 500),
    teleportM: num(env.CHEAT_TELEPORT_M, 1500, 200, 20000),
  };
}

function isStaff(steamId) {
  try {
    if (String(process.env.OWNER_STEAM_ID || "") === steamId) return true;
    return Boolean(db.prepare("SELECT 1 FROM console_staff WHERE steam_id=?").get(steamId));
  } catch { return false; }
}

function flag(c, kind, detail, now) {
  // One flag per player and kind per 10 minutes is plenty for a review queue.
  const recent = db.prepare("SELECT 1 FROM cheat_flags WHERE steam_id=? AND kind=? AND at_ms>=?").get(c.steamId, kind, now - 10 * 60_000);
  if (recent) return null;
  const id = randomUUID();
  db.prepare("INSERT INTO cheat_flags (id, steam_id, name, species, kind, detail, at_ms) VALUES (?,?,?,?,?,?,?)")
    .run(id, c.steamId, c.name, c.species, kind, detail.slice(0, 200), now);
  return id;
}

function observeCheats(ctx, cfg, world) {
  const flagged = [];
  if (!ctx.prev) return flagged;
  const dt = (ctx.now - ctx.prev.at) / 1000;
  if (dt < 2 || dt > 30) return flagged;
  for (const c of ctx.chars) {
    const before = ctx.prev.byId.get(c.steamId);
    if (!before?.loc || !c.loc || c.newLife || before.life?.id !== c.life?.id) continue;
    if (world.teleportedRecently(c.steamId, ctx.now)) continue;
    const metres = world.distance(before, c) / 100;
    if (metres >= cfg.teleportM) {
      if (flag(c, "teleport", `Moved ${Math.round(metres)} m in ${Math.round(dt)} s (${before.region || "?"} to ${c.region || "?"}).`, ctx.now)) flagged.push({ steamId: c.steamId, kind: "teleport" });
    } else if (metres / dt >= cfg.speedMps) {
      if (flag(c, "speed", `${Math.round(metres / dt)} m/s over ${Math.round(dt)} s near ${c.region || "?"}.`, ctx.now)) flagged.push({ steamId: c.steamId, kind: "speed" });
    }
  }
  return flagged;
}

function observeAfk(ctx, cfg) {
  const kicked = [];
  if (ctx.playerCount < cfg.minPlayers) { db.prepare("DELETE FROM afk_state").run(); return kicked; }
  const withDino = new Map(ctx.chars.filter((c) => c.species).map((c) => [c.steamId, c]));
  const online = new Set([...ctx.players, ...withDino.keys()]);
  db.prepare(`DELETE FROM afk_state WHERE steam_id NOT IN (${[...online].map(() => "?").join(",") || "''"})`).run(...online);
  for (const steamId of online) {
    if (isStaff(steamId)) continue;
    const c = withDino.get(steamId);
    const kind = c ? "idle" : "spawn";
    const row = db.prepare("SELECT * FROM afk_state WHERE steam_id=?").get(steamId);
    const moved = c && row && row.kind === "idle" && c.loc && Math.hypot(c.loc.x - row.anchor_x, c.loc.y - row.anchor_y) > IDLE_RADIUS;
    if (!row || row.kind !== kind || moved) {
      db.prepare("INSERT INTO afk_state (steam_id, since_ms, kind, anchor_x, anchor_y, warned) VALUES (?,?,?,?,?,0) ON CONFLICT(steam_id) DO UPDATE SET since_ms=excluded.since_ms, kind=excluded.kind, anchor_x=excluded.anchor_x, anchor_y=excluded.anchor_y, warned=0")
        .run(steamId, ctx.now, kind, c?.loc?.x ?? null, c?.loc?.y ?? null);
      continue;
    }
    if (kind === "idle" && row.anchor_x === null && c?.loc) {
      db.prepare("UPDATE afk_state SET anchor_x=?, anchor_y=? WHERE steam_id=?").run(c.loc.x, c.loc.y, steamId);
      continue;
    }
    const limitMs = (kind === "spawn" ? cfg.spawnMinutes : cfg.idleMinutes) * 60_000;
    const idleMs = ctx.now - row.since_ms;
    if (kind === "idle" && !row.warned && idleMs >= limitMs - 5 * 60_000) {
      ctx.actions?.message(steamId, "You look AFK. Move your dinosaur in the next 5 minutes or you'll be disconnected to free a slot. Your dinosaur is kept.");
      db.prepare("UPDATE afk_state SET warned=1 WHERE steam_id=?").run(steamId);
    }
    if (idleMs >= limitMs) {
      ctx.actions?.kick(steamId, kind === "spawn" ? "AFK at the spawn screen" : "AFK - your dinosaur is kept");
      db.prepare("DELETE FROM afk_state WHERE steam_id=?").run(steamId);
      db.prepare("INSERT INTO afk_kicks (steam_id, kind, at_ms) VALUES (?,?,?)").run(steamId, kind, ctx.now);
      kicked.push({ steamId, kind });
    }
  }
  return kicked;
}

function observe(ctx) {
  const cfg = config(ctx.env);
  const world = require("./worldWatch");
  return {
    kicked: cfg.afk ? observeAfk(ctx, cfg) : [],
    flagged: cfg.cheats ? observeCheats(ctx, cfg, world) : [],
  };
}

function listFlags({ status = "open", limit = 100 } = {}) {
  const where = status === "open" ? "WHERE reviewed_at_ms IS NULL" : status === "reviewed" ? "WHERE reviewed_at_ms IS NOT NULL" : "";
  return db.prepare(`SELECT * FROM cheat_flags ${where} ORDER BY at_ms DESC LIMIT ?`).all(Math.min(500, limit)).map((r) => ({
    id: r.id, steamId: r.steam_id, name: r.name, species: r.species, kind: r.kind, detail: r.detail,
    at: new Date(r.at_ms).toISOString(), reviewedBy: r.reviewed_by, reviewNote: r.review_note,
    reviewedAt: r.reviewed_at_ms ? new Date(r.reviewed_at_ms).toISOString() : null,
  }));
}
function reviewFlag(id, by, note = "") {
  const r = db.prepare("UPDATE cheat_flags SET reviewed_by=?, reviewed_at_ms=?, review_note=? WHERE id=? AND reviewed_at_ms IS NULL")
    .run(String(by), Date.now(), String(note || "").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 300), String(id));
  if (!r.changes) throw Object.assign(new Error("That flag is already reviewed or doesn't exist."), { status: 404 });
}
function recentKicks(limit = 50) {
  return db.prepare("SELECT * FROM afk_kicks ORDER BY at_ms DESC LIMIT ?").all(limit)
    .map((r) => ({ steamId: r.steam_id, kind: r.kind, at: new Date(r.at_ms).toISOString() }));
}

module.exports = { name, config, observe, listFlags, reviewFlag, recentKicks };

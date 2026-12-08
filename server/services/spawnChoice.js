"use strict";

// Choose your spawn (roadmap #35). SPAWN_CHOICE_ENABLED=1.
//
// Staff save spawn regions by standing on each spot in game (console: World
// rules). A player picks one on /world. The next time they start a new
// dinosaur (a new species, or growth back near zero), it is moved to their
// chosen spot once, within SPAWN_CHOICE_WINDOW_MINUTES (default 5) of
// spawning and only while it is still a hatchling or juvenile (growth at most
// 0.25). SPAWN_CHOICE_COOLDOWN_MINUTES (default 30) between moves stops
// "die and respawn" being used as free fast travel.
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS spawn_choices (
    steam_id TEXT PRIMARY KEY,
    point_id TEXT,
    updated_at_ms INTEGER NOT NULL,
    last_moved_ms INTEGER,
    last_life_id TEXT
  );
`);

const name = "spawnChoice";
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.SPAWN_CHOICE_ENABLED === "1",
    windowMinutes: num(env.SPAWN_CHOICE_WINDOW_MINUTES, 5, 1, 30),
    cooldownMinutes: num(env.SPAWN_CHOICE_COOLDOWN_MINUTES, 30, 0, 1440),
    maxGrowth: 0.25,
  };
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

function state(steamId, { env = process.env } = {}) {
  const world = require("./worldWatch");
  const cfg = config(env);
  const row = steamId ? db.prepare("SELECT * FROM spawn_choices WHERE steam_id=?").get(String(steamId)) : null;
  const point = row?.point_id ? world.getPoint(row.point_id) : null;
  return {
    enabled: cfg.enabled, windowMinutes: cfg.windowMinutes, cooldownMinutes: cfg.cooldownMinutes,
    points: world.listPoints("spawn"),
    choice: point ? world.publicPoint(point) : null,
    nextMoveAt: row?.last_moved_ms && cfg.cooldownMinutes ? new Date(row.last_moved_ms + cfg.cooldownMinutes * 60_000).toISOString() : null,
  };
}

function choose(steamId, pointId, { env = process.env } = {}) {
  if (!config(env).enabled) reject("Spawn choice is switched off.", 404);
  if (!/^\d{17}$/.test(String(steamId || ""))) reject("Link your Steam account first.", 403);
  const world = require("./worldWatch");
  let id = null;
  if (pointId) {
    const p = world.getPoint(pointId);
    if (!p || p.kind !== "spawn") reject("Choose one of the listed spawn regions.");
    id = p.id;
  }
  db.prepare("INSERT INTO spawn_choices (steam_id, point_id, updated_at_ms) VALUES (?,?,?) ON CONFLICT(steam_id) DO UPDATE SET point_id=excluded.point_id, updated_at_ms=excluded.updated_at_ms")
    .run(String(steamId), id, Date.now());
  return state(steamId, { env });
}

function observe(ctx) {
  const cfg = config(ctx.env);
  if (!cfg.enabled) return [];
  const world = require("./worldWatch");
  const moved = [];
  for (const c of ctx.chars) {
    if (!c.life || c.life.known_start !== 1) continue;
    if (ctx.now - c.life.started_at_ms > cfg.windowMinutes * 60_000) continue;
    if (c.growth !== null && c.growth > cfg.maxGrowth) continue;
    const row = db.prepare("SELECT * FROM spawn_choices WHERE steam_id=?").get(c.steamId);
    if (!row?.point_id || row.last_life_id === c.life.id) continue;
    if (row.last_moved_ms && ctx.now - row.last_moved_ms < cfg.cooldownMinutes * 60_000) continue;
    const point = world.getPoint(row.point_id);
    if (!point) continue;
    // Claim this life first so a slow queue can't move the same dinosaur twice.
    db.prepare("UPDATE spawn_choices SET last_life_id=?, last_moved_ms=? WHERE steam_id=?").run(c.life.id, ctx.now, c.steamId);
    ctx.actions?.teleport(c.steamId, point, "spawn");
    ctx.actions?.message(c.steamId, `Moving your new ${c.species || "dinosaur"} to ${point.name}, your chosen spawn.`);
    moved.push({ steamId: c.steamId, point: point.name });
  }
  return moved;
}

module.exports = { name, config, state, choose, observe };

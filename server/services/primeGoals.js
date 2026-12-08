"use strict";

// Prime goals (roadmap #45). PRIME_GOALS_ENABLED=1.
//
// Each dinosaur life has three survival goals, all measured from the live
// samples the website already receives:
//  - online time on this one dinosaur: PRIME_GOAL_HOURS (default 6);
//  - fully grown: growth at PRIME_GOAL_GROWTH (default 0.99) or more;
//  - explored: seen in PRIME_GOAL_REGIONS (default 4) different map regions.
// When all three are met, the website asks the game to mark that dinosaur
// Prime (the DinoStorage mod's existing "prime" command, sent by the VPS
// agent) once, and tells the player. A dinosaur that is already Prime, or a
// life whose start the website didn't see (it was already grown when first
// seen after a restart), still shows progress but online time only counts
// from when the website first saw it.
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS prime_goal_grants (
    life_id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    species TEXT,
    granted_at_ms INTEGER NOT NULL
  );
`);

const name = "primeGoals";
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.PRIME_GOALS_ENABLED === "1",
    hours: num(env.PRIME_GOAL_HOURS, 6, 0.5, 200),
    growth: num(env.PRIME_GOAL_GROWTH, 0.99, 0.5, 1),
    regions: Math.round(num(env.PRIME_GOAL_REGIONS, 4, 1, 26)),
  };
}

function progress(life, cfg, { isPrime = false } = {}) {
  if (!life) return null;
  const regions = JSON.parse(life.regions_json || "[]");
  const goals = [
    { id: "time", label: `Survive ${cfg.hours} hours online on this dinosaur`, current: Math.round((life.online_ms / 3600_000) * 10) / 10, target: cfg.hours },
    { id: "growth", label: "Grow to adult", current: Math.round((life.last_growth || 0) * 100), target: Math.round(cfg.growth * 100) },
    { id: "regions", label: `Visit ${cfg.regions} different regions`, current: regions.length, target: cfg.regions },
  ].map((g) => ({ ...g, done: g.current >= g.target }));
  const granted = db.prepare("SELECT granted_at_ms FROM prime_goal_grants WHERE life_id=?").get(life.id);
  return {
    lifeId: life.id, species: life.species, goals, allDone: goals.every((g) => g.done), alreadyPrime: isPrime,
    grantedAt: granted ? new Date(granted.granted_at_ms).toISOString() : null, regions,
  };
}

function state(steamId, { env = process.env, isPrime = false } = {}) {
  const cfg = config(env);
  const world = require("./worldWatch");
  const life = steamId ? world.openLife(String(steamId)) : null;
  return { enabled: cfg.enabled, config: cfg, current: progress(life, cfg, { isPrime }) };
}

function observe(ctx) {
  const cfg = config(ctx.env);
  if (!cfg.enabled) return [];
  const granted = [];
  for (const c of ctx.chars) {
    if (!c.life || c.isPrime) continue;
    const p = progress(c.life, cfg);
    if (!p.allDone || p.grantedAt) continue;
    db.prepare("INSERT OR IGNORE INTO prime_goal_grants (life_id, steam_id, species, granted_at_ms) VALUES (?,?,?,?)").run(c.life.id, c.steamId, c.species, ctx.now);
    ctx.actions?.grantPrime(c.steamId);
    ctx.actions?.message(c.steamId, `Your ${c.species || "dinosaur"} met every Prime goal and is now Prime. Well survived!`);
    granted.push(c.steamId);
  }
  return granted;
}

module.exports = { name, config, state, progress, observe };

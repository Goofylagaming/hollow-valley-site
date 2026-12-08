"use strict";

// Damage log (roadmap #39), run by worldWatch every tick. DAMAGE_LOG_ENABLED=1.
//
// The Isle doesn't write individual hits to its logs, so this log is built
// from the health reading in each live sample (every few seconds): when a
// dinosaur loses at least DAMAGE_LOG_MIN_PERCENT (default 3) of its health
// between two samples, the drop is recorded with every other player's
// dinosaur within DAMAGE_LOG_RADIUS_M (default 40 m), nearest first. The
// nearest one is shown as the likely attacker. Falls, starvation and AI bites
// also lower health, so an entry with nobody nearby is labelled as such.
//
// Kept DAMAGE_LOG_DAYS (default 14) days. Staff read it in the console, and
// Player Reports and Death Recaps link to the window around a report or death.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS damage_log (
    id TEXT PRIMARY KEY,
    at_ms INTEGER NOT NULL,
    victim_steam_id TEXT NOT NULL,
    victim_name TEXT,
    victim_species TEXT,
    health_before REAL NOT NULL,
    health_after REAL NOT NULL,
    region TEXT,
    attacker_steam_id TEXT,
    attacker_name TEXT,
    attacker_species TEXT,
    attacker_distance_m REAL,
    nearby_json TEXT NOT NULL DEFAULT '[]',
    zone TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_damage_log_victim ON damage_log (victim_steam_id, at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_damage_log_attacker ON damage_log (attacker_steam_id, at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_damage_log_time ON damage_log (at_ms DESC);
`);

const name = "damageLog";
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.DAMAGE_LOG_ENABLED === "1",
    minPercent: num(env.DAMAGE_LOG_MIN_PERCENT, 3, 0.5, 50),
    radiusM: num(env.DAMAGE_LOG_RADIUS_M, 40, 5, 200),
    days: num(env.DAMAGE_LOG_DAYS, 14, 1, 90),
  };
}

let lastPrune = 0;
function observe(ctx) {
  const cfg = config(ctx.env);
  ctx.hits = [];
  if (!cfg.enabled || !ctx.prev) return [];
  const dt = ctx.now - ctx.prev.at;
  if (dt <= 0 || dt > 30_000) return [];
  const world = require("./worldWatch");
  const zones = require("./zones");
  for (const c of ctx.chars) {
    const before = ctx.prev.byId.get(c.steamId);
    if (!before || c.newLife || before.life?.id !== c.life?.id) continue;
    if (!(before.health > 0) || c.health === null || c.health >= before.health) continue;
    const lost = before.health - c.health;
    if ((lost / before.health) * 100 < cfg.minPercent) continue;
    const nearby = ctx.chars
      .filter((o) => o.steamId !== c.steamId && o.loc && c.loc)
      .map((o) => ({ steamId: o.steamId, name: o.name, species: o.species, m: Math.round(world.distance(o, c) / 100) }))
      .filter((o) => o.m <= cfg.radiusM)
      .sort((a, b) => a.m - b.m)
      .slice(0, 4);
    const attacker = nearby[0] || null;
    const zone = c.loc ? zones.zoneAt(c)?.name || null : null;
    const id = randomUUID();
    db.prepare(`INSERT INTO damage_log (id, at_ms, victim_steam_id, victim_name, victim_species, health_before, health_after, region,
      attacker_steam_id, attacker_name, attacker_species, attacker_distance_m, nearby_json, zone) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, ctx.now, c.steamId, c.name, c.species, before.health, c.health, c.region,
        attacker?.steamId || null, attacker?.name || null, attacker?.species || null, attacker?.m ?? null, JSON.stringify(nearby), zone);
    ctx.hits.push({ id, victim: c, attacker, zone, lost });
  }
  if (ctx.now - lastPrune > 3600_000) {
    lastPrune = ctx.now;
    db.prepare("DELETE FROM damage_log WHERE at_ms < ?").run(ctx.now - cfg.days * 86_400_000);
  }
  return ctx.hits.map((h) => h.id);
}

function publicRow(r) {
  return {
    id: r.id, at: new Date(r.at_ms).toISOString(),
    victim: { steamId: r.victim_steam_id, name: r.victim_name, species: r.victim_species },
    healthBefore: r.health_before, healthAfter: r.health_after,
    lostPercent: r.health_before > 0 ? Math.round(((r.health_before - r.health_after) / r.health_before) * 100) : null,
    region: r.region, zone: r.zone,
    likelyAttacker: r.attacker_steam_id ? { steamId: r.attacker_steam_id, name: r.attacker_name, species: r.attacker_species, distanceM: r.attacker_distance_m } : null,
    nearby: JSON.parse(r.nearby_json || "[]"),
  };
}

// Staff search: one player's hits taken and dealt, or everything, in a window.
function search({ steamId = null, from = null, to = null, limit = 200 } = {}) {
  const lo = Number.isFinite(Date.parse(from)) ? Date.parse(from) : Date.now() - 24 * 3600_000;
  const hi = Number.isFinite(Date.parse(to)) ? Date.parse(to) : Date.now() + 60_000;
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  if (steamId !== null && !/^\d{17}$/.test(String(steamId))) throw Object.assign(new Error("Use a 17-digit Steam ID."), { status: 400 });
  const rows = steamId
    ? db.prepare("SELECT * FROM damage_log WHERE (victim_steam_id=? OR attacker_steam_id=?) AND at_ms BETWEEN ? AND ? ORDER BY at_ms DESC LIMIT ?").all(steamId, steamId, lo, hi, cap)
    : db.prepare("SELECT * FROM damage_log WHERE at_ms BETWEEN ? AND ? ORDER BY at_ms DESC LIMIT ?").all(lo, hi, cap);
  return rows.map(publicRow);
}

// The hits a player took in the minutes before a moment (a death or a report).
function before(steamId, atIso, minutes = 5) {
  const at = Date.parse(atIso);
  if (!/^\d{17}$/.test(String(steamId)) || !Number.isFinite(at)) return [];
  return db.prepare("SELECT * FROM damage_log WHERE victim_steam_id=? AND at_ms BETWEEN ? AND ? ORDER BY at_ms").all(String(steamId), at - minutes * 60_000, at + 30_000).map(publicRow);
}

module.exports = { name, config, observe, search, before, publicRow };

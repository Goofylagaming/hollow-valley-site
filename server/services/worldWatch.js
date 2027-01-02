"use strict";

// Shared engine for the Roadmap 2 world rules (#35, #38, #39, #42, #43, #45, #46)
// and the dino ladder.
//
// Every WORLD_WATCH_INTERVAL_MS (default 10 s) it reads the live server
// snapshot the Live Map already uses (Steam ID, species, growth, health,
// position, Prime) and hands it to each feature's observe() in turn. Features
// never talk to the game directly: they ask for one of a few fixed actions
// (private message, kick, slay, teleport to a saved point, grant Prime,
// announce), which are queued for the VPS management agent like every other
// console job. While a feature's own switch is off, it does nothing.
//
// It also keeps two small shared records:
//  - lives: one row per dinosaur life, so features can tell a brand new
//    dinosaur from one that has been around (new species, or growth that went
//    back down, means a new life);
//  - points: named spots staff saved by standing on them in game (spawn
//    regions, the arena), with the exact game position including height.
//
// And it remembers website-made teleports for a few minutes, so the cheat
// check doesn't flag a player the website itself moved.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const { fromRconLocation, nearestRegion, toLatLong, project } = require("../evrimaMap");

db.exec(`
  CREATE TABLE IF NOT EXISTS world_lives (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    species TEXT,
    started_at_ms INTEGER NOT NULL,
    known_start INTEGER NOT NULL DEFAULT 0,
    first_growth REAL,
    last_growth REAL,
    last_seen_ms INTEGER NOT NULL,
    online_ms INTEGER NOT NULL DEFAULT 0,
    regions_json TEXT NOT NULL DEFAULT '[]',
    ended_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_world_lives_steam ON world_lives (steam_id, started_at_ms DESC);
  CREATE TABLE IF NOT EXISTS world_points (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('spawn','arena')),
    name TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS world_teleports (
    steam_id TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    reason TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_world_teleports ON world_teleports (steam_id, at_ms DESC);
`);

const STEAM_ID = /^\d{17}$/;
// A growth drop this big on the same species means the old dinosaur died.
const NEW_LIFE_GROWTH_DROP = 0.05;
// A dinosaur first seen this small is treated as just spawned.
const FRESH_SPAWN_GROWTH = 0.05;
// Online time between samples only counts when samples are this close.
const MAX_SAMPLE_GAP_MS = 60_000;

function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

// One character from the snapshot, in the units every feature uses.
// Game units: 100 = 1 m. lat/long: 1 = 1000 units = 10 m (the Live Map's numbers).
function normalize(c) {
  const steamId = String(c?.steamId || "");
  if (!STEAM_ID.test(steamId)) return null;
  const loc = c?.location && Number.isFinite(Number(c.location.x)) && Number.isFinite(Number(c.location.y))
    ? { x: Number(c.location.x), y: Number(c.location.y), z: Number(c.location.z) || 0 } : null;
  const map = loc ? fromRconLocation(loc) : null;
  const species = String(c?.species || "").slice(0, 40) || null;
  const growth = Number.isFinite(Number(c?.growth)) && c?.growth !== null ? Number(c.growth) : null;
  const health = Number.isFinite(Number(c?.health)) && c?.health !== null ? Number(c.health) : null;
  return {
    steamId,
    name: String(c?.name || "A survivor").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 40),
    species, growth, health,
    isPrime: c?.isPrime === true,
    loc,
    lat: map ? map.x / 1000 : null,
    long: map ? map.y / 1000 : null,
    region: map ? nearestRegion(map.x, map.y) : null,
  };
}

// Game-unit distance between two normalized characters (flat, ignores height).
function distance(a, b) {
  if (!a?.loc || !b?.loc) return Infinity;
  return Math.hypot(a.loc.x - b.loc.x, a.loc.y - b.loc.y);
}

// ------------------------------------------------------------------ lives
function openLife(steamId) {
  return db.prepare("SELECT * FROM world_lives WHERE steam_id=? AND ended_at_ms IS NULL ORDER BY started_at_ms DESC LIMIT 1").get(steamId) || null;
}
function publicLife(row) {
  if (!row) return null;
  return {
    id: row.id, species: row.species, startedAt: new Date(row.started_at_ms).toISOString(), knownStart: row.known_start === 1,
    growth: row.last_growth, onlineMinutes: Math.floor(row.online_ms / 60_000), regions: JSON.parse(row.regions_json || "[]"),
  };
}

// Update lives from one snapshot. Returns the characters with `life` and
// `newLife` (true only on the sample where a new dinosaur first appeared).
function trackLives(chars, now) {
  const out = [];
  for (const c of chars) {
    let life = openLife(c.steamId);
    let isNew = false;
    const changed = life && (
      (c.species && life.species && c.species !== life.species)
      || (c.growth !== null && life.last_growth !== null && c.growth < life.last_growth - NEW_LIFE_GROWTH_DROP));
    if (changed) {
      db.prepare("UPDATE world_lives SET ended_at_ms=? WHERE id=?").run(now, life.id);
      life = null;
    }
    if (!life) {
      // A dinosaur we watched replace another one, or one first seen tiny, is
      // a known fresh start. Anything else (website restart, first sighting of
      // a grown dinosaur) is an older life whose start we didn't see.
      const known = Boolean(changed) || (c.growth !== null && c.growth <= FRESH_SPAWN_GROWTH);
      const id = randomUUID();
      db.prepare(`INSERT INTO world_lives (id, steam_id, species, started_at_ms, known_start, first_growth, last_growth, last_seen_ms, regions_json)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, c.steamId, c.species, now, known ? 1 : 0, c.growth, c.growth, now, JSON.stringify(c.region ? [c.region] : []));
      life = db.prepare("SELECT * FROM world_lives WHERE id=?").get(id);
      isNew = known;
    } else {
      const gap = now - life.last_seen_ms;
      const regions = new Set(JSON.parse(life.regions_json || "[]"));
      if (c.region) regions.add(c.region);
      db.prepare("UPDATE world_lives SET last_seen_ms=?, last_growth=COALESCE(?, last_growth), species=COALESCE(species, ?), online_ms=online_ms+?, regions_json=? WHERE id=?")
        .run(now, c.growth, c.species, gap > 0 && gap <= MAX_SAMPLE_GAP_MS ? gap : 0, JSON.stringify([...regions].slice(0, 60)), life.id);
      life = db.prepare("SELECT * FROM world_lives WHERE id=?").get(life.id);
    }
    out.push({ ...c, life, newLife: isNew });
  }
  return out;
}

// ------------------------------------------------------------------ saved points
function publicPoint(row) {
  const map = fromRconLocation({ x: row.x, y: row.y, z: row.z });
  return {
    id: row.id, kind: row.kind, name: row.name,
    coords: { lat: Math.round(map.x / 1000), long: Math.round(map.y / 1000) },
    position: project(map.x, map.y),
    region: nearestRegion(map.x, map.y),
  };
}
function listPoints(kind = null, { staff = false } = {}) {
  const rows = kind
    ? db.prepare("SELECT * FROM world_points WHERE active=1 AND kind=? ORDER BY name").all(kind)
    : db.prepare("SELECT * FROM world_points WHERE active=1 ORDER BY kind, name").all();
  return rows.map((r) => (staff ? { ...publicPoint(r), game: { x: r.x, y: r.y, z: r.z }, createdBy: r.created_by } : publicPoint(r)));
}
function getPoint(id) {
  return db.prepare("SELECT * FROM world_points WHERE id=? AND active=1").get(String(id || "")) || null;
}
// Staff save the spot their own live dinosaur stands on, so the height is real.
function savePointHere({ kind, name, staffSteamId, characters }) {
  if (!["spawn", "arena"].includes(kind)) reject("Choose spawn or arena.");
  const label = String(name || "").replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (label.length < 2 || label.length > 40) reject("Name must be 2 to 40 characters.");
  const me = (characters || []).map(normalize).find((c) => c && c.steamId === String(staffSteamId));
  if (!me?.loc) reject("Your dinosaur isn't on the live server snapshot. Log in with a live dinosaur and stand on the spot first.", 409);
  if (kind === "arena") db.prepare("UPDATE world_points SET active=0 WHERE kind='arena' AND active=1").run();
  const id = randomUUID();
  db.prepare("INSERT INTO world_points (id, kind, name, x, y, z, created_by, created_at_ms) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, kind, label, me.loc.x, me.loc.y, me.loc.z, String(staffSteamId), Date.now());
  return publicPoint(db.prepare("SELECT * FROM world_points WHERE id=?").get(id));
}
function removePoint(id) {
  const r = db.prepare("UPDATE world_points SET active=0 WHERE id=? AND active=1").run(String(id || ""));
  if (!r.changes) reject("That point isn't active.", 404);
}

// ------------------------------------------------------------------ website teleports
function noteTeleport(steamId, reason, now = Date.now()) {
  if (!STEAM_ID.test(String(steamId))) return;
  db.prepare("INSERT INTO world_teleports (steam_id, at_ms, reason) VALUES (?,?,?)").run(String(steamId), now, String(reason).slice(0, 40));
  db.prepare("DELETE FROM world_teleports WHERE at_ms < ?").run(now - 24 * 3600_000);
}
function teleportedRecently(steamId, now = Date.now(), windowMs = 3 * 60_000) {
  return Boolean(db.prepare("SELECT 1 FROM world_teleports WHERE steam_id=? AND at_ms>=?").get(String(steamId), now - windowMs));
}

// ------------------------------------------------------------------ actions
// The fixed things a world feature may ask the game to do. Each is a queued
// management-agent job; failures are logged and never thrown at the feature.
function createActions(management = require("./serverManagement")) {
  const run = (label, fn) => { try { return fn(); } catch (error) { console.warn(`[world] ${label}: ${error.message}`); return null; } };
  return {
    message: (steamId, text) => run("message", () => management.queueSystemJob("direct_message", { steamId, message: String(text).slice(0, 200) })),
    announce: (text) => run("announce", () => management.queueSystemJob("announce", { message: String(text).slice(0, 200) })),
    kick: (steamId, reason) => run("kick", () => management.queueSystemJob("kick", { steamId, reason })),
    slay: (steamId) => run("slay", () => management.queueSystemJob("staff_slay", { steamId })),
    teleport: (steamId, point, reason = "world") => run("teleport", () => {
      noteTeleport(steamId, reason);
      return management.queueSystemJob("teleport_point", { steamId, x: point.x, y: point.y, z: point.z });
    }),
    grantPrime: (steamId) => run("prime", () => management.queueSystemJob("grant_prime", { steamId })),
    // Valley Coin prizes (arena). Throws so the caller can mark it for retry.
    credit: (args) => require("./automationWebsiteClient").creditReward(args),
  };
}

// Features run in this order every tick. Each module exports observe(ctx).
const FEATURES = ["./afkCheats", "./damageLog", "./zones", "./speciesCaps", "./spawnChoice", "./primeGoals", "./arenaNights", "./inviteRewards", "./dinoLadder"];

let last = null;
async function tick({ state, now = Date.now(), env = process.env, actions, features = FEATURES.map((p) => require(p)) } = {}) {
  if (!state?.online) { last = null; return { skipped: true }; }
  const chars = trackLives((state.characters || []).map(normalize).filter(Boolean), now);
  const players = (state.players || []).map((p) => String(p?.steamId ?? p?.SteamId ?? p ?? "")).filter((id) => STEAM_ID.test(id));
  const ctx = { now, env, chars, players, playerCount: state.playerCount ?? players.length, maxPlayers: state.maxPlayers || null, prev: last, actions };
  const results = {};
  for (const feature of features) {
    try { results[feature.name || "feature"] = await feature.observe(ctx); }
    catch (error) { console.warn("[world]", feature.name || "feature", error.message); }
  }
  last = { at: now, byId: new Map(chars.map((c) => [c.steamId, c])) };
  return { skipped: false, results };
}
function _reset() { last = null; }

function start({ intervalMs = Number(process.env.WORLD_WATCH_INTERVAL_MS) || 10_000 } = {}) {
  const status = require("./serverStatus");
  const actions = createActions();
  const timer = setInterval(() => {
    tick({ state: status.getState(), actions }).catch((error) => console.warn("[world]", error.message));
  }, Math.max(5_000, intervalMs));
  timer.unref?.();
  return timer;
}

module.exports = {
  normalize, distance, trackLives, openLife, publicLife,
  listPoints, getPoint, savePointHere, removePoint, publicPoint,
  noteTeleport, teleportedRecently, createActions, tick, start, _reset, FEATURES,
};

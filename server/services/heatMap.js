"use strict";
// Server heat map: which parts of the island players use most.
//
// It never helps anyone find a person. Positions are counted into large map
// squares by the hour, the newest hour or two are always left out, a square
// shows only once several different players have used it, and the map returns
// a busy level from 1 to 5 rather than numbers. Players are stored as keyed
// hashes, and rows are deleted after a week.
//
// Off unless SERVER_HEAT_MAP_ENABLED=1.
const { createHmac, randomBytes } = require("node:crypto");
const { db } = require("../db");
const projection = require("./liveMapProjection");

const HOUR_MS = 3600_000;
const GRID = 32; // about 350 m a square
const WINDOWS = Object.freeze({ day: 24, week: 7 * 24 });
const KEEP_HOURS = WINDOWS.week + 2;
// Someone parked in one spot for an hour counts no more than this.
const MAX_MINUTES_PER_HOUR = 15;
const CACHE_MS = 5 * 60_000;
const LEVELS = 5;

db.exec(`
  CREATE TABLE IF NOT EXISTS heat_map_hours (
    hour INTEGER NOT NULL,
    cell INTEGER NOT NULL,
    player TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    PRIMARY KEY (hour, cell, player)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS heat_map_key (id INTEGER PRIMARY KEY CHECK (id = 1), key TEXT NOT NULL);
`);

function enabled(env = process.env) {
  return env.SERVER_HEAT_MAP_ENABLED === "1";
}

function minPlayers(env = process.env) {
  const n = Number(env.SERVER_HEAT_MAP_MIN_PLAYERS);
  return Number.isInteger(n) && n >= 3 && n <= 50 ? n : 3;
}

function hashKey() {
  db.prepare("INSERT OR IGNORE INTO heat_map_key (id, key) VALUES (1, ?)").run(randomBytes(32).toString("hex"));
  return db.prepare("SELECT key FROM heat_map_key WHERE id=1").get().key;
}

function cellOf(position) {
  const col = Math.min(GRID - 1, Math.floor(position.left * GRID));
  const row = Math.min(GRID - 1, Math.floor(position.top * GRID));
  return row * GRID + col;
}

// Adds one minute for every player in a fresh snapshot. Returns how many counted.
let lastSnapshotAt = null;
function sample(state, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return 0;
  const source = projection.source(state, now);
  if (source.code !== "fresh" || source.at === lastSnapshotAt) return 0;
  lastSnapshotAt = source.at;
  const key = hashKey();
  const hour = Math.floor(source.at / HOUR_MS);
  const add = db.prepare(`INSERT INTO heat_map_hours (hour, cell, player, minutes) VALUES (?,?,?,1)
    ON CONFLICT (hour, cell, player) DO UPDATE SET minutes = MIN(minutes + 1, ${MAX_MINUTES_PER_HOUR})`);
  let counted = 0;
  db.exec("BEGIN");
  try {
    for (const character of state.characters) {
      const steamId = String(character?.steamId || "");
      const { position } = projection.position(character);
      if (!/^\d{17}$/.test(steamId) || !position) continue;
      add.run(hour, cellOf(position), createHmac("sha256", key).update(steamId).digest("hex").slice(0, 24));
      counted += 1;
    }
    db.prepare("DELETE FROM heat_map_hours WHERE hour < ?").run(hour - KEEP_HOURS);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return counted;
}

const cache = new Map();
function view(requested, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return { enabled: false, cells: [] };
  const window = Object.hasOwn(WINDOWS, requested) ? requested : "week";
  const hit = cache.get(window);
  if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.value;
  // The running hour and the one before it are never shown.
  const newest = Math.floor(now / HOUR_MS) - 2;
  const rows = db.prepare(`SELECT cell, SUM(minutes) AS minutes FROM heat_map_hours
    WHERE hour <= ? AND hour > ? GROUP BY cell HAVING COUNT(DISTINCT player) >= ?`)
    .all(newest, newest - WINDOWS[window], minPlayers(env));
  const max = Math.max(1, ...rows.map((r) => r.minutes));
  const value = {
    enabled: true, window, grid: GRID, minPlayers: minPlayers(env),
    cells: rows.map((r) => ({
      col: r.cell % GRID, row: Math.floor(r.cell / GRID),
      level: Math.max(1, Math.ceil(Math.sqrt(r.minutes / max) * LEVELS)),
    })),
  };
  cache.set(window, { at: now, value });
  return value;
}

function start({ getStatus, intervalMs = 60_000, env = process.env } = {}) {
  if (!enabled(env)) return null;
  const timer = setInterval(() => {
    try { sample(getStatus(), { env }); }
    catch (error) { console.warn("[heat-map] sample skipped:", error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, sample, view, start, GRID, reset: () => { cache.clear(); lastSnapshotAt = null; } };

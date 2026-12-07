'use strict';
// Server FPS samples measured on the game host by the ServerFps UE4SS mod and
// forwarded by scripts/server-fps-feeder.js. Read by the admin spectator page.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const RETENTION_MS = 7 * 86400000;
const MAX_FUTURE_MS = 60000;
const MAX_PAST_MS = 10 * 60000;

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS server_fps_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sampled_at TEXT NOT NULL UNIQUE,
    received_at TEXT NOT NULL,
    avg_fps REAL NOT NULL,
    min_fps REAL NOT NULL,
    max_fps REAL NOT NULL,
    window_seconds INTEGER NOT NULL
  )`);
}

const fpsValue = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000;
const round = (value) => Math.round(value * 10) / 10;

function invalid(message) {
  return Object.assign(new Error(message), { code: 'SERVER_FPS_INVALID', status: 400 });
}

function createServerFpsStore({ db, now = Date.now } = {}) {
  migrate(db);
  function record(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('A sample object is required.');
    const sampledAtMs = typeof input.sampledAt === 'string' ? Date.parse(input.sampledAt) : NaN;
    if (!Number.isFinite(sampledAtMs)) throw invalid('sampledAt must be an ISO time.');
    const clock = now();
    if (sampledAtMs > clock + MAX_FUTURE_MS || sampledAtMs < clock - MAX_PAST_MS) {
      return { ok: true, stored: false, reason: 'outside-window' };
    }
    const { avgFps, minFps, maxFps } = input;
    if (![avgFps, minFps, maxFps].every(fpsValue) || minFps > avgFps || avgFps > maxFps) throw invalid('FPS values must be 0-1000 with min <= avg <= max.');
    const windowSeconds = Number(input.windowSeconds);
    if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 600) throw invalid('windowSeconds must be 1-600.');
    const sampledAt = new Date(sampledAtMs).toISOString();
    const result = db.prepare(`INSERT INTO server_fps_samples (sampled_at, received_at, avg_fps, min_fps, max_fps, window_seconds)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sampled_at) DO NOTHING`)
      .run(sampledAt, new Date(clock).toISOString(), round(avgFps), round(minFps), round(maxFps), windowSeconds);
    db.prepare('DELETE FROM server_fps_samples WHERE julianday(sampled_at) < julianday(?)').run(new Date(clock - RETENTION_MS).toISOString());
    return { ok: true, stored: result.changes === 1, duplicate: result.changes === 0 };
  }
  return { record };
}

let defaultStore;
function getDefaultStore() {
  if (defaultStore) return defaultStore;
  const dbPath = process.env.AUTOMATION_DB_PATH || path.join(__dirname, '..', '..', 'data', 'automation.sqlite');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  defaultStore = createServerFpsStore({ db });
  return defaultStore;
}

module.exports = { createServerFpsStore, getDefaultStore, migrate };

"use strict";
// Players online over time, for the graph on the Status page.
//
// Every minute the live player count is added to that hour's total. Only counts
// are stored, never who was on. Hours with no fresh reading (server or data
// source down) stay empty, so a gap in the data never looks like zero players.
//
// Counting always runs so the graph has history when it is switched on.
// The graph itself is off unless PLAYER_HISTORY_ENABLED=1.
const { db } = require("../db");

const HOUR_MS = 3600_000;
const BRISBANE_HOURS = 10; // Queensland has no daylight saving.
const KEEP_HOURS = 400 * 24;
const CACHE_MS = 5 * 60_000;
// hours: how far back; step: hours in one point.
const RANGES = Object.freeze({
  day: { hours: 24, step: 1 },
  week: { hours: 7 * 24, step: 1 },
  month: { hours: 30 * 24, step: 24 },
  year: { hours: 52 * 7 * 24, step: 7 * 24 },
});

db.exec(`
  CREATE TABLE IF NOT EXISTS player_history_hours (
    hour INTEGER PRIMARY KEY,
    total INTEGER NOT NULL,
    samples INTEGER NOT NULL,
    peak INTEGER NOT NULL
  );
`);

const enabled = (env = process.env) => env.PLAYER_HISTORY_ENABLED === "1";

let lastSampleAt = null;
function sample(state, { now = Date.now() } = {}) {
  if (!state?.configured || state.stale || !state.online) return false;
  const at = Date.parse(state.lastChecked);
  const count = Number(state.playerCount);
  if (!Number.isFinite(at) || at > now + 60_000 || at === lastSampleAt) return false;
  if (!Number.isInteger(count) || count < 0) return false;
  lastSampleAt = at;
  const hour = Math.floor(at / HOUR_MS);
  db.prepare(`INSERT INTO player_history_hours (hour, total, samples, peak) VALUES (?,?,1,?)
    ON CONFLICT (hour) DO UPDATE SET total = total + excluded.total, samples = samples + 1, peak = MAX(peak, excluded.peak)`)
    .run(hour, count, count);
  db.prepare("DELETE FROM player_history_hours WHERE hour < ?").run(hour - KEEP_HOURS);
  return true;
}

const cache = new Map();
function view(requested, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return { available: false };
  const range = Object.hasOwn(RANGES, requested) ? requested : "week";
  const hit = cache.get(range);
  if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.value;
  const { hours, step } = RANGES[range];
  // Points end with the hour, day or week in progress. Days start at midnight in Brisbane.
  const bucketOf = (hour) => Math.floor((hour + BRISBANE_HOURS) / step);
  const last = bucketOf(Math.floor(now / HOUR_MS));
  const first = last - hours / step + 1;
  const buckets = new Map();
  for (const row of db.prepare("SELECT hour, total, samples, peak FROM player_history_hours WHERE hour >= ? AND hour < ?")
    .all(first * step - BRISBANE_HOURS, (last + 1) * step - BRISBANE_HOURS)) {
    const key = bucketOf(row.hour);
    const b = buckets.get(key) || { total: 0, samples: 0, peak: 0 };
    b.total += row.total; b.samples += row.samples; b.peak = Math.max(b.peak, row.peak);
    buckets.set(key, b);
  }
  const points = [];
  for (let key = first; key <= last; key += 1) {
    const b = buckets.get(key);
    points.push({
      at: new Date((key * step - BRISBANE_HOURS) * HOUR_MS).toISOString(),
      average: b ? Math.round((b.total / b.samples) * 10) / 10 : null,
      peak: b ? b.peak : null,
    });
  }
  const value = { available: buckets.size >= 2, range, stepHours: step, timezone: "Australia/Brisbane", points };
  cache.set(range, { at: now, value });
  return value;
}

function start({ getStatus, intervalMs = 60_000 } = {}) {
  const timer = setInterval(() => {
    try { sample(getStatus()); }
    catch (error) { console.warn("[player-history] sample skipped:", error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, sample, view, start, RANGES, reset: () => { cache.clear(); lastSampleAt = null; } };

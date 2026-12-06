'use strict';

// Heat / Wanted: repeated player kills raise a player's threat level.
//
//   Unknown -> Dangerous -> Wanted -> Notorious -> Most Wanted
//
// Each recorded player kill adds heat to the killer. Heat cools down over time
// (half-life, default 60 minutes) and is wiped when the player dies, because it
// belongs to the current life. Killing the same victim again within the repeat
// window adds much less heat, and after a few repeats none at all, so friends
// trading kills cannot farm a level.
//
// The website only ever shows a rough region for Wanted and above, taken from
// where the player's last kill happened, and only once that kill is a few
// minutes old. Exact coordinates never leave the website's server.
//
// Surviving as Most Wanted earns honours (reached, 30 minutes, 2 hours).
// Off unless HEAT_ENABLED. Purely cosmetic: it grants no coins or stats.

const store = require('./economyStore');
const audit = require('./auditService');

const db = store.db;
const MINUTE = 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS heat_players (
    steam_id TEXT PRIMARY KEY,
    name TEXT,
    heat REAL NOT NULL DEFAULT 0,
    heat_at TEXT NOT NULL,
    life_kills INTEGER NOT NULL DEFAULT 0,
    last_event_id TEXT,
    last_kill_at TEXT,
    last_x REAL,
    last_y REAL,
    peak_level INTEGER NOT NULL DEFAULT 0,
    most_wanted_since TEXT,
    best_most_wanted_ms INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_heat_players_heat ON heat_players(heat DESC);

  CREATE TABLE IF NOT EXISTS heat_kills (
    event_id TEXT PRIMARY KEY,
    killer_steam_id TEXT NOT NULL,
    victim_steam_id TEXT NOT NULL,
    weight REAL NOT NULL,
    occurred_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_heat_kills_pair ON heat_kills(killer_steam_id, victim_steam_id, occurred_at DESC);

  CREATE TABLE IF NOT EXISTS heat_honours (
    steam_id TEXT NOT NULL,
    honour TEXT NOT NULL,
    name TEXT,
    earned_at TEXT NOT NULL,
    PRIMARY KEY (steam_id, honour)
  );
`);

const LEVELS = ['Unknown', 'Dangerous', 'Wanted', 'Notorious', 'Most Wanted'];
const WANTED = 2;
const MOST_WANTED = 4;
const HONOURS = {
  most_wanted: { title: 'Most Wanted', detail: 'Reached Most Wanted' },
  most_wanted_30m: { title: 'Hard to Catch', detail: 'Survived 30 minutes as Most Wanted' },
  most_wanted_2h: { title: 'Living Legend', detail: 'Survived 2 hours as Most Wanted' },
};

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function number(value, fallback, { min = 0, max = 1e9 } = {}) {
  const n = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function thresholds(value) {
  const parts = String(value || '').split(',').map((p) => Number(p.trim()));
  if (parts.length === 4 && parts.every((p) => Number.isFinite(p) && p > 0) && parts.every((p, i) => i === 0 || p > parts[i - 1])) {
    return parts;
  }
  return [2, 4, 7, 10];
}

function config(env = process.env) {
  return {
    enabled: flag(env.HEAT_ENABLED),
    halfLifeMinutes: number(env.HEAT_HALF_LIFE_MINUTES, 60, { min: 5, max: 24 * 60 }),
    thresholds: thresholds(env.HEAT_LEVELS),
    repeatWindowMinutes: number(env.HEAT_REPEAT_WINDOW_MINUTES, 60, { min: 0, max: 24 * 60 }),
    repeatWeight: number(env.HEAT_REPEAT_WEIGHT, 0.25, { min: 0, max: 1 }),
    repeatLimit: Math.round(number(env.HEAT_REPEAT_LIMIT, 3, { min: 1, max: 100 })),
    regionDelayMinutes: number(env.HEAT_REGION_DELAY_MINUTES, 5, { min: 0, max: 120 }),
    regionMaxAgeMinutes: number(env.HEAT_REGION_MAX_AGE_MINUTES, 45, { min: 1, max: 24 * 60 }),
  };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function record(action, details) {
  try { audit.succeed(audit.begin('player_action', action, details)); } catch {}
}

function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    flushAudit();
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    pendingAudit.length = 0;
    throw error;
  }
}

function decayed(row, now, cfg) {
  if (!row) return 0;
  const elapsed = Math.max(0, now - Date.parse(row.heat_at));
  const value = Number(row.heat) * Math.pow(0.5, elapsed / (cfg.halfLifeMinutes * MINUTE));
  return value < 0.01 ? 0 : value;
}

function levelFor(heat, cfg) {
  let level = 0;
  cfg.thresholds.forEach((min, index) => { if (heat >= min) level = index + 1; });
  return level;
}

// When heat at `heatAt` cools below the Most Wanted threshold.
function mostWantedEndsAt(heat, heatAt, cfg) {
  const min = cfg.thresholds[MOST_WANTED - 1];
  if (heat < min) return heatAt;
  return heatAt + cfg.halfLifeMinutes * MINUTE * Math.log2(heat / min);
}

function award(steamId, name, honour, at) {
  const result = db.prepare(`
    INSERT INTO heat_honours (steam_id, honour, name, earned_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(steam_id, honour) DO NOTHING
  `).run(steamId, honour, name || null, iso(at));
  // Audit after the transaction commits: the audit log is a separate database
  // connection and would wait on this write lock.
  if (result.changes) pendingAudit.push({ steamId, honour });
}

const pendingAudit = [];
function flushAudit() {
  for (const item of pendingAudit.splice(0)) record('heat_honour', item);
}

// Closes or tops up a Most Wanted run up to `until`, awarding honours.
// Must run inside a transaction.
function settleMostWanted(row, until, cfg, { ended }) {
  if (!row?.most_wanted_since) return;
  const since = Date.parse(row.most_wanted_since);
  const end = Math.min(until, mostWantedEndsAt(Number(row.heat), Date.parse(row.heat_at), cfg));
  const lasted = Math.max(0, end - since);
  if (lasted >= 30 * MINUTE) award(row.steam_id, row.name, 'most_wanted_30m', since + 30 * MINUTE);
  if (lasted >= 120 * MINUTE) award(row.steam_id, row.name, 'most_wanted_2h', since + 120 * MINUTE);
  const best = Math.max(Number(row.best_most_wanted_ms || 0), Math.round(lasted));
  const stillOn = !ended && end >= until;
  db.prepare('UPDATE heat_players SET best_most_wanted_ms = ?, most_wanted_since = ? WHERE steam_id = ?')
    .run(best, stillOn ? row.most_wanted_since : null, row.steam_id);
}

function getRow(steamId) {
  return db.prepare('SELECT * FROM heat_players WHERE steam_id = ?').get(steamId) || null;
}

// Called for every newly recorded combat event. Never throws into the feed.
function recordKill(event, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !event) return { skipped: true };
  const victim = String(event.victim_steam_id || event.victimSteamId || '');
  const killer = String(event.killer_steam_id || event.killerSteamId || '');
  const eventId = String(event.id || '');
  if (!/^\d{17}$/.test(victim) || !eventId) return { skipped: true };
  const validKiller = /^\d{17}$/.test(killer) && killer !== victim;
  const at = iso(now);
  const result = { killer: null, victimCleared: false };

  atomic(() => {
    if (db.prepare('SELECT 1 FROM heat_kills WHERE event_id = ?').get(eventId)) return;

    // The victim's life is over: close any Most Wanted run and clear heat.
    const dead = getRow(victim);
    if (dead) {
      settleMostWanted(dead, now, cfg, { ended: true });
      db.prepare(`
        UPDATE heat_players SET heat = 0, heat_at = ?, life_kills = 0, last_x = NULL, last_y = NULL,
          most_wanted_since = NULL, updated_at = ? WHERE steam_id = ?
      `).run(at, at, victim);
      result.victimCleared = Number(dead.heat) > 0;
    }

    if (!validKiller) {
      db.prepare('INSERT INTO heat_kills (event_id, killer_steam_id, victim_steam_id, weight, occurred_at) VALUES (?, ?, ?, 0, ?)')
        .run(eventId, killer || '', victim, at);
      return;
    }

    const since = iso(now - cfg.repeatWindowMinutes * MINUTE);
    const repeats = cfg.repeatWindowMinutes > 0 ? Number(db.prepare(`
      SELECT COUNT(*) AS n FROM heat_kills WHERE killer_steam_id = ? AND victim_steam_id = ? AND occurred_at >= ?
    `).get(killer, victim, since).n) : 0;
    const weight = repeats === 0 ? 1 : (repeats < cfg.repeatLimit ? cfg.repeatWeight : 0);
    db.prepare('INSERT INTO heat_kills (event_id, killer_steam_id, victim_steam_id, weight, occurred_at) VALUES (?, ?, ?, ?, ?)')
      .run(eventId, killer, victim, weight, at);

    const row = getRow(killer);
    const name = event.killer_name || event.killerName || row?.name || null;
    if (row) settleMostWanted(row, now, cfg, { ended: false });
    const fresh = getRow(killer);
    const heat = decayed(fresh, now, cfg) + weight;
    const level = levelFor(heat, cfg);
    const x = Number(event.killer_x ?? event.killerLocation?.x);
    const y = Number(event.killer_y ?? event.killerLocation?.y);
    const hasPos = Number.isFinite(x) && Number.isFinite(y) && event.killer_x !== null && event.killer_y !== null;
    const mostWantedSince = level >= MOST_WANTED ? (fresh?.most_wanted_since || at) : null;

    db.prepare(`
      INSERT INTO heat_players (steam_id, name, heat, heat_at, life_kills, last_event_id, last_kill_at, last_x, last_y,
        peak_level, most_wanted_since, best_most_wanted_ms, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(steam_id) DO UPDATE SET
        name = COALESCE(excluded.name, heat_players.name),
        heat = excluded.heat, heat_at = excluded.heat_at,
        life_kills = heat_players.life_kills + 1,
        last_event_id = excluded.last_event_id, last_kill_at = excluded.last_kill_at,
        last_x = CASE WHEN excluded.last_x IS NULL THEN heat_players.last_x ELSE excluded.last_x END,
        last_y = CASE WHEN excluded.last_y IS NULL THEN heat_players.last_y ELSE excluded.last_y END,
        peak_level = MAX(heat_players.peak_level, excluded.peak_level),
        most_wanted_since = excluded.most_wanted_since,
        updated_at = excluded.updated_at
    `).run(killer, name, heat, at, eventId, at, hasPos ? x : null, hasPos ? y : null, level, mostWantedSince, at);

    if (level >= MOST_WANTED) award(killer, name, 'most_wanted', now);
    result.killer = { steamId: killer, heat: Math.round(heat * 100) / 100, level, levelName: LEVELS[level], weight };
  });

  if (result.killer && result.killer.level >= WANTED) record('heat_level', result.killer);
  return result;
}

// Periodic: settle Most Wanted runs that have cooled down or passed a milestone.
function sweep({ now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return { skipped: true };
  const rows = db.prepare('SELECT * FROM heat_players WHERE most_wanted_since IS NOT NULL').all();
  for (const row of rows) atomic(() => settleMostWanted(row, now, cfg, { ended: false }));
  return { skipped: false, settled: rows.length };
}

function view(row, now, cfg, { viewerSteamId = null } = {}) {
  const heat = decayed(row, now, cfg);
  const level = levelFor(heat, cfg);
  const lastKill = row.last_kill_at ? Date.parse(row.last_kill_at) : null;
  const age = lastKill ? now - lastKill : Infinity;
  // Rough region only for Wanted and above, from a kill that is old enough not
  // to act as a live tracker and recent enough to still mean something.
  const lastSeen = level >= WANTED && row.last_x !== null && row.last_y !== null
    && age >= cfg.regionDelayMinutes * MINUTE && age <= cfg.regionMaxAgeMinutes * MINUTE
    ? { x: Number(row.last_x), y: Number(row.last_y), at: row.last_kill_at }
    : null;
  const mwSince = row.most_wanted_since && level >= MOST_WANTED ? Date.parse(row.most_wanted_since) : null;
  return {
    steamId: row.steam_id,
    name: row.name || 'Unknown player',
    level,
    levelName: LEVELS[level],
    heat: Math.round(heat * 10) / 10,
    lifeKills: Number(row.life_kills || 0),
    lastSeen,
    mostWantedForMs: mwSince ? Math.max(0, now - mwSince) : 0,
    bestMostWantedMs: Number(row.best_most_wanted_ms || 0),
    isYou: Boolean(viewerSteamId && viewerSteamId === row.steam_id),
  };
}

function honoursFor(steamId) {
  return db.prepare('SELECT honour, earned_at FROM heat_honours WHERE steam_id = ? ORDER BY earned_at').all(steamId)
    .map((h) => ({ id: h.honour, ...(HONOURS[h.honour] || { title: h.honour, detail: '' }), earnedAt: h.earned_at }));
}

function board({ viewerSteamId = null, now = Date.now(), env = process.env, limit = 50 } = {}) {
  const cfg = config(env);
  const viewer = /^\d{17}$/.test(String(viewerSteamId || '')) ? String(viewerSteamId) : null;
  const state = {
    enabled: cfg.enabled,
    levels: LEVELS,
    thresholds: cfg.thresholds,
    halfLifeMinutes: cfg.halfLifeMinutes,
    regionDelayMinutes: cfg.regionDelayMinutes,
  };
  if (!cfg.enabled) return { state, players: [], you: null, honours: [] };
  const players = db.prepare('SELECT * FROM heat_players WHERE heat > 0 ORDER BY heat DESC LIMIT 400').all()
    .map((row) => view(row, now, cfg, { viewerSteamId: viewer }))
    .filter((p) => p.level >= 1)
    .sort((a, b) => b.heat - a.heat)
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  const mine = viewer ? getRow(viewer) : null;
  const you = viewer ? {
    ...(mine ? view(mine, now, cfg, { viewerSteamId: viewer }) : { level: 0, levelName: LEVELS[0], heat: 0, lifeKills: 0, mostWantedForMs: 0, bestMostWantedMs: 0 }),
    lastSeen: undefined,
    honours: honoursFor(viewer),
  } : null;
  const honours = db.prepare(`
    SELECT steam_id, name, honour, earned_at FROM heat_honours ORDER BY earned_at DESC LIMIT 20
  `).all().map((h) => ({ steamId: h.steam_id, name: h.name || 'Unknown player', id: h.honour, ...(HONOURS[h.honour] || {}), earnedAt: h.earned_at }));
  return { state, players, you, honours };
}

function startHeatSweeper() {
  const intervalMs = Math.max(15000, Number(process.env.HEAT_SWEEP_INTERVAL_MS || 60000));
  const timer = setInterval(() => {
    try { sweep(); } catch (error) { console.warn('[heat-sweep]', error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { LEVELS, HONOURS, config, recordKill, sweep, board, startHeatSweeper, _test: { db, levelFor, decayed } };

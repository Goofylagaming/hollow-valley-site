'use strict';

// Automatic world events: the server starts short Valley Coin bonus events on
// its own, such as "Herbivore Migration" or "Predator Hunt", without staff
// scheduling them. Each one is an ordinary species coin event, so it uses the
// existing payout, Discord announcement and website display.
//
// Rules (all env, Brisbane time):
// - WORLD_EVENTS_AUTO_ENABLED=true, and species coin events must be on.
// - Only inside WORLD_EVENTS_HOURS (default 16-22, i.e. 4pm to 10pm).
// - At least WORLD_EVENTS_MIN_PLAYERS online (default 5).
// - At most WORLD_EVENTS_MAX_PER_DAY (default 2), WORLD_EVENTS_GAP_MINUTES
//   apart (default 120), and never while another coin event is running.
// - Start times are random: each check has a chance sized so the daily count
//   is usually reached by the end of the window.
// - WORLD_EVENTS_ACTOR_STEAM_ID (or OWNER_STEAM_ID) is recorded as creator.

const { randomUUID } = require('node:crypto');
const economy = require('./economyStore');

const db = economy.db;
const MINUTE = 60 * 1000;
const BRISBANE_OFFSET = 10 * 60 * MINUTE;

db.exec(`
  CREATE TABLE IF NOT EXISTS world_event_runs (
    id TEXT PRIMARY KEY,
    brisbane_day TEXT NOT NULL,
    template TEXT NOT NULL,
    event_id TEXT,
    started_at_ms INTEGER NOT NULL,
    players_online INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_world_event_runs_day ON world_event_runs(brisbane_day);
`);

const HERBIVORES = ['diabloceratops', 'dryosaurus', 'tenontosaurus', 'maiasaura', 'pachycephalosaurus',
  'stegosaurus', 'triceratops', 'gallimimus', 'hypsilophodon', 'kentrosaurus', 'beipiaosaurus'];
const CARNIVORES = ['tyrannosaurus', 'allosaurus', 'carnotaurus', 'ceratosaurus', 'deinosuchus',
  'dilophosaurus', 'herrerasaurus', 'omniraptor', 'troodon', 'pteranodon'];
const SMALL = ['dryosaurus', 'hypsilophodon', 'gallimimus', 'troodon', 'dilophosaurus', 'pteranodon', 'beipiaosaurus', 'herrerasaurus', 'omniraptor'];

const TEMPLATES = Object.freeze([
  { key: 'herbivore-migration', title: 'Herbivore Migration: bonus coins for herbivores', species: HERBIVORES },
  { key: 'predator-hunt', title: 'Predator Hunt: bonus coins for carnivores', species: CARNIVORES },
  { key: 'small-but-mighty', title: 'Small but Mighty: bonus coins for small dinosaurs', species: SMALL },
]);

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function int(value, fallback, min, max) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function hours(value) {
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(String(value || '').trim());
  if (!match) return [16, 22];
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start >= 0 && end <= 24 && end > start ? [start, end] : [16, 22];
}

function config(env = process.env) {
  return {
    enabled: flag(env.WORLD_EVENTS_AUTO_ENABLED),
    coinEventsEnabled: env.SPECIES_COIN_EVENTS_ENABLED === 'true',
    hours: hours(env.WORLD_EVENTS_HOURS),
    minPlayers: int(env.WORLD_EVENTS_MIN_PLAYERS, 5, 0, 500),
    maxPerDay: int(env.WORLD_EVENTS_MAX_PER_DAY, 2, 0, 12),
    gapMinutes: int(env.WORLD_EVENTS_GAP_MINUTES, 120, 15, 24 * 60),
    durationMinutes: int(env.WORLD_EVENTS_DURATION_MINUTES, 60, 15, 240),
    coinsPerMinute: int(env.WORLD_EVENTS_COINS_PER_MINUTE, 5, 1, 100),
    checkMinutes: int(env.WORLD_EVENTS_CHECK_MINUTES, 5, 1, 60),
    actorSteamId: String(env.WORLD_EVENTS_ACTOR_STEAM_ID || env.OWNER_STEAM_ID || '').trim(),
  };
}

function brisbane(nowMs) {
  const local = new Date(nowMs + BRISBANE_OFFSET);
  return { day: local.toISOString().slice(0, 10), hour: local.getUTCHours(), minute: local.getUTCMinutes() };
}

function playersOnline() {
  try {
    const latest = require('./externalServerSnapshotService').readLatest();
    return Array.isArray(latest?.players) ? latest.players.length : null;
  } catch {
    return null;
  }
}

function activeCoinEvent(nowMs) {
  try {
    return db.prepare("SELECT id FROM species_coin_events WHERE status != 'stopped' AND starts_at_ms <= ? AND ends_at_ms > ? LIMIT 1")
      .get(nowMs, nowMs) || null;
  } catch {
    return null;
  }
}

// Decides whether to start an event now. Returns why not, or what started.
function tick({ nowMs = Date.now(), env = process.env, random = Math.random, online = playersOnline, create } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return { started: false, reason: 'disabled' };
  if (!cfg.coinEventsEnabled) return { started: false, reason: 'coin-events-disabled' };
  if (!/^\d{17}$/.test(cfg.actorSteamId)) return { started: false, reason: 'no-actor' };
  const { day, hour, minute } = brisbane(nowMs);
  const [from, to] = cfg.hours;
  if (hour < from || hour >= to) return { started: false, reason: 'outside-hours' };
  const runs = db.prepare('SELECT * FROM world_event_runs WHERE brisbane_day = ? ORDER BY started_at_ms DESC').all(day);
  const remaining = cfg.maxPerDay - runs.length;
  if (remaining <= 0) return { started: false, reason: 'daily-limit' };
  if (runs[0] && nowMs - runs[0].started_at_ms < cfg.gapMinutes * MINUTE) return { started: false, reason: 'too-soon' };
  // Leave room for the event to finish inside the window.
  const minutesLeft = (to - hour) * 60 - minute - cfg.durationMinutes;
  if (minutesLeft < 0) return { started: false, reason: 'window-closing' };
  const players = online();
  if (players === null || players < cfg.minPlayers) return { started: false, reason: 'not-enough-players', players };
  if (activeCoinEvent(nowMs)) return { started: false, reason: 'event-running' };
  const checksLeft = Math.max(1, Math.floor(minutesLeft / cfg.checkMinutes));
  const chance = Math.min(1, remaining / checksLeft);
  if (random() >= chance) return { started: false, reason: 'not-this-time', chance };

  const usedToday = new Set(runs.map((r) => r.template));
  const choices = TEMPLATES.filter((t) => !usedToday.has(t.key));
  const pool = choices.length ? choices : TEMPLATES;
  const template = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  const createEvent = create || ((input, opts) => require('./speciesCoinEventService').createEvent(input, opts));
  const result = createEvent({
    requestId: randomUUID(),
    title: template.title,
    speciesBonuses: template.species.map((species) => ({ species, coinsPerMinute: cfg.coinsPerMinute })),
    scheduleMode: 'duration',
    durationMinutes: cfg.durationMinutes,
    actorSteamId: cfg.actorSteamId,
    autoAnnounce: true,
    pingMode: 'none',
  }, { nowMs });
  db.prepare('INSERT INTO world_event_runs (id, brisbane_day, template, event_id, started_at_ms, players_online) VALUES (?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), day, template.key, result?.event?.id || null, nowMs, players);
  return { started: true, template: template.key, eventId: result?.event?.id || null, players };
}

function state({ nowMs = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  const { day } = brisbane(nowMs);
  return {
    enabled: cfg.enabled && cfg.coinEventsEnabled,
    hours: cfg.hours,
    maxPerDay: cfg.maxPerDay,
    minPlayers: cfg.minPlayers,
    durationMinutes: cfg.durationMinutes,
    coinsPerMinute: cfg.coinsPerMinute,
    today: db.prepare('SELECT template, event_id AS eventId, started_at_ms AS startedAtMs, players_online AS players FROM world_event_runs WHERE brisbane_day = ? ORDER BY started_at_ms').all(day),
    templates: TEMPLATES.map((t) => ({ key: t.key, title: t.title, species: t.species })),
  };
}

function start() {
  const cfg = config();
  const timer = setInterval(() => {
    try {
      const result = tick();
      if (result.started) console.log('[world-events] started', result.template, result.eventId);
    } catch (error) {
      console.warn('[world-events]', error.message);
    }
  }, cfg.checkMinutes * MINUTE);
  timer.unref?.();
  return timer;
}

module.exports = { TEMPLATES, config, tick, state, start, _test: { db, brisbane } };

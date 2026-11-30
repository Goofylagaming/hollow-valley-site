'use strict';

const { createHash } = require('node:crypto');
const outbox = require('./herbyBotOutboxService');
const card = require('./killFeedCard');

function enabled(env = process.env) {
  return String(env.KILL_FEED_ENABLED || '').toLowerCase() === 'true';
}

function discordEnabled(env = process.env) {
  return enabled(env) && String(env.KILL_FEED_DISCORD_ENABLED || '').toLowerCase() === 'true';
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function limits(env = process.env) {
  return {
    minIntervalMs: clamp(env.KILL_FEED_MIN_INTERVAL_MS, 1000, 120000, 8000),
    maxPerMinute: clamp(env.KILL_FEED_MAX_PER_MINUTE, 1, 30, 6),
    maxAgeMs: clamp(env.KILL_FEED_MAX_AGE_MS, 60 * 1000, 60 * 60 * 1000, 10 * 60 * 1000),
  };
}

function combatDb() {
  return require('./combatEventService')._test.db;
}

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kill_feed_cards (
      combat_event_id TEXT PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      public_json TEXT NOT NULL,
      staff_json TEXT NOT NULL,
      discord_status TEXT NOT NULL,
      not_before TEXT,
      queued_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_kill_feed_cards_time
      ON kill_feed_cards(occurred_at DESC);
  `);
}

function nonceFor(eventId) {
  return `killfeed:${createHash('sha256').update(String(eventId)).digest('hex').slice(0, 40)}`;
}

function discordName(steamId) {
  try {
    return require('./progressionService').discordNameForSteam(steamId);
  } catch {
    return null;
  }
}

function queuedCount(db, nowMs) {
  const since = new Date(nowMs - 60 * 1000).toISOString();
  return Number(db.prepare(`
    SELECT COUNT(*) AS n FROM kill_feed_cards
    WHERE discord_status = 'queued' AND queued_at >= ?
  `).get(since)?.n) || 0;
}

function nextSlotMs(db, nowMs, rate) {
  const last = db.prepare(`
    SELECT queued_at FROM kill_feed_cards
    WHERE discord_status = 'queued' AND queued_at IS NOT NULL
    ORDER BY queued_at DESC LIMIT 1
  `).get();
  const lastMs = last?.queued_at ? Date.parse(last.queued_at) : NaN;
  const intervalReady = Number.isFinite(lastMs) ? lastMs + rate.minIntervalMs : nowMs;
  if (queuedCount(db, nowMs) < rate.maxPerMinute) return Math.max(nowMs, intervalReady);
  const since = new Date(nowMs - 60 * 1000).toISOString();
  const oldest = db.prepare(`
    SELECT queued_at FROM kill_feed_cards
    WHERE discord_status = 'queued' AND queued_at >= ?
    ORDER BY queued_at ASC LIMIT 1
  `).get(since);
  const windowReady = oldest?.queued_at ? Date.parse(oldest.queued_at) + 60 * 1000 : nowMs + 60 * 1000;
  return Math.max(intervalReady, windowReady);
}

function mark(db, id, status, { notBefore = null, queuedAt = null } = {}) {
  db.prepare(`
    UPDATE kill_feed_cards
    SET discord_status = ?, not_before = ?, queued_at = COALESCE(?, queued_at)
    WHERE combat_event_id = ?
  `).run(status, notBefore, queuedAt, id);
}

function sendCard(db, id, nowMs) {
  const row = db.prepare('SELECT public_json FROM kill_feed_cards WHERE combat_event_id = ?').get(id);
  let parsed = null;
  try { parsed = JSON.parse(row?.public_json || ''); } catch { parsed = null; }
  if (!parsed || !card.isPublicSafe(parsed) || String(row.public_json).length > 1900) {
    mark(db, id, 'skipped');
    return { discord: 'skipped', combatEventId: id };
  }
  const event = outbox.queueKillFeed(row.public_json, { nonce: nonceFor(id) });
  mark(db, id, 'queued', { queuedAt: new Date(nowMs).toISOString() });
  return { discord: 'queued', combatEventId: id, outboxId: event?.id || null };
}

function queueOrDefer(db, id, env, nowMs) {
  const slot = nextSlotMs(db, nowMs, limits(env));
  if (slot > nowMs + 250) {
    mark(db, id, 'pending', { notBefore: new Date(slot).toISOString() });
    return { discord: 'deferred', combatEventId: id, notBefore: new Date(slot).toISOString() };
  }
  return sendCard(db, id, nowMs);
}

function recordCombatRow(row, { env = process.env, nowMs = Date.now() } = {}) {
  if (!enabled(env)) return { skipped: true, reason: 'disabled' };
  if (!card.isPlayerKill(row)) return { skipped: true, reason: 'not-player-kill' };
  const db = combatDb();
  ensureSchema(db);
  const built = card.buildStoredCards(row, {
    killer: discordName(row.killer_steam_id),
    victim: discordName(row.victim_steam_id),
  });
  if (!built) return { skipped: true, reason: 'unsafe' };

  const inserted = db.prepare(`
    INSERT INTO kill_feed_cards (
      combat_event_id, occurred_at, public_json, staff_json, discord_status
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(combat_event_id) DO NOTHING
  `).run(
    String(row.id),
    built.publicCard.occurredAt,
    JSON.stringify(built.publicCard),
    JSON.stringify(built.staffCard),
    'held'
  );
  if (inserted.changes === 0) return { skipped: true, reason: 'duplicate', combatEventId: String(row.id) };
  if (!discordEnabled(env)) return { skipped: false, discord: 'held', combatEventId: String(row.id) };
  return { skipped: false, ...queueOrDefer(db, String(row.id), env, nowMs) };
}

function flushDue({ env = process.env, nowMs = Date.now() } = {}) {
  if (!discordEnabled(env)) return { skipped: true, reason: 'disabled', queued: 0 };
  const db = combatDb();
  ensureSchema(db);
  const due = db.prepare(`
    SELECT combat_event_id, occurred_at, not_before
    FROM kill_feed_cards
    WHERE discord_status IN ('pending', 'held')
    ORDER BY occurred_at ASC
    LIMIT 25
  `).all();
  let queued = 0;
  let expired = 0;
  const maxAge = limits(env).maxAgeMs;
  for (const row of due) {
    const occurredMs = Date.parse(row.occurred_at);
    if (!Number.isFinite(occurredMs) || nowMs - occurredMs > maxAge) {
      mark(db, row.combat_event_id, 'skipped');
      expired += 1;
      continue;
    }
    if (row.not_before && Date.parse(row.not_before) > nowMs) continue;
    const result = queueOrDefer(db, row.combat_event_id, env, nowMs);
    if (result.discord === 'queued') queued += 1;
    if (result.discord !== 'queued') break;
    if (queued >= 1) break;
  }
  return { skipped: false, queued, expired };
}

function readCards(column, limit) {
  const db = combatDb();
  ensureSchema(db);
  const cap = clamp(limit, 1, 20, 12);
  return db.prepare(`
    SELECT ${column} AS payload
    FROM kill_feed_cards
    ORDER BY occurred_at DESC
    LIMIT ?
  `).all(cap).map((row) => {
    try { return JSON.parse(row.payload); } catch { return null; }
  }).filter(Boolean);
}

function publicList({ limit = 12, env = process.env } = {}) {
  if (!enabled(env)) return { enabled: false, discordEnabled: false, cards: [] };
  const cards = readCards('public_json', limit).filter((entry) => card.isPublicSafe(entry));
  return { enabled: true, discordEnabled: discordEnabled(env), cards };
}

function staffList({ limit = 20, env = process.env } = {}) {
  const cap = clamp(limit, 1, 20, 20);
  return {
    enabled: enabled(env),
    discordEnabled: discordEnabled(env),
    cards: readCards('staff_json', cap),
  };
}

module.exports = {
  enabled,
  discordEnabled,
  limits,
  recordCombatRow,
  flushDue,
  publicList,
  staffList,
};

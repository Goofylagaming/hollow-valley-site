'use strict';

// Player self-slay: a signed-in player asks the website to slay their own live
// dinosaur. The website supplies the Steam ID from its session; this service
// decides eligibility and sends the self_slay command through CommandBridge.
//
// Off unless SELF_SLAY_ENABLED=true.

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const adminActions = require('./adminActionsService');
const combatEvents = require('./combatEventService');
const audit = require('./auditService');

const dbPath = process.env.AUTOMATION_DB_PATH || path.join(__dirname, '..', '..', 'data', 'automation.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS self_slay_requests (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    supporter INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    message TEXT,
    requested_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_self_slay_steam
    ON self_slay_requests(steam_id, requested_at DESC);
`);

// confirmed: the mod applied it. unknown: the command timed out and may still
// have run. Both start the cooldown. refused and failed do not.
const COOLDOWN_STATUSES = ['confirmed', 'unknown'];
const PENDING_STALE_MS = 60 * 1000;

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function seconds(value, fallback, { min = 0, max = 24 * 60 * 60 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.SELF_SLAY_ENABLED),
    cooldownSeconds: seconds(env.SELF_SLAY_COOLDOWN_SECONDS, 600, { min: 60 }),
    supporterCooldownSeconds: seconds(env.SELF_SLAY_SUPPORTER_COOLDOWN_SECONDS, 300, { min: 60 }),
    combatLockoutSeconds: seconds(env.SELF_SLAY_COMBAT_LOCKOUT_SECONDS, 120),
  };
}

function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) {
    const error = new Error('A valid 17-digit Steam ID is required');
    error.status = 400;
    throw error;
  }
  return steamId;
}

function serviceError(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code, ...extra };
  return error;
}

function publicRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    message: row.message || null,
    requestedAt: row.requested_at,
    completedAt: row.completed_at || null,
  };
}

function latestRow(steamId) {
  return db.prepare(`
    SELECT * FROM self_slay_requests
    WHERE steam_id = ?
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(steamId) || null;
}

function lastCooldownRow(steamId) {
  return db.prepare(`
    SELECT * FROM self_slay_requests
    WHERE steam_id = ? AND status IN (${COOLDOWN_STATUSES.map(() => '?').join(',')})
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(steamId, ...COOLDOWN_STATUSES) || null;
}

function pendingRow(steamId, nowMs) {
  const row = db.prepare(`
    SELECT * FROM self_slay_requests
    WHERE steam_id = ? AND status = 'pending'
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(steamId);
  if (!row) return null;
  return nowMs - Date.parse(row.requested_at) < PENDING_STALE_MS ? row : null;
}

function windowState(startIso, lengthSeconds, nowMs) {
  const startMs = Date.parse(startIso || '');
  if (!Number.isFinite(startMs) || lengthSeconds <= 0) {
    return { active: false, remainingSeconds: 0, nextAvailableAt: null };
  }
  const endMs = startMs + lengthSeconds * 1000;
  if (endMs <= nowMs) return { active: false, remainingSeconds: 0, nextAvailableAt: null };
  return {
    active: true,
    remainingSeconds: Math.ceil((endMs - nowMs) / 1000),
    nextAvailableAt: new Date(endMs).toISOString(),
  };
}

function state(steamIdInput, { supporter = false, now = Date.now(), env = process.env } = {}) {
  const steamId = validateSteamId(steamIdInput);
  const cfg = config(env);
  const cooldownSeconds = supporter ? cfg.supporterCooldownSeconds : cfg.cooldownSeconds;
  const cooldown = windowState(lastCooldownRow(steamId)?.requested_at, cooldownSeconds, now);
  const combatLock = windowState(combatEvents.lastInvolvementAt(steamId), cfg.combatLockoutSeconds, now);
  const inFlight = Boolean(pendingRow(steamId, now));
  let reason = null;
  if (!cfg.enabled) reason = 'disabled';
  else if (inFlight) reason = 'in_flight';
  else if (combatLock.active) reason = 'recent_combat';
  else if (cooldown.active) reason = 'cooldown';
  return {
    enabled: cfg.enabled,
    supporter: Boolean(supporter),
    cooldownSeconds,
    combatLockoutSeconds: cfg.combatLockoutSeconds,
    cooldown,
    combatLock,
    inFlight,
    eligible: reason === null,
    reason,
    latest: publicRow(latestRow(steamId)),
  };
}

const REFUSALS = {
  disabled: [403, 'SELF_SLAY_DISABLED', 'Self-slay is not available right now.'],
  in_flight: [409, 'SELF_SLAY_IN_FLIGHT', 'Your last self-slay request is still being processed.'],
  recent_combat: [409, 'SELF_SLAY_RECENT_COMBAT', 'You were in a recorded fight too recently. Try again shortly.'],
  cooldown: [429, 'SELF_SLAY_COOLDOWN', 'Self-slay is on cooldown.'],
};

async function request(steamIdInput, { supporter = false, now = Date.now(), env = process.env,
  runCommand = adminActions.selfSlayPlayer } = {}) {
  const steamId = validateSteamId(steamIdInput);
  const current = state(steamId, { supporter, now, env });
  if (!current.eligible) {
    const [status, code, message] = REFUSALS[current.reason];
    throw serviceError(status, code, message, { state: current });
  }

  const id = randomUUID();
  const requestedAt = new Date(now).toISOString();
  db.prepare(`
    INSERT INTO self_slay_requests (id, steam_id, supporter, status, requested_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(id, steamId, supporter ? 1 : 0, requestedAt);

  const finish = (status, message) => {
    db.prepare(`
      UPDATE self_slay_requests SET status = ?, message = ?, completed_at = ? WHERE id = ?
    `).run(status, message ? String(message).slice(0, 300) : null, new Date().toISOString(), id);
  };

  try {
    const result = await audit.run(
      'player_action',
      'self_slay',
      { steamId, requestId: id, supporter: Boolean(supporter) },
      () => runCommand({ steamId }),
      (value) => ({
        confirmed: value?.outcome?.state === 'confirmed',
        message: value?.outcome?.message || null,
      })
    );
    const message = result?.outcome?.message || 'Self-slay applied.';
    finish('confirmed', message);
    return {
      ok: true,
      request: { id, status: 'confirmed', message, requestedAt },
      state: state(steamId, { supporter, env }),
    };
  } catch (error) {
    if (error.code === 'ADMIN_ACTION_COMMAND_TIMEOUT') {
      finish('unknown', 'The game server did not confirm in time. It may still apply.');
      throw serviceError(504, 'SELF_SLAY_TIMEOUT',
        'The game server did not confirm in time. Check in-game before trying again.',
        { requestId: id });
    }
    // The mod refused (not connected, no live dinosaur) or the bridge is unavailable.
    finish('failed', error.message);
    throw serviceError(409, 'SELF_SLAY_FAILED', error.message || 'Self-slay failed.', { requestId: id });
  }
}

module.exports = {
  config,
  state,
  request,
  _test: { db },
};

'use strict';

// Dino Care (roadmap #32): a signed-in player pays Valley Coin to heal their own
// live dinosaur to full health, free it when it is stuck in terrain, refill its
// food and water, or top up its diet.
// Each service has its own price and cooldown, and neither works within the
// recent-combat lockout, so they can't be used to escape or win a fight.
// Coins are refunded when the game refuses or the command never reaches it.
//
// Off unless DINO_CARE_ENABLED=true. Feeding and diet have their own switches
// too, because they need AdminActions v011 and CommandBridge v006.11.

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const adminActions = require('./adminActionsService');
const combatEvents = require('./combatEventService');
const economy = require('./economyStore');
const audit = require('./auditService');

const dbPath = process.env.AUTOMATION_DB_PATH || path.join(__dirname, '..', '..', 'data', 'automation.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS dino_care_requests (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    service TEXT NOT NULL,
    cost INTEGER NOT NULL,
    status TEXT NOT NULL,
    refunded INTEGER NOT NULL DEFAULT 0,
    message TEXT,
    requested_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_dino_care_steam
    ON dino_care_requests(steam_id, service, requested_at DESC);
`);

// Timed-out requests remember their game command so a later answer can settle them.
if (!db.prepare('PRAGMA table_info(dino_care_requests)').all().some((c) => c.name === 'command_id')) {
  db.exec('ALTER TABLE dino_care_requests ADD COLUMN command_id TEXT');
}

const SERVICES = Object.freeze({
  heal: { verb: 'self_heal', label: 'Heal', blurb: 'Restore your dinosaur to full health.',
    costEnv: 'DINO_CARE_HEAL_COST', cost: 500,
    cooldownEnv: 'DINO_CARE_HEAL_COOLDOWN_SECONDS', cooldown: 30 * 60 },
  unstuck: { verb: 'unstuck', label: 'Unstuck', blurb: 'Lift your dinosaur out of terrain to the nearest clear spot.',
    costEnv: 'DINO_CARE_UNSTUCK_COST', cost: 150,
    cooldownEnv: 'DINO_CARE_UNSTUCK_COOLDOWN_SECONDS', cooldown: 10 * 60 },
  feed: { verb: 'self_feed', label: 'Food and water', blurb: 'Fill your dinosaur\'s food and water.',
    enabledEnv: 'DINO_CARE_FEED_ENABLED', costEnv: 'DINO_CARE_FEED_COST', cost: 300,
    cooldownEnv: 'DINO_CARE_FEED_COOLDOWN_SECONDS', cooldown: 60 * 60 },
  diet: { verb: 'self_diet', label: 'Diet', blurb: 'Top up all three nutrients to a full bar.',
    enabledEnv: 'DINO_CARE_DIET_ENABLED', costEnv: 'DINO_CARE_DIET_COST', cost: 1000,
    cooldownEnv: 'DINO_CARE_DIET_COOLDOWN_SECONDS', cooldown: 4 * 3600,
    // Raw size of a full nutrient bar on a fully grown dinosaur; the mod scales it by growth.
    tokens: (env) => [String(integer(env.DINO_CARE_DIET_FULL_VALUE, 3500, { min: 1, max: 9999 }))] },
});
// confirmed and unknown (may have run) start the cooldown; refused and failed don't.
const COOLDOWN_STATUSES = ['confirmed', 'unknown'];
const PENDING_STALE_MS = 60 * 1000;

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}
function integer(value, fallback, { min = 0, max = 1000000 } = {}) {
  const number = Number(value);
  if (value == null || value === '' || !Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  const services = {};
  for (const [key, s] of Object.entries(SERVICES)) {
    if (s.enabledEnv && !flag(env[s.enabledEnv])) continue;
    services[key] = {
      label: s.label,
      blurb: s.blurb,
      cost: integer(env[s.costEnv], s.cost, { min: 0, max: 100000 }),
      cooldownSeconds: integer(env[s.cooldownEnv], s.cooldown, { min: 60, max: 24 * 3600 }),
    };
  }
  return {
    enabled: flag(env.DINO_CARE_ENABLED),
    combatLockoutSeconds: integer(env.DINO_CARE_COMBAT_LOCKOUT_SECONDS, 180, { min: 0, max: 3600 }),
    services,
  };
}

function serviceError(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code, ...extra };
  return error;
}
function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw serviceError(400, 'DINO_CARE_BAD_STEAM_ID', 'A valid 17-digit Steam ID is required');
  return steamId;
}
function validateService(value) {
  const key = String(value || '');
  if (!Object.prototype.hasOwnProperty.call(SERVICES, key)) throw serviceError(400, 'DINO_CARE_UNKNOWN', 'Choose a Dino Care service.');
  return key;
}

function windowState(startIso, lengthSeconds, nowMs) {
  const startMs = Date.parse(startIso || '');
  if (!Number.isFinite(startMs) || lengthSeconds <= 0) return { active: false, remainingSeconds: 0, nextAvailableAt: null };
  const endMs = startMs + lengthSeconds * 1000;
  if (endMs <= nowMs) return { active: false, remainingSeconds: 0, nextAvailableAt: null };
  return { active: true, remainingSeconds: Math.ceil((endMs - nowMs) / 1000), nextAvailableAt: new Date(endMs).toISOString() };
}

function balanceOf(steamId) {
  try { return Number(economy.getWallet(steamId, { limit: 1 })?.balance ?? 0); } catch { return 0; }
}

function state(steamIdInput, { now = Date.now(), env = process.env } = {}) {
  const steamId = validateSteamId(steamIdInput);
  const cfg = config(env);
  const balance = balanceOf(steamId);
  const combatLock = windowState(combatEvents.lastInvolvementAt(steamId), cfg.combatLockoutSeconds, now);
  const pending = db.prepare(`SELECT requested_at FROM dino_care_requests WHERE steam_id = ? AND status = 'pending'
    ORDER BY requested_at DESC LIMIT 1`).get(steamId);
  const inFlight = Boolean(pending && now - Date.parse(pending.requested_at) < PENDING_STALE_MS);
  const services = {};
  for (const [key, s] of Object.entries(cfg.services)) {
    const last = db.prepare(`SELECT requested_at FROM dino_care_requests WHERE steam_id = ? AND service = ?
      AND status IN ('confirmed','unknown') ORDER BY requested_at DESC LIMIT 1`).get(steamId, key);
    const cooldown = windowState(last?.requested_at, s.cooldownSeconds, now);
    let reason = null;
    if (!cfg.enabled) reason = 'disabled';
    else if (inFlight) reason = 'in_flight';
    else if (combatLock.active) reason = 'recent_combat';
    else if (cooldown.active) reason = 'cooldown';
    else if (balance < s.cost) reason = 'insufficient_funds';
    services[key] = { ...s, cooldown, eligible: reason === null, reason };
  }
  return { enabled: cfg.enabled, balance, inFlight, combatLock, combatLockoutSeconds: cfg.combatLockoutSeconds, services };
}

const REFUSALS = {
  disabled: [403, 'DINO_CARE_DISABLED', 'Dino Care is not available right now.'],
  in_flight: [409, 'DINO_CARE_IN_FLIGHT', 'Your last Dino Care request is still being processed.'],
  recent_combat: [409, 'DINO_CARE_RECENT_COMBAT', 'You were in a recorded fight too recently. Try again shortly.'],
  cooldown: [429, 'DINO_CARE_COOLDOWN', 'That service is on cooldown.'],
  insufficient_funds: [402, 'DINO_CARE_INSUFFICIENT_FUNDS', 'You do not have enough Valley Coin.'],
};

async function request(steamIdInput, serviceInput, {
  now = Date.now(), env = process.env, runCommand = adminActions.dinoCarePlayer,
} = {}) {
  const steamId = validateSteamId(steamIdInput);
  const service = validateService(serviceInput);
  const current = state(steamId, { now, env });
  const svc = current.services[service];
  if (!svc?.eligible) {
    const [status, code, message] = REFUSALS[svc?.reason || 'disabled'];
    throw serviceError(status, code, message, { state: current });
  }

  const id = randomUUID();
  const cost = svc.cost;
  const requestedAt = new Date(now).toISOString();
  db.prepare(`INSERT INTO dino_care_requests (id, steam_id, service, cost, status, requested_at)
    VALUES (?, ?, ?, ?, 'pending', ?)`).run(id, steamId, service, cost, requestedAt);
  const finish = (status, message, refunded = false) => {
    db.prepare('UPDATE dino_care_requests SET status = ?, message = ?, refunded = ?, completed_at = ? WHERE id = ?')
      .run(status, message ? String(message).slice(0, 300) : null, refunded ? 1 : 0, new Date().toISOString(), id);
  };

  if (cost > 0) {
    try {
      economy.applyWalletTransaction({
        steamId, amount: -cost, kind: 'dino_care', reason: `Dino Care: ${svc.label}`,
        idempotencyKey: `dino-care:${id}`, referenceType: 'dino_care_request', referenceId: id, metadata: { service },
      });
    } catch (error) {
      if (error.code === 'INSUFFICIENT_FUNDS') {
        finish('refused', 'Not enough Valley Coin.');
        const [status, code, message] = REFUSALS.insufficient_funds;
        throw serviceError(status, code, message, { requestId: id });
      }
      finish('failed', error.message);
      throw error;
    }
  }

  try {
    const result = await audit.run('player_action', `dino_care_${service}`, { steamId, requestId: id, cost },
      () => runCommand({
        steamId, service: SERVICES[service].verb,
        ...(SERVICES[service].tokens ? { tokens: SERVICES[service].tokens(env) } : {}),
      }),
      (value) => ({ confirmed: value?.outcome?.state === 'confirmed', message: value?.outcome?.message || null }));
    const message = result?.outcome?.message || `${svc.label} applied.`;
    finish('confirmed', message);
    return { ok: true, request: { id, service, status: 'confirmed', cost, message, requestedAt }, state: state(steamId, { env }) };
  } catch (error) {
    if (error.code === 'ADMIN_ACTION_COMMAND_TIMEOUT') {
      // It may still apply, so no automatic refund; staff can refund from the request record.
      finish('unknown', 'The game server did not confirm in time. It may still apply.');
      if (error.requestId) db.prepare('UPDATE dino_care_requests SET command_id = ? WHERE id = ?').run(String(error.requestId), id);
      throw serviceError(504, 'DINO_CARE_TIMEOUT',
        'The game server did not confirm in time. Check in-game before trying again; contact staff if you were charged and nothing happened.',
        { requestId: id });
    }
    let refunded = false;
    try {
      if (cost > 0) {
        economy.applyWalletTransaction({
          steamId, amount: cost, kind: 'dino_care_refund', reason: `Dino Care refund: ${svc.label} did not apply`,
          idempotencyKey: `dino-care-refund:${id}`, referenceType: 'dino_care_request', referenceId: id, metadata: { service },
        });
        refunded = true;
      }
    } catch (refundError) {
      finish('failed', `${error.message} (refund failed: ${refundError.message})`);
      throw serviceError(500, 'DINO_CARE_REFUND_FAILED', 'It did not apply and the refund failed. Contact staff with this request ID.', { requestId: id });
    }
    finish('failed', error.message, refunded);
    throw serviceError(409, 'DINO_CARE_FAILED', error.message || `${svc.label} failed.`, { requestId: id, refunded });
  }
}

// Settles timed-out Dino Care requests once the game answers. A refusal (or a
// command that expired before reaching the game) refunds with the same key as
// an immediate refund, so it can never pay twice.
async function reconcileUnknown({ readOutcome = (command) => require('./commandBridgeService').readOutcome(command), maxAgeMs = 24 * 60 * 60 * 1000 } = {}) {
  const since = new Date(Date.now() - maxAgeMs).toISOString();
  const rows = db.prepare(`SELECT * FROM dino_care_requests
    WHERE status = 'unknown' AND command_id IS NOT NULL AND requested_at >= ? LIMIT 100`).all(since);
  let confirmed = 0;
  let refunded = 0;
  for (const row of rows) {
    const svc = SERVICES[row.service];
    if (!svc) continue;
    let outcome = null;
    try { outcome = await readOutcome({ id: row.command_id, steam: row.steam_id, verb: svc.verb }); } catch { outcome = null; }
    const done = (status, message, wasRefunded = false) => db.prepare(`UPDATE dino_care_requests
      SET status = ?, message = ?, refunded = ?, completed_at = ? WHERE id = ? AND status = 'unknown'`)
      .run(status, String(message || '').slice(0, 300) || null, wasRefunded ? 1 : 0, new Date().toISOString(), row.id);
    if (outcome?.state === 'confirmed') {
      done('confirmed', outcome.message || `${svc.label} applied (confirmed late).`);
      confirmed += 1;
    } else if (outcome?.state === 'failed') {
      if (row.cost > 0) {
        economy.applyWalletTransaction({
          steamId: row.steam_id, amount: row.cost, kind: 'dino_care_refund', reason: `Dino Care refund: ${svc.label} did not apply`,
          idempotencyKey: `dino-care-refund:${row.id}`, referenceType: 'dino_care_request', referenceId: row.id,
          metadata: { service: row.service, late: true },
        });
      }
      done('failed', outcome.message || `${svc.label} did not apply.`, row.cost > 0);
      refunded += 1;
    }
  }
  return { checked: rows.length, confirmed, refunded };
}

function startUnknownReconciler() {
  const timer = setInterval(() => {
    reconcileUnknown().catch((error) => console.warn('[dino-care-reconcile]', error.message));
  }, 30_000);
  timer.unref?.();
  return timer;
}

module.exports = { SERVICES, COOLDOWN_STATUSES, config, state, request, reconcileUnknown, startUnknownReconciler, _test: { db } };

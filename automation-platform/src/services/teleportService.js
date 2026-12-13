'use strict';

// Group teleport: a signed-in player pays Valley Coin to move their live
// dinosaur next to a member of their website group. The website owns groups,
// so it checks that both players share a group before calling this service.
// This service charges the coins, sends teleport_to through CommandBridge and
// refunds when the game refuses or the command never reaches it.
//
// Off unless TELEPORT_ENABLED=true.

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const adminActions = require('./adminActionsService');
const economy = require('./economyStore');
const audit = require('./auditService');

const dbPath = process.env.AUTOMATION_DB_PATH || path.join(__dirname, '..', '..', 'data', 'automation.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS teleport_requests (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    target_steam_id TEXT NOT NULL,
    group_id TEXT,
    cost INTEGER NOT NULL,
    status TEXT NOT NULL,
    refunded INTEGER NOT NULL DEFAULT 0,
    message TEXT,
    requested_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_teleport_steam
    ON teleport_requests(steam_id, requested_at DESC);
`);

// Timed-out requests remember their game command so a later answer can settle
// them: a refusal (or a command that expired before reaching the game) refunds.
for (const [column, type] of [['command_id', 'TEXT'], ['pay_with', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(teleport_requests)').all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE teleport_requests ADD COLUMN ${column} ${type}`);
  }
}

const PENDING_STALE_MS = 60 * 1000;

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function integer(value, fallback, { min = 0, max = 1000000 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.TELEPORT_ENABLED),
    cost: integer(env.TELEPORT_COST_COINS, 250, { min: 0, max: 100000 }),
  };
}

function validateSteamId(value, label = 'Steam ID') {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) {
    const error = new Error(`A valid 17-digit ${label} is required`);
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
    targetSteamId: row.target_steam_id,
    cost: Number(row.cost),
    status: row.status,
    refunded: Boolean(row.refunded),
    message: row.message || null,
    requestedAt: row.requested_at,
    completedAt: row.completed_at || null,
  };
}

function latestRow(steamId) {
  return db.prepare(`
    SELECT * FROM teleport_requests WHERE steam_id = ? ORDER BY requested_at DESC LIMIT 1
  `).get(steamId) || null;
}

function pendingRow(steamId, nowMs) {
  const row = db.prepare(`
    SELECT * FROM teleport_requests
    WHERE steam_id = ? AND status = 'pending'
    ORDER BY requested_at DESC LIMIT 1
  `).get(steamId);
  if (!row) return null;
  return nowMs - Date.parse(row.requested_at) < PENDING_STALE_MS ? row : null;
}

function balanceOf(steamId) {
  try {
    return Number(economy.getWallet(steamId, { limit: 1 })?.balance ?? 0);
  } catch {
    return 0;
  }
}

function pointsOption(steamId, env) {
  try {
    const points = require('./valleyPointsService');
    const pc = points.config(env);
    if (!pc.enabled || pc.teleportCost <= 0) return null;
    return { cost: pc.teleportCost, balance: points.balance(steamId) };
  } catch {
    return null;
  }
}

function state(steamIdInput, { now = Date.now(), env = process.env, supporterTier = null } = {}) {
  const steamId = validateSteamId(steamIdInput);
  const base = config(env);
  // Supporter perk: a cheaper Valley Coin teleport (Valley Points cost unchanged).
  const perk = require('./supporterPerksService').price(base.cost, supporterTier, env);
  const cfg = { ...base, cost: perk.price };
  const balance = balanceOf(steamId);
  const inFlight = Boolean(pendingRow(steamId, now));
  const points = pointsOption(steamId, env);
  let reason = null;
  if (!cfg.enabled) reason = 'disabled';
  else if (inFlight) reason = 'in_flight';
  else if (balance < cfg.cost && !(points && points.balance >= points.cost)) reason = 'insufficient_funds';
  return {
    enabled: cfg.enabled,
    cost: cfg.cost,
    baseCost: perk.base,
    supporterDiscountPercent: perk.percent,
    points,
    balance,
    inFlight,
    eligible: reason === null,
    reason,
    latest: publicRow(latestRow(steamId)),
  };
}

const REFUSALS = {
  disabled: [403, 'TELEPORT_DISABLED', 'Teleport is not available right now.'],
  in_flight: [409, 'TELEPORT_IN_FLIGHT', 'Your last teleport is still being processed.'],
  insufficient_funds: [402, 'TELEPORT_INSUFFICIENT_FUNDS', 'You do not have enough Valley Coin to teleport.'],
};

async function request(steamIdInput, targetSteamIdInput, {
  groupId = null,
  payWith = 'coins',
  supporterTier = null,
  now = Date.now(),
  env = process.env,
  runCommand = adminActions.teleportPlayer,
} = {}) {
  const steamId = validateSteamId(steamIdInput);
  const targetSteamId = validateSteamId(targetSteamIdInput, 'target Steam ID');
  if (steamId === targetSteamId) {
    throw serviceError(400, 'TELEPORT_SELF', 'You cannot teleport to yourself.');
  }
  const current = state(steamId, { now, env, supporterTier });
  const usePoints = payWith === 'points';
  if (usePoints && !current.points) {
    throw serviceError(403, 'TELEPORT_POINTS_UNAVAILABLE', 'Teleporting with Valley Points is not available right now.');
  }
  if (current.reason === 'disabled' || current.reason === 'in_flight') {
    const [status, code, message] = REFUSALS[current.reason];
    throw serviceError(status, code, message, { state: current });
  }
  const enough = usePoints ? current.points.balance >= current.points.cost : current.balance >= current.cost;
  if (!enough) {
    throw serviceError(402, usePoints ? 'TELEPORT_INSUFFICIENT_POINTS' : 'TELEPORT_INSUFFICIENT_FUNDS',
      usePoints ? 'You do not have enough Valley Points to teleport.' : 'You do not have enough Valley Coin to teleport.', { state: current });
  }

  const id = randomUUID();
  const cost = usePoints ? current.points.cost : current.cost;
  const requestedAt = new Date(now).toISOString();
  db.prepare(`
    INSERT INTO teleport_requests (id, steam_id, target_steam_id, group_id, cost, status, requested_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)
  `).run(id, steamId, targetSteamId, groupId == null ? null : String(groupId), cost, requestedAt);

  const finish = (status, message, refunded = false) => {
    db.prepare(`
      UPDATE teleport_requests SET status = ?, message = ?, refunded = ?, completed_at = ? WHERE id = ?
    `).run(status, message ? String(message).slice(0, 300) : null, refunded ? 1 : 0, new Date().toISOString(), id);
  };

  if (cost > 0 && usePoints) {
    try {
      require('./valleyPointsService').spend(steamId, cost, {
        kind: 'spend_teleport', reason: 'Teleport to group member', key: `teleport:${id}`, referenceId: id, env,
      });
    } catch (error) {
      finish('refused', error.message);
      throw error.status ? error : serviceError(402, 'TELEPORT_INSUFFICIENT_POINTS', error.message, { requestId: id });
    }
  } else if (cost > 0) {
    try {
      economy.applyWalletTransaction({
        steamId,
        amount: -cost,
        kind: 'teleport',
        reason: 'Teleport to group member',
        idempotencyKey: `teleport:${id}`,
        referenceType: 'teleport_request',
        referenceId: id,
        metadata: { targetSteamId, groupId: groupId == null ? null : String(groupId) },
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

  const refund = () => {
    if (cost <= 0) return false;
    if (usePoints) {
      require('./valleyPointsService').refundSpend(steamId, cost, { key: `teleport:${id}`, reason: 'Teleport refund: the game did not move your dinosaur' });
      return true;
    }
    economy.applyWalletTransaction({
      steamId,
      amount: cost,
      kind: 'teleport_refund',
      reason: 'Teleport refund: the game did not move your dinosaur',
      idempotencyKey: `teleport-refund:${id}`,
      referenceType: 'teleport_request',
      referenceId: id,
      metadata: { targetSteamId },
    });
    return true;
  };

  try {
    const result = await audit.run(
      'player_action',
      'teleport_to',
      { steamId, targetSteamId, groupId, requestId: id, cost },
      () => runCommand({ steamId, targetSteamId }),
      (value) => ({
        confirmed: value?.outcome?.state === 'confirmed',
        message: value?.outcome?.message || null,
      })
    );
    const message = result?.outcome?.message || 'Teleported to your group member.';
    finish('confirmed', message);
    return {
      ok: true,
      request: { id, status: 'confirmed', cost, message, requestedAt },
      state: state(steamId, { env }),
    };
  } catch (error) {
    if (error.code === 'ADMIN_ACTION_COMMAND_TIMEOUT') {
      // The game may still move the dinosaur, so the coins are not refunded
      // automatically. Staff can see the request and refund it if it never ran.
      finish('unknown', 'The game server did not confirm in time. It may still apply.');
      if (error.requestId) {
        db.prepare('UPDATE teleport_requests SET command_id = ?, pay_with = ? WHERE id = ?')
          .run(String(error.requestId), usePoints ? 'points' : 'coins', id);
      }
      throw serviceError(504, 'TELEPORT_TIMEOUT',
        'The game server did not confirm in time. Check in-game before trying again; contact staff if you were charged but not moved.',
        { requestId: id });
    }
    // The mod refused (offline, no live dinosaur, no clear spot) or the bridge
    // was unavailable, so the dinosaur did not move: refund the coins.
    let refunded = false;
    try {
      refunded = refund();
    } catch (refundError) {
      finish('failed', `${error.message} (refund failed: ${refundError.message})`);
      throw serviceError(500, 'TELEPORT_REFUND_FAILED',
        'Teleport failed and the refund could not be applied. Contact staff with this request ID.',
        { requestId: id });
    }
    finish('failed', error.message, refunded);
    throw serviceError(409, 'TELEPORT_FAILED', error.message || 'Teleport failed.',
      { requestId: id, refunded });
  }
}

// Settles timed-out teleports once the game answers. Refunds use the same
// idempotency keys as an immediate refund, so they can never pay twice.
async function reconcileUnknown({ readOutcome = (command) => require('./commandBridgeService').readOutcome(command), maxAgeMs = 24 * 60 * 60 * 1000 } = {}) {
  const since = new Date(Date.now() - maxAgeMs).toISOString();
  const rows = db.prepare(`SELECT * FROM teleport_requests
    WHERE status = 'unknown' AND command_id IS NOT NULL AND requested_at >= ? LIMIT 100`).all(since);
  let confirmed = 0;
  let refunded = 0;
  for (const row of rows) {
    let outcome = null;
    try { outcome = await readOutcome({ id: row.command_id, steam: row.steam_id, verb: 'teleport_to' }); } catch { outcome = null; }
    const done = (status, message, wasRefunded = false) => db.prepare(`UPDATE teleport_requests
      SET status = ?, message = ?, refunded = ?, completed_at = ? WHERE id = ? AND status = 'unknown'`)
      .run(status, String(message || '').slice(0, 300) || null, wasRefunded ? 1 : 0, new Date().toISOString(), row.id);
    if (outcome?.state === 'confirmed') {
      done('confirmed', outcome.message || 'Teleported (confirmed late).');
      confirmed += 1;
    } else if (outcome?.state === 'failed') {
      if (row.cost > 0) {
        if (row.pay_with === 'points') {
          require('./valleyPointsService').refundSpend(row.steam_id, row.cost, { key: `teleport:${row.id}`, reason: 'Teleport refund: the game did not move your dinosaur' });
        } else {
          economy.applyWalletTransaction({
            steamId: row.steam_id, amount: row.cost, kind: 'teleport_refund',
            reason: 'Teleport refund: the game did not move your dinosaur',
            idempotencyKey: `teleport-refund:${row.id}`, referenceType: 'teleport_request', referenceId: row.id,
            metadata: { targetSteamId: row.target_steam_id, late: true },
          });
        }
      }
      done('failed', outcome.message || 'The game did not move your dinosaur.', row.cost > 0);
      refunded += 1;
    }
  }
  return { checked: rows.length, confirmed, refunded };
}

function startUnknownReconciler() {
  const timer = setInterval(() => {
    reconcileUnknown().catch((error) => console.warn('[teleport-reconcile]', error.message));
  }, 30_000);
  timer.unref?.();
  return timer;
}

module.exports = {
  config,
  state,
  request,
  reconcileUnknown,
  startUnknownReconciler,
  _test: { db },
};

'use strict';

// Valley Points: a second currency earned by playing on the server. Points
// cannot be bought. They are spent on Arcade crates, skins and teleports, or
// converted one way into Valley Coin at a set rate with a daily cap.
//
// Earning: VALLEY_POINTS_PER_HOUR of continuous online time (from the
// playtime sampler) and VALLEY_POINTS_PER_KILL for each recorded PvP kill
// (from the combat feed).
//
// Off unless VALLEY_POINTS_ENABLED=true.

const { randomUUID } = require('node:crypto');
const store = require('./economyStore');

const db = store.db;

db.exec(`
  CREATE TABLE IF NOT EXISTS points_wallets (
    steam_id TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
    earned_total INTEGER NOT NULL DEFAULT 0,
    playtime_ms INTEGER NOT NULL DEFAULT 0,
    last_kill_event_id TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS points_ledger (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    reference_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_points_ledger_steam ON points_ledger(steam_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS points_conversions (
    steam_id TEXT NOT NULL,
    day TEXT NOT NULL,
    points INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (steam_id, day)
  );
`);

const FAMILIES = ['valley', 'alpha', 'prime', 'event'];

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function integer(value, fallback, { min = 0, max = 10000000 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.VALLEY_POINTS_ENABLED),
    perHour: integer(env.VALLEY_POINTS_PER_HOUR, 12, { max: 10000 }),
    perKill: integer(env.VALLEY_POINTS_PER_KILL, 5, { max: 10000 }),
    coinsPerPoint: integer(env.VALLEY_POINTS_TO_COIN_RATE, 5, { min: 1, max: 10000 }),
    convertDailyMax: integer(env.VALLEY_POINTS_CONVERT_DAILY_MAX, 500, { min: 0 }),
    cratePrices: {
      valley: integer(env.VALLEY_POINTS_CRATE_VALLEY, 150),
      alpha: integer(env.VALLEY_POINTS_CRATE_ALPHA, 500),
      prime: integer(env.VALLEY_POINTS_CRATE_PRIME, 0),
      event: integer(env.VALLEY_POINTS_CRATE_EVENT, 0),
    },
    // A skin's points price is its Valley Coin price divided by this.
    skinCoinsPerPoint: integer(env.VALLEY_POINTS_SKIN_COINS_PER_POINT, 10, { min: 1, max: 10000 }),
    teleportCost: integer(env.VALLEY_POINTS_TELEPORT_COST, 25, { max: 100000 }),
  };
}

function fail(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code, ...extra };
  return error;
}

function validateSteamId(value) {
  const id = String(value || '').trim();
  if (!/^\d{17}$/.test(id)) throw fail(400, 'INVALID_STEAM_ID', 'A valid 17-digit Steam ID is required');
  return id;
}

function validateKey(value) {
  const key = String(value || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) throw fail(400, 'INVALID_KEY', 'A request key is required');
  return key;
}

function assertEnabled(env) {
  if (!config(env).enabled) throw fail(403, 'POINTS_DISABLED', 'Valley Points are not available right now.');
}

function brisbaneDay(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function ensure(steamId) {
  db.prepare('INSERT OR IGNORE INTO points_wallets (steam_id) VALUES (?)').run(steamId);
  return db.prepare('SELECT * FROM points_wallets WHERE steam_id = ?').get(steamId);
}

// A points change inside an open transaction. Returns false for a repeat.
function pointsDelta({ steamId, amount, kind, reason, key, referenceId = null }) {
  if (db.prepare('SELECT 1 FROM points_ledger WHERE idempotency_key = ?').get(key)) return false;
  const wallet = ensure(steamId);
  const next = Number(wallet.balance) + amount;
  if (next < 0) throw fail(402, 'INSUFFICIENT_POINTS', 'You do not have enough Valley Points.');
  db.prepare(`
    UPDATE points_wallets SET balance = ?, earned_total = earned_total + ?, updated_at = datetime('now') WHERE steam_id = ?
  `).run(next, amount > 0 && kind.startsWith('earn') ? amount : 0, steamId);
  db.prepare(`
    INSERT INTO points_ledger (id, steam_id, amount, kind, reason, idempotency_key, reference_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), steamId, amount, kind, reason, key, referenceId);
  return true;
}

function balance(steamId) {
  return Number(ensure(steamId).balance);
}

function state(steamIdInput = null, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  const steamId = steamIdInput ? validateSteamId(steamIdInput) : null;
  const wallet = steamId ? ensure(steamId) : null;
  const convertedToday = steamId
    ? Number(db.prepare('SELECT points FROM points_conversions WHERE steam_id = ? AND day = ?').get(steamId, brisbaneDay(now))?.points || 0)
    : 0;
  return {
    enabled: cfg.enabled,
    balance: wallet ? Number(wallet.balance) : null,
    earnedTotal: wallet ? Number(wallet.earned_total) : null,
    earning: { perHour: cfg.perHour, perKill: cfg.perKill },
    convert: {
      coinsPerPoint: cfg.coinsPerPoint,
      dailyMaxPoints: cfg.convertDailyMax,
      convertedToday,
      remainingToday: Math.max(0, cfg.convertDailyMax - convertedToday),
    },
    cratePrices: Object.fromEntries(Object.entries(cfg.cratePrices).filter(([, price]) => price > 0)),
    skinCoinsPerPoint: cfg.skinCoinsPerPoint,
    teleportCost: cfg.teleportCost,
    history: steamId ? db.prepare(`
      SELECT amount, kind, reason, created_at AS createdAt FROM points_ledger
      WHERE steam_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 25
    `).all(steamId) : [],
  };
}

// ---------- earning ----------

function recordPlaytime(steamIdInput, elapsedMs, { env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || cfg.perHour <= 0) return { skipped: true };
  const steamId = validateSteamId(steamIdInput);
  const add = Math.max(0, Math.min(15 * 60 * 1000, Math.floor(Number(elapsedMs) || 0)));
  if (!add) return { skipped: false, awarded: 0 };
  const msPerPoint = Math.floor(3600 * 1000 / cfg.perHour);
  return atomic(() => {
    const wallet = ensure(steamId);
    const before = Number(wallet.playtime_ms);
    const after = before + add;
    const awarded = Math.floor(after / msPerPoint) - Math.floor(before / msPerPoint);
    db.prepare('UPDATE points_wallets SET playtime_ms = ? WHERE steam_id = ?').run(after, steamId);
    if (awarded > 0) {
      pointsDelta({
        steamId, amount: awarded, kind: 'earn_playtime', reason: 'Online playtime',
        key: `points-play:${steamId}:${Math.floor(after / msPerPoint)}`,
      });
    }
    return { skipped: false, awarded };
  });
}

function recordKill(event, { env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || cfg.perKill <= 0 || !event) return { skipped: true };
  const killer = String(event.killer_steam_id || event.killerSteamId || '');
  const victim = String(event.victim_steam_id || event.victimSteamId || '');
  const eventId = String(event.id || '');
  if (!/^\d{17}$/.test(killer) || killer === victim || !eventId) return { skipped: true };
  return atomic(() => {
    const added = pointsDelta({
      steamId: killer, amount: cfg.perKill, kind: 'earn_kill', reason: 'Recorded PvP kill',
      key: `points-kill:${eventId}`, referenceId: eventId,
    });
    return { skipped: !added, awarded: added ? cfg.perKill : 0 };
  });
}

// ---------- spending ----------

// Take points for something that happens outside this database transaction
// (a crate from the Arcade, a teleport). Refund with refundSpend if it fails.
function spend(steamIdInput, amount, { kind, reason, key, referenceId = null, env = process.env }) {
  assertEnabled(env);
  const steamId = validateSteamId(steamIdInput);
  const value = integer(amount, -1);
  if (value <= 0) throw fail(400, 'INVALID_AMOUNT', 'Nothing to pay.');
  return atomic(() => pointsDelta({ steamId, amount: -value, kind, reason, key, referenceId }));
}

function refundSpend(steamIdInput, amount, { key, reason }) {
  const steamId = validateSteamId(steamIdInput);
  return atomic(() => pointsDelta({ steamId, amount: Math.abs(Number(amount)), kind: 'refund', reason, key: `refund:${key}` }));
}

function buyCrate(steamIdInput, family, idempotencyKey, { now = Date.now(), env = process.env } = {}) {
  assertEnabled(env);
  const cfg = config(env);
  const steamId = validateSteamId(steamIdInput);
  const key = validateKey(idempotencyKey);
  if (!FAMILIES.includes(family) || !cfg.cratePrices[family]) {
    throw fail(400, 'CRATE_NOT_FOR_SALE', 'That crate cannot be bought with Valley Points.');
  }
  const price = cfg.cratePrices[family];
  const rewards = require('./arcadeRewards');
  const spendKey = `points-crate:${key}`;
  const charged = spend(steamId, price, { kind: 'spend_crate', reason: `${family} crate`, key: spendKey, env });
  try {
    const crate = rewards.earn(steamId, `points:${key}`, family, 'points', now);
    return { duplicate: !charged, crateId: crate.crateId, family, price, balance: balance(steamId) };
  } catch (error) {
    if (charged) refundSpend(steamId, price, { key: spendKey, reason: 'Crate could not be delivered' });
    if (/disabled|paused/i.test(error.message)) throw fail(403, 'ARCADE_CLOSED', 'The Arcade is closed right now, so crates are unavailable.');
    throw fail(400, 'CRATE_REFUSED', error.message);
  }
}

function skinPointsPrice(preset, cfg) {
  return Math.max(1, Math.ceil(Number(preset.price || 0) / cfg.skinCoinsPerPoint));
}

// Unlock a store skin with points. The points and the unlock commit together.
function buySkin(steamIdInput, presetId, idempotencyKey, { env = process.env } = {}) {
  assertEnabled(env);
  const cfg = config(env);
  const steamId = validateSteamId(steamIdInput);
  const key = validateKey(idempotencyKey);
  const preset = store.getSkinPreset(presetId);
  if (!preset || !preset.active || !preset.published || preset.exclusive || preset.isPremium || !(Number(preset.price) > 0)) {
    throw fail(404, 'SKIN_NOT_FOR_POINTS', 'That skin cannot be bought with Valley Points.');
  }
  const price = skinPointsPrice(preset, cfg);
  return atomic(() => {
    if (store.hasSkinUnlock(steamId, preset.id) || preset.owner_steam_id === steamId) {
      return { duplicate: true, presetId: preset.id, price: 0, balance: balance(steamId) };
    }
    store.ensureWallet(steamId);
    pointsDelta({ steamId, amount: -price, kind: 'spend_skin', reason: `Skin: ${preset.name}`, key: `points-skin:${key}`, referenceId: preset.id });
    db.prepare(`
      INSERT INTO economy_skin_unlocks (steam_id, preset_id, purchase_price, idempotency_key) VALUES (?, ?, 0, ?)
    `).run(steamId, preset.id, `points-skin:${key}`);
    return { duplicate: false, presetId: preset.id, price, balance: balance(steamId) };
  });
}

// One way only: points become Valley Coin; Valley Coin never becomes points.
function convert(steamIdInput, points, idempotencyKey, { now = Date.now(), env = process.env } = {}) {
  assertEnabled(env);
  const cfg = config(env);
  const steamId = validateSteamId(steamIdInput);
  const key = validateKey(idempotencyKey);
  const value = Number(points);
  if (!Number.isSafeInteger(value) || value <= 0) throw fail(400, 'INVALID_AMOUNT', 'Convert a whole number of points.');
  const day = brisbaneDay(now);
  return atomic(() => {
    if (db.prepare('SELECT 1 FROM points_ledger WHERE idempotency_key = ?').get(`points-convert:${key}`)) {
      return { duplicate: true, balance: balance(steamId), coinBalance: Number(store.getWallet(steamId, { limit: 1 }).balance || 0) };
    }
    const done = Number(db.prepare('SELECT points FROM points_conversions WHERE steam_id = ? AND day = ?').get(steamId, day)?.points || 0);
    if (done + value > cfg.convertDailyMax) {
      throw fail(429, 'CONVERT_DAILY_LIMIT', `You can convert up to ${cfg.convertDailyMax} points a day (${Math.max(0, cfg.convertDailyMax - done)} left today).`);
    }
    const coins = value * cfg.coinsPerPoint;
    pointsDelta({ steamId, amount: -value, kind: 'spend_convert', reason: `Converted to ${coins} Valley Coin`, key: `points-convert:${key}` });
    store.ensureWallet(steamId);
    const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
    db.prepare("UPDATE economy_wallets SET balance = ?, updated_at = datetime('now') WHERE steam_id = ?").run(Number(wallet.balance) + coins, steamId);
    db.prepare(`
      INSERT INTO economy_wallet_ledger (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
      VALUES (?, ?, ?, 'points_conversion', ?, ?, 'valley_points', ?, ?)
    `).run(randomUUID(), steamId, coins, `Converted ${value} Valley Points`, `points-convert:${key}`, key, JSON.stringify({ points: value, rate: cfg.coinsPerPoint }));
    db.prepare(`
      INSERT INTO points_conversions (steam_id, day, points) VALUES (?, ?, ?)
      ON CONFLICT(steam_id, day) DO UPDATE SET points = points + excluded.points
    `).run(steamId, day, value);
    return { duplicate: false, points: value, coins, balance: balance(steamId), coinBalance: Number(wallet.balance) + coins };
  });
}

module.exports = {
  config, state, balance, recordPlaytime, recordKill, spend, refundSpend,
  buyCrate, buySkin, convert, skinPointsPrice, _test: { db },
};

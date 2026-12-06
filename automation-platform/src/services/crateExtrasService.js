'use strict';

// More ways to get Arcade crates, each behind its own switch:
// - Crate shop (CRATE_SHOP_ENABLED): buy a crate with Valley Coin at a set
//   price per family, up to CRATE_DAILY_PURCHASE_LIMIT a day (Brisbane day).
// - Supporter crates (CRATE_SUPPORTER_ENABLED): one free crate per calendar
//   month (Brisbane) while a supporter; the family depends on the tier.
// - Earned in-game (CRATE_EARN_ENABLED): a crate for every CRATE_PLAYTIME_HOURS
//   of online playtime and every CRATE_KILLS_PER_CRATE recorded PvP kills.
// Crates themselves, odds and opening stay in arcadeRewards.

const store = require('./economyStore');
const rewards = require('./arcadeRewards');

const db = store.db;
rewards.schema();

db.exec(`
  CREATE TABLE IF NOT EXISTS crate_shop_purchases (
    steam_id TEXT NOT NULL,
    day TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (steam_id, day)
  );
  CREATE TABLE IF NOT EXISTS crate_earn_progress (
    steam_id TEXT PRIMARY KEY,
    playtime_ms INTEGER NOT NULL DEFAULT 0,
    playtime_crates INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0,
    kill_crates INTEGER NOT NULL DEFAULT 0,
    last_kill_event_id TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const TIER_FAMILY = Object.freeze({ supporter: 'valley', guardian: 'alpha', legend: 'prime' });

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
    shopEnabled: flag(env.CRATE_SHOP_ENABLED),
    prices: {
      valley: integer(env.CRATE_PRICE_VALLEY, 1500),
      alpha: integer(env.CRATE_PRICE_ALPHA, 5000),
      prime: integer(env.CRATE_PRICE_PRIME, 15000),
      event: integer(env.CRATE_PRICE_EVENT, 0),
    },
    dailyLimit: integer(env.CRATE_DAILY_PURCHASE_LIMIT, 5, { min: 1, max: 100 }),
    supporterEnabled: flag(env.CRATE_SUPPORTER_ENABLED),
    earnEnabled: flag(env.CRATE_EARN_ENABLED),
    playtimeHours: integer(env.CRATE_PLAYTIME_HOURS, 3, { min: 1, max: 100 }),
    killsPerCrate: integer(env.CRATE_KILLS_PER_CRATE, 10, { min: 1, max: 1000 }),
    earnFamily: rewards.families.includes(env.CRATE_EARN_FAMILY) ? env.CRATE_EARN_FAMILY : 'valley',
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

function brisbaneParts(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, month: `${parts.year}-${parts.month}` };
}

function normalizeTier(value) {
  const key = String(value || '').trim().toLowerCase();
  const aliases = { member: 'supporter', elite: 'guardian', supporter: 'supporter', guardian: 'guardian', legend: 'legend' };
  return aliases[key] || null;
}

// Arcade errors are plain Errors; give the website a clear status.
function arcadeError(error) {
  if (error.status) return error;
  if (error.code === 'INSUFFICIENT_FUNDS') return fail(402, 'INSUFFICIENT_FUNDS', 'You do not have enough Valley Coin for that crate.');
  if (/disabled|paused/i.test(error.message)) return fail(403, 'ARCADE_CLOSED', 'The Arcade is closed right now, so crates are unavailable.');
  return fail(400, 'CRATE_REFUSED', error.message);
}

function state(steamIdInput = null, { tier = null, now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  const steamId = steamIdInput ? validateSteamId(steamIdInput) : null;
  const { day, month } = brisbaneParts(now);
  const bought = steamId ? Number(db.prepare('SELECT count FROM crate_shop_purchases WHERE steam_id = ? AND day = ?').get(steamId, day)?.count || 0) : 0;
  const progress = steamId ? db.prepare('SELECT * FROM crate_earn_progress WHERE steam_id = ?').get(steamId) : null;
  const supporterTier = normalizeTier(tier);
  const supporterClaimed = steamId ? Boolean(db.prepare(
    'SELECT 1 FROM arcade_reward_receipts WHERE steam_id = ? AND request_key = ?'
  ).get(steamId, `earn:supporter:${month}`)) : false;
  const playMs = cfg.playtimeHours * 3600 * 1000;
  return {
    shop: {
      enabled: cfg.shopEnabled,
      prices: Object.fromEntries(Object.entries(cfg.prices).filter(([, price]) => price > 0)),
      dailyLimit: cfg.dailyLimit,
      boughtToday: bought,
    },
    supporter: {
      enabled: cfg.supporterEnabled,
      tier: supporterTier,
      family: supporterTier ? TIER_FAMILY[supporterTier] : null,
      month,
      claimed: supporterClaimed,
      familiesByTier: TIER_FAMILY,
    },
    earn: {
      enabled: cfg.earnEnabled,
      family: cfg.earnFamily,
      playtimeHours: cfg.playtimeHours,
      killsPerCrate: cfg.killsPerCrate,
      playtimeProgressMinutes: progress ? Math.floor(Number(progress.playtime_ms) % playMs / 60000) : 0,
      killProgress: progress ? Number(progress.kills) % cfg.killsPerCrate : 0,
      earnedFromPlaytime: progress ? Number(progress.playtime_crates) : 0,
      earnedFromKills: progress ? Number(progress.kill_crates) : 0,
    },
  };
}

function buy(steamIdInput, family, idempotencyKey, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.shopEnabled) throw fail(403, 'CRATE_SHOP_DISABLED', 'The crate shop is not open right now.');
  const steamId = validateSteamId(steamIdInput);
  const price = cfg.prices[family];
  if (!price) throw fail(400, 'CRATE_NOT_FOR_SALE', 'That crate is not for sale.');
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,100}$/.test(key)) throw fail(400, 'INVALID_KEY', 'A request key is required');
  const { day } = brisbaneParts(now);
  const bought = Number(db.prepare('SELECT count FROM crate_shop_purchases WHERE steam_id = ? AND day = ?').get(steamId, day)?.count || 0);
  const repeat = db.prepare('SELECT 1 FROM arcade_reward_receipts WHERE steam_id = ? AND request_key = ?').get(steamId, `buy:${key}`);
  if (!repeat && bought >= cfg.dailyLimit) {
    throw fail(429, 'CRATE_DAILY_LIMIT', `You can buy up to ${cfg.dailyLimit} crates a day.`);
  }
  let result;
  try {
    result = rewards.purchase(steamId, key, family, price, now);
  } catch (error) {
    throw arcadeError(error);
  }
  if (!result.duplicate) {
    db.prepare(`
      INSERT INTO crate_shop_purchases (steam_id, day, count) VALUES (?, ?, 1)
      ON CONFLICT(steam_id, day) DO UPDATE SET count = count + 1
    `).run(steamId, day);
  }
  return { ...result, balance: Number(store.getWallet(steamId, { limit: 1 }).balance || 0) };
}

// The website decides the tier from the player's active paid membership.
function claimSupporter(steamIdInput, tier, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.supporterEnabled) throw fail(403, 'SUPPORTER_CRATES_DISABLED', 'Supporter crates are not available right now.');
  const steamId = validateSteamId(steamIdInput);
  const canonical = normalizeTier(tier);
  if (!canonical) throw fail(403, 'NOT_A_SUPPORTER', 'Supporter crates are for active supporters.');
  const { month } = brisbaneParts(now);
  try {
    return rewards.earn(steamId, `supporter:${month}`, TIER_FAMILY[canonical], 'supporter', now);
  } catch (error) {
    throw arcadeError(error);
  }
}

function progressRow(steamId) {
  db.prepare('INSERT OR IGNORE INTO crate_earn_progress (steam_id) VALUES (?)').run(steamId);
  return db.prepare('SELECT * FROM crate_earn_progress WHERE steam_id = ?').get(steamId);
}

function tryEarn(steamId, key, family, source, now) {
  try {
    return rewards.earn(steamId, key, family, source, now);
  } catch (error) {
    // The Arcade may be closed; the counter keeps the progress for later.
    console.warn('[crate-earn]', error.message);
    return null;
  }
}

// Called with continuous online time observed by the playtime sampler.
function recordPlaytime(steamIdInput, elapsedMs, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.earnEnabled) return { skipped: true };
  const steamId = validateSteamId(steamIdInput);
  const add = Math.max(0, Math.min(15 * 60 * 1000, Math.floor(Number(elapsedMs) || 0)));
  if (!add) return { skipped: false, crates: [] };
  const row = progressRow(steamId);
  const total = Number(row.playtime_ms) + add;
  const due = Math.floor(total / (cfg.playtimeHours * 3600 * 1000));
  const crates = [];
  let awarded = Number(row.playtime_crates);
  while (awarded < due) {
    const sequence = awarded + 1;
    const earned = tryEarn(steamId, `playtime:${sequence}`, cfg.earnFamily, 'playtime', now);
    if (!earned) break;
    crates.push(earned.crateId);
    awarded = sequence;
  }
  db.prepare(`
    UPDATE crate_earn_progress SET playtime_ms = ?, playtime_crates = ?, updated_at = datetime('now') WHERE steam_id = ?
  `).run(total, awarded, steamId);
  return { skipped: false, crates };
}

// Called for every newly recorded combat event.
function recordKill(event, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.earnEnabled || !event) return { skipped: true };
  const killer = String(event.killer_steam_id || event.killerSteamId || '');
  const victim = String(event.victim_steam_id || event.victimSteamId || '');
  const eventId = String(event.id || '');
  if (!/^\d{17}$/.test(killer) || killer === victim || !eventId) return { skipped: true };
  const row = progressRow(killer);
  if (row.last_kill_event_id === eventId) return { skipped: true };
  const kills = Number(row.kills) + 1;
  const due = Math.floor(kills / cfg.killsPerCrate);
  let awarded = Number(row.kill_crates);
  const crates = [];
  while (awarded < due) {
    const sequence = awarded + 1;
    const earned = tryEarn(killer, `kills:${sequence}`, cfg.earnFamily, 'kills', now);
    if (!earned) break;
    crates.push(earned.crateId);
    awarded = sequence;
  }
  db.prepare(`
    UPDATE crate_earn_progress SET kills = ?, kill_crates = ?, last_kill_event_id = ?, updated_at = datetime('now')
    WHERE steam_id = ?
  `).run(kills, awarded, eventId, killer);
  return { skipped: false, crates };
}

module.exports = { config, state, buy, claimSupporter, recordPlaytime, recordKill, _test: { brisbaneParts } };

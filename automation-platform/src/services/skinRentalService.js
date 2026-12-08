'use strict';

// Skin rentals (roadmap #49). SKIN_RENTALS_ENABLED=1.
//
// Rent a published premium skin for SKIN_RENTAL_DAYS (default 7) days for
// SKIN_RENTAL_PRICE (default 5,000) Valley Coin. A rental is an ordinary skin
// unlock (so wearing it works everywhere a bought skin does) whose
// idempotency key starts "rental:", plus a row here with the end time. When
// the time is up the unlock is removed; a dinosaur already wearing the colours
// keeps them until it is reskinned. Claiming the same skin as a supporter
// during a rental turns the rental into a permanent unlock.
const { randomUUID } = require('node:crypto');
const store = require('./economyStore');

const db = store.db;
db.exec(`
  CREATE TABLE IF NOT EXISTS economy_skin_rentals (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    preset_id TEXT NOT NULL,
    skin_id TEXT NOT NULL,
    price INTEGER NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ended_at INTEGER,
    end_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_skin_rentals_active ON economy_skin_rentals (ended_at, expires_at);
  CREATE INDEX IF NOT EXISTS idx_skin_rentals_owner ON economy_skin_rentals (steam_id, started_at DESC);
`);

function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.SKIN_RENTALS_ENABLED === '1',
    price: Math.round(num(env.SKIN_RENTAL_PRICE, 5000, 1, 1000000)),
    days: num(env.SKIN_RENTAL_DAYS, 7, 1, 60),
  };
}
function fail(message, code, status = 400) { throw Object.assign(new Error(message), { code, status }); }

function expire(now = Date.now()) {
  const due = db.prepare('SELECT * FROM economy_skin_rentals WHERE ended_at IS NULL AND expires_at <= ?').all(now);
  for (const r of due) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM economy_skin_unlocks WHERE steam_id = ? AND preset_id = ? AND idempotency_key = ?').run(r.steam_id, r.preset_id, `rental:${r.id}`);
      db.prepare("UPDATE economy_skin_rentals SET ended_at = ?, end_reason = 'expired' WHERE id = ?").run(now, r.id);
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }
  return due.length;
}

function activeRental(steamId, presetId) {
  return db.prepare('SELECT * FROM economy_skin_rentals WHERE steam_id = ? AND preset_id = ? AND ended_at IS NULL').get(steamId, presetId) || null;
}

// Inside a caller's transaction: if the player's unlock of this skin is a
// rental, make it permanent under newKey. Returns true when it did.
function convertIfRented(steamId, presetId, newKey) {
  const r = activeRental(steamId, presetId);
  if (!r) return false;
  db.prepare('UPDATE economy_skin_unlocks SET idempotency_key = ? WHERE steam_id = ? AND preset_id = ? AND idempotency_key = ?').run(newKey, steamId, presetId, `rental:${r.id}`);
  db.prepare("UPDATE economy_skin_rentals SET ended_at = ?, end_reason = 'converted' WHERE id = ?").run(Date.now(), r.id);
  return true;
}

function publishedPremium() {
  require('./premiumSkinService'); // creates the premium catalogue table
  return db.prepare(`SELECT c.id AS skin_id, c.preset_id FROM economy_membership_skin_catalog c
    WHERE c.state = 'published' AND c.verified_at IS NOT NULL ORDER BY c.created_at DESC`).all()
    .map((row) => ({ ...row, preset: store.getSkinPreset(row.preset_id) }))
    .filter((row) => row.preset?.active);
}

function myRentals(steamId) {
  return db.prepare('SELECT * FROM economy_skin_rentals WHERE steam_id = ? ORDER BY started_at DESC LIMIT 30').all(steamId).map((r) => ({
    id: r.id, skinId: r.skin_id, presetId: r.preset_id, name: store.getSkinPreset(r.preset_id)?.name || 'Skin',
    species: store.getSkinPreset(r.preset_id)?.species || null, price: r.price,
    startedAt: new Date(r.started_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(),
    active: r.ended_at === null, endReason: r.end_reason,
  }));
}

function catalog(steamIdInput, { env = process.env, now = Date.now() } = {}) {
  const cfg = config(env);
  const steamId = store.validateSteamId(steamIdInput);
  expire(now);
  return {
    enabled: cfg.enabled, price: cfg.price, days: cfg.days,
    skins: cfg.enabled ? publishedPremium().map(({ skin_id, preset }) => {
      const rental = activeRental(steamId, preset.id);
      const owned = !rental && (store.hasSkinUnlock(steamId, preset.id) || preset.owner_steam_id === steamId);
      return { skinId: skin_id, presetId: preset.id, name: preset.name, species: preset.species, owned, rentedUntil: rental ? new Date(rental.expires_at).toISOString() : null };
    }) : [],
    rentals: myRentals(steamId),
  };
}

function rent({ steamId: steamIdInput, skinId, requestId }, { env = process.env, now = Date.now() } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) fail('Skin rentals are switched off.', 'SKIN_RENTALS_DISABLED', 404);
  const steamId = store.validateSteamId(steamIdInput);
  const req = String(requestId || '');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(req)) fail('Invalid request.', 'SKIN_RENTAL_INVALID');
  const prior = db.prepare('SELECT * FROM economy_skin_rentals WHERE request_id = ?').get(req);
  if (prior) {
    if (prior.steam_id !== steamId) fail('Request belongs to someone else.', 'SKIN_RENTAL_CONFLICT', 409);
    return { duplicate: true, rental: myRentals(steamId).find((r) => r.id === prior.id) };
  }
  expire(now);
  const entry = publishedPremium().find((row) => row.skin_id === String(skinId));
  if (!entry) fail('That skin is not available to rent.', 'SKIN_RENTAL_UNAVAILABLE', 404);
  const preset = entry.preset;
  if (activeRental(steamId, preset.id)) fail('You are already renting this skin.', 'SKIN_RENTAL_ACTIVE', 409);
  if (store.hasSkinUnlock(steamId, preset.id) || preset.owner_steam_id === steamId) fail('You already own this skin.', 'SKIN_RENTAL_OWNED', 409);

  store.applyWalletTransaction({
    steamId, amount: -cfg.price, kind: 'skin_rental', reason: `Rented ${preset.name} for ${cfg.days} days`,
    idempotencyKey: `skin-rental:${req}`, referenceType: 'skin_rental', referenceId: preset.id,
  });
  const id = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO economy_skin_unlocks (steam_id, preset_id, purchase_price, idempotency_key) VALUES (?,?,?,?)').run(steamId, preset.id, cfg.price, `rental:${id}`);
    db.prepare('INSERT INTO economy_skin_rentals (id, steam_id, preset_id, skin_id, price, request_id, started_at, expires_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, steamId, preset.id, entry.skin_id, cfg.price, req, now, now + Math.round(cfg.days * 86_400_000));
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    store.applyWalletTransaction({
      steamId, amount: cfg.price, kind: 'skin_rental_refund', reason: `Refund: ${preset.name} rental failed`,
      idempotencyKey: `skin-rental-refund:${req}`, referenceType: 'skin_rental', referenceId: preset.id,
    });
    throw error;
  }
  return { duplicate: false, rental: myRentals(steamId).find((r) => r.id === id), balance: store.getWallet(steamId, { limit: 1 }).balance };
}

function start({ intervalMs = 5 * 60_000 } = {}) {
  const timer = setInterval(() => { try { expire(); } catch (error) { console.warn('[skin-rentals]', error.message); } }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, catalog, rent, expire, convertIfRented, activeRental, myRentals, start };

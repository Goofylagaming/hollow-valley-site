'use strict';

// Item inventory (roadmap #33): one read of everything a player owns that the
// automation service keeps. The website adds Dino Storage slots and body drop
// state from their own existing endpoints. Read-only.
const store = require('./economyStore');

const db = store.db;
const hasTable = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

function summary(steamIdInput) {
  const steamId = store.validateSteamId(steamIdInput);
  const wallet = store.getWallet(steamId, { limit: 1 });
  const points = hasTable('points_wallets')
    ? Number(db.prepare('SELECT balance FROM points_wallets WHERE steam_id = ?').get(steamId)?.balance || 0) : null;
  const crates = hasTable('arcade_crates')
    ? db.prepare('SELECT family, COUNT(*) AS count FROM arcade_crates WHERE steam_id = ? AND opened_at IS NULL GROUP BY family ORDER BY family').all(steamId)
    : [];
  const fragments = hasTable('arcade_fragments')
    ? db.prepare('SELECT family, quantity FROM arcade_fragments WHERE steam_id = ? AND quantity > 0 ORDER BY family').all(steamId)
    : [];
  const rewards = hasTable('arcade_entitlements')
    ? db.prepare("SELECT id, reward_json, status, created_at FROM arcade_entitlements WHERE steam_id = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 50").all(steamId)
      .map((r) => ({ id: r.id, reward: JSON.parse(r.reward_json), createdAt: new Date(r.created_at).toISOString() }))
    : [];
  let rentals = [];
  try { rentals = require('./skinRentalService').myRentals(steamId).filter((r) => r.active); } catch { rentals = []; }
  const rentedPresets = new Set(rentals.map((r) => r.presetId));
  // Skins the player made, bought, unlocked or was given (not every public premium skin).
  const skins = db.prepare(`
    SELECT p.id, p.name, p.species,
      CASE WHEN p.owner_steam_id = ? THEN 'created'
           WHEN g.preset_id IS NOT NULL THEN 'granted'
           ELSE 'unlocked' END AS source
    FROM economy_skin_presets p
    LEFT JOIN economy_skin_unlocks u ON u.preset_id = p.id AND u.steam_id = ?
    LEFT JOIN economy_skin_grants g ON g.preset_id = p.id AND g.steam_id = ? AND g.revoked_at IS NULL
    WHERE p.active = 1 AND (p.owner_steam_id = ? OR u.preset_id IS NOT NULL OR g.preset_id IS NOT NULL)
    ORDER BY p.species, p.name LIMIT 500`).all(steamId, steamId, steamId, steamId)
    .map((s) => ({ ...s, source: rentedPresets.has(s.id) ? 'rented' : s.source }));
  return { steamId, coins: Number(wallet.balance) || 0, points, crates, fragments, rewards, skins, rentals };
}

module.exports = { summary };

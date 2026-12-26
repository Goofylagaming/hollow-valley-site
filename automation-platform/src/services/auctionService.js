'use strict';

// Valley Auctions: timed bidding on parked dinosaurs and skins.
//
// - Players auction a parked dinosaur (held in the marketplace escrow while the
//   auction runs) or a skin they own that the store no longer sells.
// - Staff auctions sell a staff member's parked dinosaur or any active skin
//   preset; their proceeds are removed from circulation.
// - A bid takes the Valley Coin immediately. When someone outbids you, your
//   coins come straight back, so a winner can always pay.
// - A bid in the last AUCTION_ANTI_SNIPE_SECONDS extends the auction to that
//   many seconds from the bid. A bid at or above the buy-now price ends it.
// - A hidden reserve price: below it the item goes back to the seller and the
//   high bid is refunded. The seller fee is a percentage of the final price.
//
// Off unless AUCTIONS_ENABLED=true. Settlement runs on a timer.

const { randomUUID } = require('node:crypto');
const perks = require('./supporterPerksService');
const store = require('./economyStore');
const files = require('./parkedDinoFileService');
const audit = require('./auditService');

const db = store.db;

db.exec(`
  CREATE TABLE IF NOT EXISTS economy_auctions (
    id TEXT PRIMARY KEY,
    seller_steam_id TEXT NOT NULL,
    is_staff INTEGER NOT NULL DEFAULT 0,
    item_type TEXT NOT NULL CHECK(item_type IN ('dino', 'skin')),
    item_ref TEXT NOT NULL,
    item_hold TEXT,
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    start_price INTEGER NOT NULL CHECK(start_price > 0),
    buy_now_price INTEGER,
    reserve_price INTEGER,
    fee_percent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    high_bid INTEGER,
    high_bidder_steam_id TEXT,
    bid_count INTEGER NOT NULL DEFAULT 0,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    winner_steam_id TEXT,
    seller_payout INTEGER,
    error TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    settled_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_economy_auctions_status ON economy_auctions(status, ends_at);
  CREATE INDEX IF NOT EXISTS idx_economy_auctions_seller ON economy_auctions(seller_steam_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_auctions_open_item
    ON economy_auctions(seller_steam_id, item_type, item_ref)
    WHERE status IN ('escrowing', 'active', 'settling', 'transfer_uncertain');

  CREATE TABLE IF NOT EXISTS economy_auction_bids (
    id TEXT PRIMARY KEY,
    auction_id TEXT NOT NULL,
    bidder_steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL CHECK(status IN ('held', 'refunded', 'won')),
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_economy_auction_bids_auction ON economy_auction_bids(auction_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_economy_auction_bids_bidder ON economy_auction_bids(bidder_steam_id, created_at DESC);
`);

const OPEN_STATUSES = ['escrowing', 'active', 'settling', 'transfer_uncertain'];
const MAX_PRICE = 100000000;

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function integer(value, fallback, { min = 0, max = MAX_PRICE } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.AUCTIONS_ENABLED),
    durationSeconds: integer(env.AUCTION_DURATION_MINUTES, 60, { min: 5, max: 7 * 24 * 60 }) * 60,
    antiSnipeSeconds: integer(env.AUCTION_ANTI_SNIPE_SECONDS, 120, { min: 0, max: 3600 }),
    feePercent: integer(env.AUCTION_SELLER_FEE_PERCENT, 5, { min: 0, max: 50 }),
    minIncrementPercent: integer(env.AUCTION_MIN_INCREMENT_PERCENT, 5, { min: 1, max: 100 }),
    maxOpenPerSeller: integer(env.AUCTION_MAX_OPEN_PER_SELLER, 3, { min: 1, max: 100 }),
  };
}

function fail(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code, ...extra };
  return error;
}

function validateSteamId(value, label = 'Steam ID') {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw fail(400, 'INVALID_STEAM_ID', `A valid 17-digit ${label} is required`);
  return steamId;
}

function validatePrice(value, label, { optional = false } = {}) {
  if (optional && (value === null || value === undefined || value === '')) return null;
  const price = Number(value);
  if (!Number.isSafeInteger(price) || price <= 0 || price > MAX_PRICE) {
    throw fail(400, 'INVALID_PRICE', `${label} must be a positive whole number of Valley Coin`);
  }
  return price;
}

function validateKey(value) {
  const key = String(value || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw fail(400, 'INVALID_KEY', 'A request key is required');
  return key;
}

function assertEnabled(env) {
  if (!config(env).enabled) throw fail(403, 'AUCTIONS_DISABLED', 'Auctions are not available right now.');
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function parseJson(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

// A wallet change that must happen inside an already-open transaction.
function walletDelta({ steamId, amount, kind, reason, key, auctionId, metadata = {} }) {
  const existing = db.prepare('SELECT id FROM economy_wallet_ledger WHERE idempotency_key = ?').get(key);
  if (existing) return false;
  store.ensureWallet(steamId);
  const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
  const next = Number(wallet.balance) + amount;
  if (next < 0) throw fail(402, 'INSUFFICIENT_FUNDS', 'You do not have enough Valley Coin for that bid.');
  db.prepare("UPDATE economy_wallets SET balance = ?, updated_at = datetime('now') WHERE steam_id = ?").run(next, steamId);
  db.prepare(`
    INSERT INTO economy_wallet_ledger
      (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, 'auction', ?, ?)
  `).run(randomUUID(), steamId, amount, kind, reason, key, auctionId, JSON.stringify(metadata));
  return true;
}

function recordAudit(action, details) {
  try { audit.succeed(audit.begin('player_action', action, details)); } catch {}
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

function getRow(id) {
  return db.prepare('SELECT * FROM economy_auctions WHERE id = ?').get(String(id || '')) || null;
}

function minimumBid(row, cfg = config()) {
  if (!row.high_bid) return Number(row.start_price);
  const step = Math.max(1, Math.ceil(Number(row.high_bid) * cfg.minIncrementPercent / 100));
  return Number(row.high_bid) + step;
}

// What players see. The reserve price stays hidden; only whether it is met.
function publicAuction(row, { viewerSteamId = null, now = Date.now() } = {}) {
  if (!row) return null;
  const snapshot = parseJson(row.snapshot_json);
  const isSeller = viewerSteamId && viewerSteamId === row.seller_steam_id;
  return {
    id: row.id,
    itemType: row.item_type,
    item: snapshot.item || {},
    seller: row.is_staff ? { staff: true, name: 'Hollow Valley' } : { staff: false, steamId: row.seller_steam_id, name: snapshot.sellerName || null },
    status: row.status,
    startPrice: Number(row.start_price),
    buyNowPrice: row.buy_now_price == null ? null : Number(row.buy_now_price),
    hasReserve: row.reserve_price != null,
    reserveMet: row.reserve_price == null || (row.high_bid != null && Number(row.high_bid) >= Number(row.reserve_price)),
    reservePrice: isSeller ? (row.reserve_price == null ? null : Number(row.reserve_price)) : undefined,
    feePercent: Number(row.fee_percent),
    highBid: row.high_bid == null ? null : Number(row.high_bid),
    highBidderIsYou: Boolean(viewerSteamId && row.high_bidder_steam_id === viewerSteamId),
    bidCount: Number(row.bid_count),
    minimumBid: row.status === 'active' ? minimumBid(row) : null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    secondsLeft: row.status === 'active' ? Math.max(0, Math.ceil((Date.parse(row.ends_at) - now) / 1000)) : 0,
    youWon: Boolean(viewerSteamId && row.winner_steam_id === viewerSteamId),
    isYours: Boolean(isSeller),
    sellerPayout: isSeller ? row.seller_payout : undefined,
    settledAt: row.settled_at,
  };
}

function state(viewerSteamId = null, { env = process.env, supporterTier = null } = {}) {
  const cfg = config(env);
  const viewer = viewerSteamId ? validateSteamId(viewerSteamId) : null;
  return {
    enabled: cfg.enabled,
    durationMinutes: Math.round(cfg.durationSeconds / 60),
    antiSnipeSeconds: cfg.antiSnipeSeconds,
    feePercent: perks.auctionFeePercent(cfg.feePercent, supporterTier, env),
    minIncrementPercent: cfg.minIncrementPercent,
    maxOpenPerSeller: perks.auctionSlots(cfg.maxOpenPerSeller, supporterTier, env),
    balance: viewer ? Number(store.getWallet(viewer, { limit: 1 }).balance || 0) : null,
  };
}

function listActive({ viewerSteamId = null, limit = 100, now = Date.now() } = {}) {
  const viewer = viewerSteamId ? validateSteamId(viewerSteamId) : null;
  return db.prepare(`
    SELECT * FROM economy_auctions WHERE status = 'active' ORDER BY ends_at ASC LIMIT ?
  `).all(Math.max(1, Math.min(200, Number(limit) || 100)))
    .map((row) => publicAuction(row, { viewerSteamId: viewer, now }));
}

function listMine(steamIdInput, { limit = 50, now = Date.now() } = {}) {
  const steamId = validateSteamId(steamIdInput);
  const selling = db.prepare(`
    SELECT * FROM economy_auctions WHERE seller_steam_id = ? ORDER BY created_at DESC LIMIT ?
  `).all(steamId, limit).map((row) => publicAuction(row, { viewerSteamId: steamId, now }));
  const bidding = db.prepare(`
    SELECT a.* FROM economy_auctions a
    WHERE a.id IN (SELECT DISTINCT auction_id FROM economy_auction_bids WHERE bidder_steam_id = ?)
    ORDER BY a.ends_at DESC LIMIT ?
  `).all(steamId, limit).map((row) => publicAuction(row, { viewerSteamId: steamId, now }));
  return { selling, bidding };
}

function getAuction(id, { viewerSteamId = null, now = Date.now() } = {}) {
  const row = getRow(id);
  if (!row) throw fail(404, 'AUCTION_NOT_FOUND', 'Auction not found.');
  const viewer = viewerSteamId ? validateSteamId(viewerSteamId) : null;
  const bids = db.prepare(`
    SELECT amount, created_at, bidder_steam_id FROM economy_auction_bids
    WHERE auction_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(row.id).map((bid) => ({
    amount: Number(bid.amount),
    at: bid.created_at,
    you: Boolean(viewer && bid.bidder_steam_id === viewer),
  }));
  return { ...publicAuction(row, { viewerSteamId: viewer, now }), bids };
}

// ---------- items ----------

// A skin the seller can auction: an exclusive grant they hold, or an unlock of
// a preset the store no longer sells (otherwise anyone could just buy it).
function ownedAuctionableSkin(steamId, presetId) {
  const preset = store.getSkinPreset(presetId);
  if (!preset || !preset.active) throw fail(404, 'SKIN_NOT_FOUND', 'Skin not found.');
  const grant = db.prepare(`
    SELECT * FROM economy_skin_grants WHERE steam_id = ? AND preset_id = ? AND revoked_at IS NULL
  `).get(steamId, preset.id);
  if (grant) return { preset, hold: 'grant', row: grant };
  const unlock = db.prepare('SELECT * FROM economy_skin_unlocks WHERE steam_id = ? AND preset_id = ?').get(steamId, preset.id);
  if (unlock) {
    const purchasable = Boolean(preset.published) && !preset.exclusive;
    if (purchasable) {
      throw fail(409, 'SKIN_STILL_IN_STORE', 'This skin is still sold in the store, so it cannot be auctioned.');
    }
    return { preset, hold: 'unlock', row: unlock };
  }
  throw fail(403, 'SKIN_NOT_OWNED', 'You do not own that skin.');
}

function skinItem(preset) {
  return { kind: 'skin', presetId: preset.id, name: preset.name, species: preset.species, premium: Boolean(preset.is_premium) };
}

// Take the skin out of the seller's collection for the length of the auction.
function holdSkin(auctionId, sellerSteamId, owned) {
  if (owned.hold === 'grant') {
    db.prepare(`
      UPDATE economy_skin_grants SET revoked_at = datetime('now'), note = ?
      WHERE steam_id = ? AND preset_id = ? AND revoked_at IS NULL
    `).run(`Held for auction ${auctionId}`, sellerSteamId, owned.preset.id);
  } else if (owned.hold === 'unlock') {
    db.prepare('DELETE FROM economy_skin_unlocks WHERE steam_id = ? AND preset_id = ?').run(sellerSteamId, owned.preset.id);
  }
  db.prepare("DELETE FROM economy_skin_live_assignments WHERE steam_id = ? AND preset_id = ?").run(sellerSteamId, owned.preset.id);
}

function returnSkin(row) {
  const snapshot = parseJson(row.snapshot_json);
  const presetId = row.item_ref;
  if (row.item_hold === 'grant') {
    db.prepare(`
      UPDATE economy_skin_grants SET revoked_at = NULL, note = ?
      WHERE steam_id = ? AND preset_id = ?
    `).run(String(snapshot.originalNote || ''), row.seller_steam_id, presetId);
  } else if (row.item_hold === 'unlock') {
    store.ensureWallet(row.seller_steam_id);
    db.prepare(`
      INSERT OR IGNORE INTO economy_skin_unlocks (steam_id, preset_id, purchase_price, unlocked_at)
      VALUES (?, ?, ?, ?)
    `).run(row.seller_steam_id, presetId, Number(snapshot.originalPurchasePrice || 0), snapshot.originalUnlockedAt || new Date().toISOString());
  }
}

function deliverSkin(row, winnerSteamId, price) {
  store.ensureWallet(winnerSteamId);
  if (row.item_hold === 'unlock') {
    db.prepare(`
      INSERT INTO economy_skin_unlocks (steam_id, preset_id, purchase_price, idempotency_key, unlocked_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(steam_id, preset_id) DO NOTHING
    `).run(winnerSteamId, row.item_ref, price, `auction-skin:${row.id}`);
    return;
  }
  // An exclusive grant passes to the winner. A staff auction grants the preset
  // to the winner without changing how the store sells it.
  db.prepare(`
    INSERT INTO economy_skin_grants (steam_id, preset_id, granted_by_steam_id, note, granted_at, revoked_at)
    VALUES (?, ?, NULL, ?, datetime('now'), NULL)
    ON CONFLICT(steam_id, preset_id) DO UPDATE SET
      note = excluded.note, custom_species = NULL, custom_name = NULL, custom_description = NULL,
      custom_skin_json = NULL, customized_at = NULL, granted_at = datetime('now'), revoked_at = NULL
  `).run(winnerSteamId, row.item_ref, `Won at auction ${row.id}`);
}

function auctionSlot(auctionId) {
  return `auction_${String(auctionId).replace(/-/g, '').slice(0, 24)}`;
}

// ---------- create / cancel ----------

async function createAuction({
  sellerSteamId, itemType, slot = null, presetId = null, startPrice, buyNowPrice = null, reservePrice = null,
  idempotencyKey, staff = false, sellerName = null, supporterTier = null, now = Date.now(), env = process.env,
}) {
  assertEnabled(env);
  const callStartedMs = Date.now();
  const cfg = config(env);
  const seller = validateSteamId(sellerSteamId);
  const key = validateKey(idempotencyKey);
  const start = validatePrice(startPrice, 'Starting price');
  const buyNow = validatePrice(buyNowPrice, 'Buy-now price', { optional: true });
  const reserve = validatePrice(reservePrice, 'Reserve price', { optional: true });
  if (buyNow !== null && buyNow <= start) throw fail(400, 'INVALID_PRICE', 'The buy-now price must be higher than the starting price.');
  if (reserve !== null && reserve <= start) throw fail(400, 'INVALID_PRICE', 'The reserve price must be higher than the starting price, or left empty.');
  if (reserve !== null && buyNow !== null && reserve > buyNow) throw fail(400, 'INVALID_PRICE', 'The reserve price cannot be above the buy-now price.');
  if (!['dino', 'skin'].includes(itemType)) throw fail(400, 'INVALID_ITEM', 'Choose a parked dinosaur or a skin to auction.');

  const existing = db.prepare('SELECT * FROM economy_auctions WHERE idempotency_key = ?').get(key);
  if (existing) {
    if (existing.seller_steam_id !== seller) throw fail(409, 'KEY_CONFLICT', 'That request key belongs to another auction.');
    return { duplicate: true, auction: publicAuction(existing, { viewerSteamId: seller }) };
  }
  if (!staff) {
    const open = db.prepare(`
      SELECT COUNT(*) AS n FROM economy_auctions WHERE seller_steam_id = ? AND status IN (${OPEN_STATUSES.map(() => '?').join(',')})
    `).get(seller, ...OPEN_STATUSES).n;
    // Supporter perk: extra listing slots.
    const maxOpen = perks.auctionSlots(cfg.maxOpenPerSeller, supporterTier, env);
    if (open >= maxOpen) {
      throw fail(409, 'AUCTION_LIMIT', `You can run up to ${maxOpen} auctions at once.`);
    }
  }

  const id = randomUUID();
  const startsAt = iso(now);
  const endsAt = iso(now + cfg.durationSeconds * 1000);
  const insert = ({ ref, hold, snapshot, status }) => db.prepare(`
    INSERT INTO economy_auctions
      (id, seller_steam_id, is_staff, item_type, item_ref, item_hold, snapshot_json, start_price, buy_now_price,
       reserve_price, fee_percent, status, starts_at, ends_at, idempotency_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, seller, staff ? 1 : 0, itemType, ref, hold, JSON.stringify(snapshot), start, buyNow, reserve,
    staff ? 0 : perks.auctionFeePercent(cfg.feePercent, supporterTier, env), status, startsAt, endsAt, key);

  const uniqueGuard = (error) => {
    if (/unique constraint/i.test(String(error.message))) {
      return fail(409, 'ITEM_ALREADY_AUCTIONED', 'That item is already in an open auction.');
    }
    return error;
  };

  if (itemType === 'skin') {
    const id_ = String(presetId || '').trim();
    atomic(() => {
      if (staff) {
        const preset = store.getSkinPreset(id_);
        if (!preset || !preset.active) throw fail(404, 'SKIN_NOT_FOUND', 'Skin not found.');
        try {
          insert({ ref: preset.id, hold: 'staff', snapshot: { item: skinItem(preset), sellerName }, status: 'active' });
        } catch (error) { throw uniqueGuard(error); }
        return;
      }
      const owned = ownedAuctionableSkin(seller, id_);
      const snapshot = {
        item: skinItem(owned.preset),
        sellerName,
        originalNote: owned.hold === 'grant' ? owned.row.note : undefined,
        originalPurchasePrice: owned.hold === 'unlock' ? owned.row.purchase_price : undefined,
        originalUnlockedAt: owned.hold === 'unlock' ? owned.row.unlocked_at : undefined,
      };
      try {
        insert({ ref: owned.preset.id, hold: owned.hold, snapshot, status: 'active' });
      } catch (error) { throw uniqueGuard(error); }
      holdSkin(id, seller, owned);
    });
  } else {
    const selectedSlot = files.validateSlot(slot);
    const stored = await files.readStoredDino(seller, selectedSlot);
    const item = {
      kind: 'dino',
      species: (/BP_([^./]+?)(?:_C)?(?:\.|$)/i.exec(String(stored?.classPath || '')) || [])[1] || 'Unknown',
      growth: Number.isFinite(Number(stored?.growth)) ? Number(stored.growth) : null,
      gender: stored?.isFemale === true ? 'Female' : stored?.isFemale === false ? 'Male' : null,
      isPrime: Boolean(stored?.isPrime),
      mutations: [...new Set(Object.values(stored?.mutations || {}).filter((v) => typeof v === 'string' && v && v !== 'None'))],
    };
    const conflict = db.prepare(`
      SELECT 1 FROM economy_dino_listings WHERE seller_steam_id = ? AND original_slot = ?
      AND status IN ('escrowing', 'active', 'reserved', 'transfer_uncertain', 'cancelling')
    `).get(seller, selectedSlot);
    if (conflict) throw fail(409, 'DINO_ALREADY_LISTED', 'That dinosaur is already listed on the marketplace.');
    try { require('./dinoScrapService').assertNotBeingScrapped(seller, selectedSlot); }
    catch (error) { throw fail(409, error.code, error.message); }
    try {
      insert({ ref: selectedSlot, hold: 'escrow', snapshot: { item, sellerName }, status: 'escrowing' });
    } catch (error) { throw uniqueGuard(error); }
    try {
      await files.moveStoredToEscrow({ listingId: id, steamId: seller, slot: selectedSlot });
    } catch (error) {
      const escrowPresent = await files.escrowExists(id).catch(() => false);
      const sellerPresent = await files.storedExists(seller, selectedSlot).catch(() => true);
      if (!(escrowPresent && !sellerPresent)) {
        db.prepare("UPDATE economy_auctions SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?")
          .run(String(error.message).slice(0, 500), id);
        throw fail(409, 'ESCROW_FAILED', `Your dinosaur could not be moved into auction escrow: ${error.message}`);
      }
    }
    // The clock starts once the dinosaur is safely in escrow.
    const startedAt = now + Math.max(0, Date.now() - callStartedMs);
    db.prepare(`
      UPDATE economy_auctions SET status = 'active', starts_at = ?, ends_at = ?, error = NULL, updated_at = datetime('now')
      WHERE id = ? AND status = 'escrowing'
    `).run(iso(startedAt), iso(startedAt + cfg.durationSeconds * 1000), id);
  }

  recordAudit('auction_create', { auctionId: id, seller, itemType, staff: Boolean(staff), start, buyNow, reserve });
  return { duplicate: false, auction: publicAuction(getRow(id), { viewerSteamId: seller }) };
}

async function cancelAuction({ sellerSteamId, auctionId, staffOverride = false, env = process.env }) {
  assertEnabled(env);
  const seller = validateSteamId(sellerSteamId);
  const row = getRow(auctionId);
  if (!row || (!staffOverride && row.seller_steam_id !== seller)) throw fail(404, 'AUCTION_NOT_FOUND', 'Auction not found.');
  if (row.status === 'cancelled') return { duplicate: true, auction: publicAuction(row, { viewerSteamId: seller }) };
  if (row.status !== 'active') throw fail(409, 'AUCTION_NOT_ACTIVE', 'Only a running auction can be cancelled.');
  if (row.bid_count > 0 && !staffOverride) throw fail(409, 'AUCTION_HAS_BIDS', 'An auction cannot be cancelled once someone has bid.');

  // Refund any held bid (only possible with a staff override) and close bidding.
  atomic(() => {
    const current = getRow(row.id);
    if (current.status !== 'active') throw fail(409, 'AUCTION_NOT_ACTIVE', 'Only a running auction can be cancelled.');
    refundHeldBid(current, 'Auction cancelled');
    db.prepare("UPDATE economy_auctions SET status = 'settling', updated_at = datetime('now') WHERE id = ?").run(row.id);
  });
  await returnItem(getRow(row.id), 'cancelled');
  return { duplicate: false, auction: publicAuction(getRow(row.id), { viewerSteamId: seller }) };
}

// ---------- bidding ----------

function refundHeldBid(row, reason) {
  const held = db.prepare(`
    SELECT * FROM economy_auction_bids WHERE auction_id = ? AND status = 'held'
  `).all(row.id);
  for (const bid of held) {
    walletDelta({
      steamId: bid.bidder_steam_id,
      amount: Number(bid.amount),
      kind: 'auction_bid_refund',
      reason: `${reason}: your bid was returned`,
      key: `auction-refund:${bid.id}`,
      auctionId: row.id,
      metadata: { bidId: bid.id },
    });
    db.prepare("UPDATE economy_auction_bids SET status = 'refunded', resolved_at = datetime('now') WHERE id = ?").run(bid.id);
  }
}

function placeBid({ bidderSteamId, auctionId, amount, now = Date.now(), env = process.env }) {
  assertEnabled(env);
  const cfg = config(env);
  const bidder = validateSteamId(bidderSteamId);
  const value = validatePrice(amount, 'Bid');
  const result = atomic(() => {
    const row = getRow(auctionId);
    if (!row) throw fail(404, 'AUCTION_NOT_FOUND', 'Auction not found.');
    if (row.status !== 'active' || Date.parse(row.ends_at) <= now) {
      throw fail(409, 'AUCTION_ENDED', 'This auction has ended.');
    }
    if (row.seller_steam_id === bidder && !row.is_staff) throw fail(403, 'OWN_AUCTION', 'You cannot bid on your own auction.');
    if (row.high_bidder_steam_id === bidder) throw fail(409, 'ALREADY_HIGHEST', 'You already have the highest bid.');
    const min = minimumBid(row, cfg);
    const buyNow = row.buy_now_price == null ? null : Number(row.buy_now_price);
    const price = buyNow !== null && value > buyNow ? buyNow : value;
    if (price < min) throw fail(409, 'BID_TOO_LOW', `The minimum bid is ${min.toLocaleString()} Valley Coin.`, { minimumBid: min });

    const bidId = randomUUID();
    walletDelta({
      steamId: bidder,
      amount: -price,
      kind: 'auction_bid_hold',
      reason: `Bid held on auction for ${parseJson(row.snapshot_json).item?.name || parseJson(row.snapshot_json).item?.species || 'an item'}`,
      key: `auction-bid:${bidId}`,
      auctionId: row.id,
      metadata: { bidId },
    });
    refundHeldBid(row, 'You were outbid');
    db.prepare(`
      INSERT INTO economy_auction_bids (id, auction_id, bidder_steam_id, amount, status, created_at)
      VALUES (?, ?, ?, ?, 'held', ?)
    `).run(bidId, row.id, bidder, price, iso(now));

    const boughtOutright = buyNow !== null && price >= buyNow;
    let endsAt = row.ends_at;
    if (boughtOutright) endsAt = iso(now);
    else if (cfg.antiSnipeSeconds > 0 && Date.parse(row.ends_at) - now < cfg.antiSnipeSeconds * 1000) {
      endsAt = iso(now + cfg.antiSnipeSeconds * 1000);
    }
    db.prepare(`
      UPDATE economy_auctions
      SET high_bid = ?, high_bidder_steam_id = ?, bid_count = bid_count + 1, ends_at = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(price, bidder, endsAt, row.id);
    return { bidId, price, boughtOutright, extended: endsAt !== row.ends_at && !boughtOutright };
  });
  recordAudit('auction_bid', { auctionId, bidder, amount: result.price, boughtOutright: result.boughtOutright });
  return {
    ok: true,
    ...result,
    auction: publicAuction(getRow(auctionId), { viewerSteamId: bidder, now }),
    balance: Number(store.getWallet(bidder, { limit: 1 }).balance || 0),
  };
}

// ---------- settlement ----------

async function returnItem(row, finalStatus, error = null) {
  try {
    if (row.item_type === 'dino') {
      await files.restoreEscrowToSeller({ listingId: row.id, sellerSteamId: row.seller_steam_id, sellerSlot: row.item_ref });
    } else if (row.item_hold !== 'staff') {
      atomic(() => returnSkin(row));
    }
  } catch (returnError) {
    db.prepare("UPDATE economy_auctions SET status = 'transfer_uncertain', error = ?, updated_at = datetime('now') WHERE id = ?")
      .run(`Return to seller failed: ${returnError.message}`.slice(0, 500), row.id);
    return false;
  }
  db.prepare(`
    UPDATE economy_auctions SET status = ?, error = ?, settled_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(finalStatus, error, row.id);
  return true;
}

function payOut(row) {
  const price = Number(row.high_bid);
  const fee = Math.floor(price * Number(row.fee_percent) / 100);
  const payout = row.is_staff ? 0 : price - fee;
  atomic(() => {
    if (payout > 0) {
      walletDelta({
        steamId: row.seller_steam_id,
        amount: payout,
        kind: 'auction_sale',
        reason: `Auction sold for ${price.toLocaleString()} Valley Coin (${row.fee_percent}% fee)`,
        key: `auction-sale:${row.id}`,
        auctionId: row.id,
        metadata: { price, fee },
      });
    }
    db.prepare("UPDATE economy_auction_bids SET status = 'won', resolved_at = datetime('now') WHERE auction_id = ? AND status = 'held'").run(row.id);
    db.prepare(`
      UPDATE economy_auctions
      SET status = 'sold', winner_steam_id = high_bidder_steam_id, seller_payout = ?, error = NULL,
          settled_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).run(payout, row.id);
  });
}

async function settleOne(row) {
  const reserveMet = row.reserve_price == null || (row.high_bid != null && Number(row.high_bid) >= Number(row.reserve_price));
  if (!row.high_bid || !reserveMet) {
    atomic(() => refundHeldBid(row, row.high_bid ? 'Reserve price not met' : 'Auction ended'));
    return returnItem(row, 'unsold');
  }
  const winner = row.high_bidder_steam_id;
  if (row.item_type === 'skin') {
    atomic(() => deliverSkin(row, winner, Number(row.high_bid)));
    payOut(row);
    return true;
  }
  try {
    await files.transferEscrowToStored({ listingId: row.id, buyerSteamId: winner, buyerSlot: auctionSlot(row.id) });
  } catch (error) {
    if (error.code === 'TRANSFER_UNCERTAIN') {
      db.prepare("UPDATE economy_auctions SET status = 'transfer_uncertain', error = ?, updated_at = datetime('now') WHERE id = ?")
        .run(String(error.message).slice(0, 500), row.id);
      return false;
    }
    // The dinosaur never left escrow: refund the winner, return it to the seller.
    atomic(() => refundHeldBid(row, 'The dinosaur could not be delivered'));
    return returnItem(row, 'failed', `Delivery failed: ${error.message}`.slice(0, 500));
  }
  payOut(row);
  return true;
}

async function settleDue({ now = Date.now(), env = process.env } = {}) {
  if (!config(env).enabled) return { skipped: true, settled: 0 };
  const due = db.prepare(`
    SELECT id FROM economy_auctions WHERE status = 'active' AND ends_at <= ? ORDER BY ends_at ASC LIMIT 25
  `).all(iso(now));
  let settled = 0;
  const errors = [];
  for (const { id } of due) {
    const claimed = db.prepare(`
      UPDATE economy_auctions SET status = 'settling', updated_at = datetime('now') WHERE id = ? AND status = 'active'
    `).run(id);
    if (!claimed.changes) continue;
    try {
      if (await settleOne(getRow(id))) settled += 1;
      const done = getRow(id);
      recordAudit('auction_settle', { auctionId: id, status: done.status, price: done.high_bid, winner: done.winner_steam_id });
    } catch (error) {
      errors.push({ id, error: error.message });
      db.prepare("UPDATE economy_auctions SET status = 'transfer_uncertain', error = ?, updated_at = datetime('now') WHERE id = ?")
        .run(String(error.message).slice(0, 500), id);
    }
  }
  return { skipped: false, due: due.length, settled, errors };
}

function startAuctionSettler() {
  const intervalMs = Math.max(5000, Number(process.env.AUCTION_SETTLE_INTERVAL_MS || 15000));
  const timer = setInterval(() => {
    settleDue().catch((error) => console.warn('[auction-settle]', error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

// The skins a player may auction: exclusive grants they hold, and unlocks of
// presets the store no longer sells. Skins already in an open auction are held,
// so they do not appear here.
function listAuctionableSkins(steamIdInput) {
  const steamId = validateSteamId(steamIdInput);
  return db.prepare(`
    SELECT p.id, p.name, p.species, p.is_premium, 'grant' AS hold
    FROM economy_skin_grants g JOIN economy_skin_presets p ON p.id = g.preset_id
    WHERE g.steam_id = ? AND g.revoked_at IS NULL AND p.active = 1
    UNION
    SELECT p.id, p.name, p.species, p.is_premium, 'unlock' AS hold
    FROM economy_skin_unlocks u JOIN economy_skin_presets p ON p.id = u.preset_id
    WHERE u.steam_id = ? AND p.active = 1 AND (p.published = 0 OR p.exclusive = 1)
    ORDER BY name COLLATE NOCASE
  `).all(steamId, steamId).map((row) => ({
    presetId: row.id, name: row.name, species: row.species, premium: Boolean(row.is_premium), hold: row.hold,
  }));
}

// Staff view: everything that needs attention, including the reserve.
function listForStaff({ limit = 100 } = {}) {
  return db.prepare(`
    SELECT * FROM economy_auctions ORDER BY
      CASE WHEN status IN ('transfer_uncertain', 'failed') THEN 0 WHEN status = 'active' THEN 1 ELSE 2 END,
      created_at DESC
    LIMIT ?
  `).all(Math.max(1, Math.min(300, Number(limit) || 100))).map((row) => ({
    ...publicAuction(row),
    reservePrice: row.reserve_price == null ? null : Number(row.reserve_price),
    sellerSteamId: row.seller_steam_id,
    highBidderSteamId: row.high_bidder_steam_id,
    winnerSteamId: row.winner_steam_id,
    error: row.error,
  }));
}

module.exports = {
  config,
  state,
  listActive,
  listMine,
  listForStaff,
  listAuctionableSkins,
  getAuction,
  createAuction,
  cancelAuction,
  placeBid,
  settleDue,
  startAuctionSettler,
  _test: { db, auctionSlot, minimumBid },
};

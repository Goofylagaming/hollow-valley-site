// Dino gifts: a player sends one stored dinosaur to a friend. The dinosaur is
// held in the marketplace escrow folder while the friend decides, so it can
// never be in two places. Accepting moves it to the friend's Dino Storage;
// declining, cancelling or waiting 7 days sends it back.
//
// Off unless DINO_GIFTS_ENABLED=true. Turning it off only stops new gifts:
// gifts already sent can still be accepted, declined or returned.
// The website checks that the two players are friends before calling this.
const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const files = require('./parkedDinoFileService');
const dinoScrap = require('./dinoScrapService');
const { publicSnapshot } = require('./dinoMarketplaceService');

const DAILY_SEND_LIMIT = 3;
const MAX_WAITING_PER_RECIPIENT = 5;
const EXPIRES_MS = 7 * 24 * 60 * 60 * 1000;
// A game command that timed out may still run later, so wait this long before
// deciding that a dinosaur never left the sender's storage.
const SETTLE_MS = 10 * 60 * 1000;

const db = store.db;
db.exec(`
  CREATE TABLE IF NOT EXISTS economy_dino_gifts (
    id TEXT PRIMARY KEY,
    sender_steam_id TEXT NOT NULL,
    recipient_steam_id TEXT NOT NULL,
    original_slot TEXT NOT NULL,
    status TEXT NOT NULL,
    outcome TEXT,
    request_key TEXT NOT NULL UNIQUE,
    snapshot_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_economy_dino_gifts_sender ON economy_dino_gifts(sender_steam_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_economy_dino_gifts_recipient ON economy_dino_gifts(recipient_steam_id, status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_dino_gifts_moving_slot
    ON economy_dino_gifts(sender_steam_id, original_slot) WHERE status = 'escrowing';
`);

function enabled(env = process.env) {
  return String(env.DINO_GIFTS_ENABLED || '').toLowerCase() === 'true';
}

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function getGift(id) {
  const row = db.prepare('SELECT * FROM economy_dino_gifts WHERE id = ?').get(String(id || ''));
  return row ? { ...row, snapshot: JSON.parse(row.snapshot_json) } : null;
}

// Moves a gift from one state to the next. False when something else moved it first.
function advance(id, from, to, { outcome = null, error = null, now = Date.now() } = {}) {
  return Number(db.prepare(`
    UPDATE economy_dino_gifts SET status = ?, outcome = COALESCE(?, outcome), error = ?, updated_at_ms = ?
    WHERE id = ? AND status = ?
  `).run(to, outcome, error, now, id, from).changes) === 1;
}

function noteError(id, error) {
  db.prepare('UPDATE economy_dino_gifts SET error = ? WHERE id = ?').run(String(error.message).slice(0, 500), id);
}

const slotForGift = (id) => `gift_${id.replace(/-/g, '').slice(0, 24)}`;

function publicGift(gift) {
  const { originalSlot, ...dino } = gift.snapshot;
  return {
    id: gift.id,
    senderSteamId: gift.sender_steam_id,
    recipientSteamId: gift.recipient_steam_id,
    status: gift.status,
    outcome: gift.outcome,
    dino,
    createdAt: new Date(gift.created_at_ms).toISOString(),
    expiresAt: new Date(gift.created_at_ms + EXPIRES_MS).toISOString(),
  };
}

function listGifts(steamId) {
  const steam = store.validateSteamId(steamId);
  const rows = (where) => db.prepare(`SELECT * FROM economy_dino_gifts WHERE ${where} ORDER BY created_at_ms DESC LIMIT 30`)
    .all(steam).map((row) => publicGift({ ...row, snapshot: JSON.parse(row.snapshot_json) }));
  return {
    enabled: enabled(),
    dailyLimit: DAILY_SEND_LIMIT,
    incoming: rows("recipient_steam_id = ? AND status IN ('pending','accepting','accepted')"),
    outgoing: rows("sender_steam_id = ? AND status != 'failed'"),
  };
}

async function sendGift({ senderSteamId, recipientSteamId, slot, requestKey, now = Date.now() }) {
  if (!enabled()) throw fail(503, 'DINO_GIFTS_DISABLED', 'Dino gifts are not open yet.');
  const sender = store.validateSteamId(senderSteamId);
  const recipient = store.validateSteamId(recipientSteamId);
  const selectedSlot = files.validateSlot(slot);
  const key = String(requestKey || '');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw fail(400, 'INVALID_REQUEST', 'Invalid gift request.');
  if (sender === recipient) throw fail(400, 'GIFT_TO_SELF', 'You cannot send a gift to yourself.');

  const existing = db.prepare('SELECT id FROM economy_dino_gifts WHERE request_key = ?').get(key);
  if (existing) {
    const gift = getGift(existing.id);
    if (gift.sender_steam_id !== sender || gift.recipient_steam_id !== recipient || gift.original_slot !== selectedSlot) {
      throw fail(409, 'INVALID_REQUEST', 'That gift request was already used.');
    }
    return { duplicate: true, gift: publicGift(gift) };
  }

  dinoScrap.assertNotListed(sender, selectedSlot);
  dinoScrap.assertNotBeingScrapped(sender, selectedSlot);
  const snapshot = publicSnapshot(await files.readStoredDino(sender, selectedSlot), selectedSlot);
  const id = randomUUID();

  // From here to the insert nothing awaits, so the limits can't be raced.
  const sent = db.prepare("SELECT COUNT(*) AS n FROM economy_dino_gifts WHERE sender_steam_id = ? AND status != 'failed' AND created_at_ms > ?")
    .get(sender, now - 24 * 60 * 60 * 1000).n;
  if (sent >= DAILY_SEND_LIMIT) throw fail(429, 'GIFT_LIMIT', `You can send ${DAILY_SEND_LIMIT} dino gifts a day.`);
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM economy_dino_gifts WHERE recipient_steam_id = ? AND status IN ('escrowing','pending')")
    .get(recipient).n;
  if (waiting >= MAX_WAITING_PER_RECIPIENT) throw fail(409, 'GIFT_RECIPIENT_FULL', 'That player already has several gifts waiting. Try again once they answer them.');
  try {
    db.prepare(`
      INSERT INTO economy_dino_gifts
        (id, sender_steam_id, recipient_steam_id, original_slot, status, request_key, snapshot_json, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, 'escrowing', ?, ?, ?, ?)
    `).run(id, sender, recipient, selectedSlot, key, JSON.stringify(snapshot), now, now);
  } catch (error) {
    if (/unique constraint/i.test(String(error.message))) throw fail(409, 'GIFT_PENDING', 'This dinosaur is already being sent.');
    throw error;
  }

  try {
    await files.moveStoredToEscrow({ listingId: id, steamId: sender, slot: selectedSlot });
  } catch (error) {
    if (error.code === 'DINO_FILE_NOT_FOUND') {
      advance(id, 'escrowing', 'failed', { error: error.message });
      throw fail(404, error.code, 'That dinosaur is no longer in your storage.');
    }
    // The move may still have happened. The reconciler finds out and finishes it.
    noteError(id, error);
    throw fail(202, 'GIFT_SETTLING', 'The game is slow to confirm. Your gift will be sent, or your dinosaur will stay in storage, within a few minutes.');
  }
  advance(id, 'escrowing', 'pending');
  return { duplicate: false, gift: publicGift(getGift(id)) };
}

// The game writes the new copy before it removes the escrow copy, so a missing
// escrow copy means an earlier attempt already finished.
async function moveOut(gift, move) {
  try {
    await move();
  } catch (error) {
    if (Number.isInteger(error.status) || await files.escrowExists(gift.id)) throw error;
  }
}

const toStorage = (gift, steamId) => () =>
  files.transferEscrowToStored({ listingId: gift.id, buyerSteamId: steamId, buyerSlot: slotForGift(gift.id) });

async function deliver(gift) {
  await moveOut(gift, toStorage(gift, gift.recipient_steam_id));
  advance(gift.id, 'accepting', 'accepted', { outcome: 'accepted' });
}

async function giveBack(gift) {
  try {
    await moveOut(gift, () => files.restoreEscrowToSeller({ listingId: gift.id, sellerSteamId: gift.sender_steam_id, sellerSlot: gift.original_slot }));
  } catch (error) {
    if (error.code !== 'DINO_TARGET_EXISTS') throw error;
    // The sender has since parked another dinosaur in that slot.
    await moveOut(gift, toStorage(gift, gift.sender_steam_id));
  }
  advance(gift.id, 'returning', 'returned');
}

async function decideGift({ steamId, giftId, decision }) {
  const steam = store.validateSteamId(steamId);
  const gift = getGift(giftId);
  const role = gift?.recipient_steam_id === steam ? 'recipient' : gift?.sender_steam_id === steam ? 'sender' : null;
  if (!role || (decision === 'cancel') !== (role === 'sender') || !['accept', 'decline', 'cancel'].includes(decision)) {
    throw fail(404, 'GIFT_NOT_FOUND', 'Gift not found.');
  }
  const [next, outcome] = decision === 'accept' ? ['accepting', null] : ['returning', decision === 'cancel' ? 'cancelled' : 'declined'];
  if (!advance(gift.id, 'pending', next, { outcome })) {
    throw fail(409, 'GIFT_ALREADY_ANSWERED', gift.status === 'escrowing' ? 'This gift is still on its way. Try again in a few minutes.' : 'This gift has already been answered.');
  }
  try {
    await (decision === 'accept' ? deliver : giveBack)(gift);
  } catch (error) {
    if (decision === 'accept' && Number.isInteger(error.status)) {
      // Refused before anything moved, for example a full storage.
      advance(gift.id, 'accepting', 'pending', { error: error.message });
      throw error;
    }
    noteError(gift.id, error);
    throw fail(202, 'GIFT_SETTLING', 'The game is slow to confirm. This will finish by itself in a few minutes.');
  }
  return { gift: publicGift(getGift(gift.id)) };
}

// Finishes anything a slow or restarting game server left halfway.
async function reconcileGifts({ now = Date.now() } = {}) {
  const errors = [];
  for (const { id } of db.prepare("SELECT id FROM economy_dino_gifts WHERE status = 'pending' AND created_at_ms <= ?").all(now - EXPIRES_MS)) {
    advance(id, 'pending', 'returning', { outcome: 'expired', now });
  }
  // The first 30 seconds belong to the request that is still running.
  const open = db.prepare("SELECT id FROM economy_dino_gifts WHERE status IN ('escrowing','accepting','returning') AND (updated_at_ms <= ? OR outcome = 'expired') ORDER BY updated_at_ms LIMIT 50")
    .all(now - 30_000);
  for (const { id } of open) {
    const gift = getGift(id);
    try {
      if (gift.status === 'accepting') await deliver(gift);
      else if (gift.status === 'returning') await giveBack(gift);
      else if (await files.escrowExists(id)) advance(id, 'escrowing', 'pending', { now });
      else if (now - gift.created_at_ms >= SETTLE_MS && await files.storedExists(gift.sender_steam_id, gift.original_slot)) {
        advance(id, 'escrowing', 'failed', { error: 'The game never moved the dinosaur.', now });
      }
    } catch (error) {
      noteError(id, error);
      errors.push({ id, error: error.message });
    }
  }
  return { checked: open.length, errors };
}

function startGiftReconciler() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await reconcileGifts(); } catch (error) { console.warn('[dino-gifts]', error.message); } finally { running = false; }
  }, 30_000);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, listGifts, sendGift, decideGift, reconcileGifts, startGiftReconciler };

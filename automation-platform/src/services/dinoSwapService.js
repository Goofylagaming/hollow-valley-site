// Dino swaps: two friends trade one stored dinosaur each.
//   1. The starter picks a dinosaur. It is held in the marketplace escrow folder.
//   2. The friend offers one of theirs. It is held too.
//   3. The starter sees exactly what they get and agrees. Both change owner.
// Either player can stop before step 3, and an unanswered step ends after 7
// days. Then each held dinosaur goes back to its owner.
//
// Off unless DINO_SWAPS_ENABLED=true. Turning it off stops new swaps and new
// offers. Swaps already waiting can still be agreed or stopped.
// The website checks that the two players are friends before calling this.
const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const files = require('./parkedDinoFileService');
const escrow = require('./dinoEscrowMoves');
const dinoScrap = require('./dinoScrapService');
const { publicSnapshot } = require('./dinoMarketplaceService');

const MAX_OPEN_PER_PLAYER = 3;
const DAILY_START_LIMIT = 10;
const EXPIRES_MS = 7 * 24 * 60 * 60 * 1000;
// A game command that timed out may still run later, so wait this long before
// deciding that a dinosaur never left storage.
const SETTLE_MS = 10 * 60 * 1000;

const db = store.db;
// A leg is one player's dinosaur in a swap. Its id names the escrow file.
// Leg states: moving (leaving storage), held, settled (with its new or old
// owner), never (the game never took it).
db.exec(`
  CREATE TABLE IF NOT EXISTS economy_dino_swaps (
    id TEXT PRIMARY KEY,
    starter_steam_id TEXT NOT NULL,
    partner_steam_id TEXT NOT NULL,
    wanted_species TEXT,
    status TEXT NOT NULL,
    outcome TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_economy_dino_swaps_starter ON economy_dino_swaps(starter_steam_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_economy_dino_swaps_partner ON economy_dino_swaps(partner_steam_id, created_at_ms DESC);
  CREATE TABLE IF NOT EXISTS economy_dino_swap_legs (
    id TEXT PRIMARY KEY,
    swap_id TEXT NOT NULL,
    owner_steam_id TEXT NOT NULL,
    original_slot TEXT NOT NULL,
    state TEXT NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    snapshot_json TEXT NOT NULL,
    error TEXT,
    created_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_economy_dino_swap_legs_swap ON economy_dino_swap_legs(swap_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_dino_swap_legs_moving_slot
    ON economy_dino_swap_legs(owner_steam_id, original_slot) WHERE state = 'moving';
`);

// Swaps a request is working on right now, so the background check leaves them alone.
const busy = new Set();

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const SLOW = 'The game is slow to confirm. This will finish by itself in a few minutes.';

function enabled(env = process.env) {
  return String(env.DINO_SWAPS_ENABLED || '').toLowerCase() === 'true';
}

function assertEnabled() {
  if (!enabled()) throw fail(503, 'DINO_SWAPS_DISABLED', 'Dino swaps are not open yet.');
}

const getSwap = (id) => db.prepare('SELECT * FROM economy_dino_swaps WHERE id = ?').get(String(id || ''));
const legsOf = (id) => db.prepare("SELECT * FROM economy_dino_swap_legs WHERE swap_id = ? AND state != 'never' ORDER BY created_at_ms").all(id);
const setLeg = (id, state) => db.prepare('UPDATE economy_dino_swap_legs SET state = ?, error = NULL WHERE id = ?').run(state, id);
const noteError = (legId, error) => db.prepare('UPDATE economy_dino_swap_legs SET error = ? WHERE id = ?').run(String(error.message).slice(0, 500), legId);

// Moves a swap from one step to the next. False when something else moved it first.
function advance(id, from, to, { outcome = null, now = Date.now() } = {}) {
  return Number(db.prepare('UPDATE economy_dino_swaps SET status = ?, outcome = COALESCE(?, outcome), updated_at_ms = ? WHERE id = ? AND status = ?')
    .run(to, outcome, now, id, from).changes) === 1;
}

function publicSwap(swap) {
  const legs = legsOf(swap.id);
  const dinoOf = (steamId) => {
    const leg = legs.find((entry) => entry.owner_steam_id === steamId);
    if (!leg) return null;
    const { originalSlot, ...dino } = JSON.parse(leg.snapshot_json);
    return { offerId: leg.id, ...dino };
  };
  return {
    id: swap.id,
    starterSteamId: swap.starter_steam_id,
    partnerSteamId: swap.partner_steam_id,
    wantedSpecies: swap.wanted_species,
    status: swap.status,
    outcome: swap.outcome,
    starterDino: dinoOf(swap.starter_steam_id),
    partnerDino: dinoOf(swap.partner_steam_id),
    createdAt: new Date(swap.created_at_ms).toISOString(),
    expiresAt: new Date(swap.updated_at_ms + EXPIRES_MS).toISOString(),
  };
}

function listSwaps(steamId) {
  const steam = store.validateSteamId(steamId);
  const rows = db.prepare(`
    SELECT * FROM economy_dino_swaps
    WHERE (starter_steam_id = ? OR partner_steam_id = ?) AND status != 'failed'
    ORDER BY status IN ('done','returned'), updated_at_ms DESC LIMIT 30
  `).all(steam, steam);
  return { enabled: enabled(), swaps: rows.map(publicSwap) };
}

function validateRequest(steamId, slot, requestKey) {
  const key = String(requestKey || '');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw fail(400, 'INVALID_REQUEST', 'Invalid swap request.');
  return { steam: store.validateSteamId(steamId), slot: files.validateSlot(slot), key };
}

// A repeated request returns the swap it already made.
function earlierRequest({ steam, slot, key }, swapId = null) {
  const leg = db.prepare('SELECT * FROM economy_dino_swap_legs WHERE request_key = ?').get(key);
  if (!leg) return null;
  if (leg.owner_steam_id !== steam || leg.original_slot !== slot || (swapId && leg.swap_id !== swapId)) {
    throw fail(409, 'INVALID_REQUEST', 'That swap request was already used.');
  }
  return { duplicate: true, swap: publicSwap(getSwap(leg.swap_id)) };
}

async function snapshotOf(steam, slot) {
  dinoScrap.assertNotListed(steam, slot);
  dinoScrap.assertNotBeingScrapped(steam, slot);
  const snapshot = publicSnapshot(await files.readStoredDino(steam, slot), slot);
  // Reading took a moment. Look again right before the dinosaur is claimed.
  dinoScrap.assertNotListed(steam, slot);
  dinoScrap.assertNotBeingScrapped(steam, slot);
  return snapshot;
}

function addLeg(swapId, { steam, slot, key }, snapshot, now) {
  const id = randomUUID();
  db.prepare("INSERT INTO economy_dino_swap_legs (id, swap_id, owner_steam_id, original_slot, state, request_key, snapshot_json, created_at_ms) VALUES (?, ?, ?, ?, 'moving', ?, ?, ?)")
    .run(id, swapId, steam, slot, key, JSON.stringify(snapshot), now);
  return id;
}

// The game never took this leg's dinosaur. The starter's ends the swap, and
// the friend's puts the swap back to waiting for an offer.
function neverLeft(swap, leg, now) {
  setLeg(leg.id, 'never');
  advance(swap.id, swap.status, swap.status === 'sending' ? 'failed' : 'open', { now });
}

function nowHeld(swap, leg, now) {
  setLeg(leg.id, 'held');
  advance(swap.id, swap.status, swap.status === 'sending' ? 'open' : 'proposed', { now });
}

async function takeLeg(swapId, legId) {
  const swap = getSwap(swapId);
  const leg = legsOf(swapId).find((entry) => entry.id === legId);
  try {
    await files.moveStoredToEscrow({ listingId: leg.id, steamId: leg.owner_steam_id, slot: leg.original_slot });
  } catch (error) {
    if (error.code === 'DINO_FILE_NOT_FOUND') {
      neverLeft(swap, leg);
      throw fail(404, error.code, 'That dinosaur is no longer in your storage.');
    }
    // The move may still have happened. The background check finds out.
    noteError(leg.id, error);
    throw fail(202, 'SWAP_SETTLING', SLOW);
  }
  nowHeld(swap, leg);
}

async function whileBusy(id, work) {
  if (busy.has(id)) throw fail(409, 'SWAP_BUSY', 'This swap is being updated. Try again in a moment.');
  busy.add(id);
  try { return await work(); } finally { busy.delete(id); }
}

async function startSwap({ steamId, partnerSteamId, slot, wantedSpecies, requestKey, now = Date.now() }) {
  assertEnabled();
  const request = validateRequest(steamId, slot, requestKey);
  const partner = store.validateSteamId(partnerSteamId);
  if (request.steam === partner) throw fail(400, 'SWAP_WITH_SELF', 'You cannot swap with yourself.');
  const wanted = String(wantedSpecies || '').trim() || null;
  if (wanted && !/^[A-Za-z ]{2,40}$/.test(wanted)) throw fail(400, 'INVALID_REQUEST', 'Choose a species from the list.');
  const earlier = earlierRequest(request);
  if (earlier) return earlier;

  const snapshot = await snapshotOf(request.steam, request.slot);
  // From here to the insert nothing awaits, so the limits can't be raced.
  const raced = earlierRequest(request);
  if (raced) return raced;
  const count = (where, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM economy_dino_swaps WHERE ${where}`).get(...args).n;
  if (count("starter_steam_id = ? AND status NOT IN ('done','returned','failed')", request.steam) >= MAX_OPEN_PER_PLAYER) {
    throw fail(409, 'SWAP_LIMIT', `You can have ${MAX_OPEN_PER_PLAYER} swaps waiting at once. Finish or stop one first.`);
  }
  if (count("starter_steam_id = ? AND status != 'failed' AND created_at_ms > ?", request.steam, now - 24 * 60 * 60 * 1000) >= DAILY_START_LIMIT) {
    throw fail(429, 'SWAP_LIMIT', `You can start ${DAILY_START_LIMIT} swaps a day.`);
  }
  const id = randomUUID();
  let legId;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("INSERT INTO economy_dino_swaps (id, starter_steam_id, partner_steam_id, wanted_species, status, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, 'sending', ?, ?)")
      .run(id, request.steam, partner, wanted, now, now);
    legId = addLeg(id, request, snapshot, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  await whileBusy(id, () => takeLeg(id, legId));
  return { duplicate: false, swap: publicSwap(getSwap(id)) };
}

function swapFor(steamId, swapId, role) {
  const steam = store.validateSteamId(steamId);
  const swap = getSwap(swapId);
  const actual = swap?.starter_steam_id === steam ? 'starter' : swap?.partner_steam_id === steam ? 'partner' : null;
  if (!actual || (role && role !== actual)) throw fail(404, 'SWAP_NOT_FOUND', 'Swap not found.');
  return { swap, role: actual };
}

const moved = () => fail(409, 'SWAP_CHANGED', 'This swap has changed. Refresh the page to see where it is now.');

async function offerDino({ steamId, swapId, slot, requestKey, now = Date.now() }) {
  assertEnabled();
  const { swap } = swapFor(steamId, swapId, 'partner');
  const request = validateRequest(steamId, slot, requestKey);
  const earlier = earlierRequest(request, swap.id);
  if (earlier) return earlier;
  return whileBusy(swap.id, async () => {
    if (getSwap(swap.id).status !== 'open') throw moved();
    const snapshot = await snapshotOf(request.steam, request.slot);
    if (!advance(swap.id, 'open', 'answering', { now })) throw moved();
    const legId = addLeg(swap.id, request, snapshot, now);
    await takeLeg(swap.id, legId);
    return { duplicate: false, swap: publicSwap(getSwap(swap.id)) };
  });
}

// Hands each held dinosaur over (swapping) or back (returning). Every leg is
// recorded as it lands, so a repeat only does what is left.
async function finish(swap) {
  for (const leg of legsOf(swap.id).filter((entry) => entry.state === 'held')) {
    try {
      if (swap.status === 'swapping') {
        const steamId = leg.owner_steam_id === swap.starter_steam_id ? swap.partner_steam_id : swap.starter_steam_id;
        await escrow.deliver({ escrowId: leg.id, steamId, prefix: 'swap' });
      } else {
        await escrow.giveBack({ escrowId: leg.id, ownerSteamId: leg.owner_steam_id, originalSlot: leg.original_slot, prefix: 'swap' });
      }
    } catch (error) {
      noteError(leg.id, error);
      throw error;
    }
    setLeg(leg.id, 'settled');
  }
  if (swap.status === 'swapping') advance(swap.id, 'swapping', 'done', { outcome: 'swapped' });
  else advance(swap.id, 'returning', 'returned');
}

// offerId is the friend's dinosaur the starter was looking at when they agreed.
async function agreeSwap({ steamId, swapId, offerId }) {
  const { swap } = swapFor(steamId, swapId, 'starter');
  return whileBusy(swap.id, async () => {
    const offered = legsOf(swap.id).find((leg) => leg.owner_steam_id === swap.partner_steam_id);
    if (!offered || offered.id !== offerId || !advance(swap.id, 'proposed', 'swapping')) throw moved();
    try {
      await finish(getSwap(swap.id));
    } catch (error) {
      if (Number.isInteger(error.status) && legsOf(swap.id).every((leg) => leg.state === 'held')) {
        // Refused before anything moved, for example a full storage.
        advance(swap.id, 'swapping', 'proposed');
        throw error;
      }
      throw fail(202, 'SWAP_SETTLING', SLOW);
    }
    return { swap: publicSwap(getSwap(swap.id)) };
  });
}

async function stopSwap({ steamId, swapId }) {
  const { swap, role } = swapFor(steamId, swapId);
  return whileBusy(swap.id, async () => {
    const outcome = role === 'starter' ? 'cancelled' : 'declined';
    if (!advance(swap.id, 'open', 'returning', { outcome }) && !advance(swap.id, 'proposed', 'returning', { outcome })) throw moved();
    try { await finish(getSwap(swap.id)); } catch { throw fail(202, 'SWAP_SETTLING', SLOW); }
    return { swap: publicSwap(getSwap(swap.id)) };
  });
}

// Ends old swaps and finishes anything a slow or restarting game left halfway.
async function reconcileSwaps({ now = Date.now() } = {}) {
  const errors = [];
  for (const { id, status } of db.prepare("SELECT id, status FROM economy_dino_swaps WHERE status IN ('open','proposed') AND updated_at_ms <= ?").all(now - EXPIRES_MS)) {
    if (!busy.has(id)) advance(id, status, 'returning', { outcome: 'expired', now });
  }
  const unfinished = db.prepare("SELECT id FROM economy_dino_swaps WHERE status IN ('sending','answering','swapping','returning') ORDER BY updated_at_ms LIMIT 50").all();
  for (const { id } of unfinished) {
    if (busy.has(id)) continue;
    try {
      await whileBusy(id, async () => {
        const swap = getSwap(id);
        if (['swapping', 'returning'].includes(swap.status)) return finish(swap);
        if (!['sending', 'answering'].includes(swap.status)) return;
        const leg = legsOf(id).find((entry) => entry.state === 'moving');
        // No leg at all: the service stopped between the two writes of an offer.
        if (!leg) { advance(id, 'answering', 'open', { now }); return; }
        if (await files.escrowExists(leg.id)) nowHeld(swap, leg, now);
        else if (now - leg.created_at_ms >= SETTLE_MS && await files.storedExists(leg.owner_steam_id, leg.original_slot)) neverLeft(swap, leg, now);
      });
    } catch (error) {
      errors.push({ id, error: error.message });
    }
  }
  return { checked: unfinished.length, errors };
}

function startSwapReconciler() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await reconcileSwaps(); } catch (error) { console.warn('[dino-swaps]', error.message); } finally { running = false; }
  }, 30_000);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, listSwaps, startSwap, offerDino, agreeSwap, stopSwap, reconcileSwaps, startSwapReconciler };

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.DINO_GIFTS_ENABLED = 'true';

const ANNA = '76561198000000011';
const BEN = '76561198000000012';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// A small stand-in for the game's storage: owner:slot -> dinosaur, plus escrow.
const stored = new Map();
const escrow = new Map();
let fault = null; // called before each move; may throw, or return 'after' to fail once the move is done
const err = (code, message = code) => Object.assign(new Error(message), { code });
async function move(name, work) {
  const when = fault?.(name);
  const result = work();
  if (when === 'after') throw err('TRANSFER_UNCERTAIN', 'timed out');
  return result;
}
const filesPath = require.resolve('../src/services/parkedDinoFileService');
require.cache[filesPath] = { id: filesPath, filename: filesPath, loaded: true, exports: {
  validateSlot: (slot) => { if (!/^[A-Za-z0-9_-]{1,80}$/.test(slot)) throw new Error('Invalid DinoStorage slot'); return slot; },
  readStoredDino: async (steam, slot) => { const dino = stored.get(`${steam}:${slot}`); if (!dino) throw err('DINO_FILE_NOT_FOUND'); return dino; },
  storedExists: async (steam, slot) => stored.has(`${steam}:${slot}`),
  escrowExists: async (id) => escrow.has(id),
  moveStoredToEscrow: ({ listingId, steamId, slot }) => move('escrow', () => {
    const key = `${steamId}:${slot}`;
    if (!stored.has(key)) throw err('DINO_FILE_NOT_FOUND');
    escrow.set(listingId, stored.get(key)); stored.delete(key);
  }),
  transferEscrowToStored: ({ listingId, buyerSteamId, buyerSlot }) => move('transfer', () => {
    if (!escrow.has(listingId)) throw err('TRANSFER_UNCERTAIN');
    if (stored.has(`${buyerSteamId}:${buyerSlot}`)) throw err('DINO_TARGET_EXISTS');
    stored.set(`${buyerSteamId}:${buyerSlot}`, escrow.get(listingId)); escrow.delete(listingId);
  }),
  restoreEscrowToSeller: ({ listingId, sellerSteamId, sellerSlot }) => move('restore', () => {
    if (!escrow.has(listingId)) throw err('TRANSFER_UNCERTAIN');
    if (stored.has(`${sellerSteamId}:${sellerSlot}`)) throw err('DINO_TARGET_EXISTS');
    stored.set(`${sellerSteamId}:${sellerSlot}`, escrow.get(listingId)); escrow.delete(listingId);
  }),
} };

const store = require('../src/services/economyStore');
const requests = require('../src/services/automationStore');
const gifts = require('../src/services/dinoGiftService');
const market = require('../src/services/dinoMarketplaceService');
test.after(() => store.db.close());

const dino = (name = 'Triceratops') => ({ classPath: `/Game/BP_${name}.BP_${name}_C`, growth: 0.8, isFemale: true, isPrime: false, mutations: {} });
let n = 0;
function reset() {
  stored.clear(); escrow.clear(); fault = null;
  store.db.exec('DELETE FROM economy_dino_gifts');
  stored.set(`${ANNA}:a`, dino());
}
const send = (extra = {}) => gifts.sendGift({ senderSteamId: ANNA, recipientSteamId: BEN, slot: 'a', requestKey: `gift:test:${n += 1}`, ...extra });
const owned = (steam) => [...stored.keys()].filter((key) => key.startsWith(steam)).length;

test('a gift is held, then moves to the friend when accepted, once', async () => {
  reset();
  const first = await send({ requestKey: 'gift:test:same' });
  assert.equal(first.gift.status, 'pending');
  assert.equal(first.gift.dino.species, 'Triceratops');
  assert.deepEqual([owned(ANNA), owned(BEN), escrow.size], [0, 0, 1]);
  assert.equal((await send({ requestKey: 'gift:test:same' })).duplicate, true);
  const { id } = first.gift;
  // The sender can't accept it, the friend can't cancel it, a stranger sees nothing.
  await assert.rejects(gifts.decideGift({ steamId: ANNA, giftId: id, decision: 'accept' }), { status: 404 });
  await assert.rejects(gifts.decideGift({ steamId: BEN, giftId: id, decision: 'cancel' }), { status: 404 });
  await assert.rejects(gifts.decideGift({ steamId: '76561198000000099', giftId: id, decision: 'accept' }), { status: 404 });
  assert.equal((await gifts.decideGift({ steamId: BEN, giftId: id, decision: 'accept' })).gift.status, 'accepted');
  assert.deepEqual([owned(ANNA), owned(BEN), escrow.size], [0, 1, 0]);
  await assert.rejects(gifts.decideGift({ steamId: ANNA, giftId: id, decision: 'cancel' }), { status: 409 });
});

test('declined, cancelled and unanswered gifts go back, even if the slot was reused', async () => {
  reset();
  const declined = await send();
  assert.equal((await gifts.decideGift({ steamId: BEN, giftId: declined.gift.id, decision: 'decline' })).gift.outcome, 'declined');
  assert.ok(stored.has(`${ANNA}:a`));
  const cancelled = await send();
  stored.set(`${ANNA}:a`, dino('Carnotaurus'));
  assert.equal((await gifts.decideGift({ steamId: ANNA, giftId: cancelled.gift.id, decision: 'cancel' })).gift.outcome, 'cancelled');
  assert.equal(owned(ANNA), 2);
  const now = Date.now();
  const old = await send({ now: now - 8 * DAY });
  await gifts.reconcileGifts({ now });
  const row = gifts.listGifts(ANNA).outgoing.find((gift) => gift.id === old.gift.id);
  assert.deepEqual([row.status, row.outcome], ['returned', 'expired']);
  assert.deepEqual([owned(ANNA), escrow.size], [2, 0]);
});

test('a slow game never loses or copies the dinosaur', async () => {
  reset();
  const later = () => Date.now() + MIN;
  fault = () => 'after';
  await assert.rejects(send(), { status: 202 });
  fault = null;
  await gifts.reconcileGifts({ now: later() });
  const [gift] = gifts.listGifts(BEN).incoming;
  assert.equal(gift.status, 'pending');
  // The transfer finishes but its answer is lost. The dinosaur is there once.
  fault = () => 'after';
  assert.equal((await gifts.decideGift({ steamId: BEN, giftId: gift.id, decision: 'accept' })).gift.status, 'accepted');
  assert.deepEqual([owned(ANNA), owned(BEN), escrow.size], [0, 1, 0]);

  reset();
  const second = (await send()).gift;
  fault = () => { throw err('TRANSFER_UNCERTAIN', 'game offline'); };
  await assert.rejects(gifts.decideGift({ steamId: BEN, giftId: second.id, decision: 'accept' }), { status: 202 });
  await assert.rejects(gifts.decideGift({ steamId: ANNA, giftId: second.id, decision: 'cancel' }), { status: 409 });
  fault = null;
  await gifts.reconcileGifts({ now: later() });
  assert.deepEqual([owned(ANNA), owned(BEN), escrow.size], [0, 1, 0]);
});

test('a gift the game never moved stays with the sender, but only after 10 minutes', async () => {
  reset();
  fault = () => { throw err('TRANSFER_UNCERTAIN', 'game offline'); };
  await assert.rejects(send(), { status: 202 });
  await gifts.reconcileGifts({ now: Date.now() + 5 * MIN });
  await assert.rejects(send(), { code: 'GIFT_PENDING' });
  await gifts.reconcileGifts({ now: Date.now() + 11 * MIN });
  fault = null;
  assert.equal((await send()).gift.status, 'pending');
});

test('a full storage leaves the gift waiting', async () => {
  reset();
  const { gift } = await send();
  fault = () => { throw Object.assign(new Error('Storage full'), { status: 409 }); };
  await assert.rejects(gifts.decideGift({ steamId: BEN, giftId: gift.id, decision: 'accept' }), /Storage full/);
  assert.equal(gifts.listGifts(BEN).incoming[0].status, 'pending');
});

test('limits, switch and dinosaurs being scrapped', async () => {
  reset();
  await assert.rejects(send({ recipientSteamId: ANNA }), { code: 'GIFT_TO_SELF' });
  requests.createRequest({ id: 'scrap-1', kind: 'dino_scrap', steamId: ANNA, status: 'unknown', details: { payment: { slot: 'a' } }, message: 'x' });
  await assert.rejects(send(), { code: 'DINO_SCRAP_PENDING' });
  process.env.P2P_MARKETPLACE_WRITE_ENABLED = 'true';
  await assert.rejects(market.createDinoListing({ sellerSteamId: ANNA, slot: 'a', price: 5, idempotencyKey: 'list:test:1' }), { code: 'DINO_SCRAP_PENDING' });
  requests.updateRequest('scrap-1', { status: 'failed', message: 'x' });
  for (const slot of ['a', 'b', 'c']) { stored.set(`${ANNA}:${slot}`, dino()); await send({ slot }); }
  stored.set(`${ANNA}:d`, dino());
  await assert.rejects(send({ slot: 'd' }), { status: 429 });
  process.env.DINO_GIFTS_ENABLED = 'false';
  await assert.rejects(send({ slot: 'd' }), { status: 503 });
  // Gifts already sent can still be answered while the switch is off.
  const waiting = gifts.listGifts(BEN);
  assert.equal(waiting.enabled, false);
  assert.equal((await gifts.decideGift({ steamId: BEN, giftId: waiting.incoming[0].id, decision: 'accept' })).gift.status, 'accepted');
  process.env.DINO_GIFTS_ENABLED = 'true';
});

test('past prices group similar dinosaurs and ignore old or unsold ones', () => {
  store.ensureWallet(ANNA);
  const add = (price, status, soldAt, snapshot = {}) => store.db.prepare(`INSERT INTO economy_dino_listings
    (id, seller_steam_id, original_slot, price, status, idempotency_key, snapshot_json, sold_at) VALUES (?,?,?,?,?,?,?,datetime('now', ?))`)
    .run(`l${n += 1}`, ANNA, `s${n}`, price, status, `k${n}`, JSON.stringify({ species: 'Triceratops', growth: 0.8, isPrime: false, ...snapshot }), soldAt);
  add(100, 'sold', '-1 day'); add(300, 'sold', '-2 days'); add(900, 'sold', '-3 days');
  add(5, 'sold', '-100 days'); add(7, 'cancelled', '-1 day'); add(5000, 'sold', '-1 day', { isPrime: true });
  const prices = market.priceHistory().map(({ lastSoldAt, ...rest }) => rest);
  assert.deepEqual(prices, [
    { species: 'Triceratops', tier: 'high', sold: 3, low: 100, median: 300, high: 900 },
    { species: 'Triceratops', tier: 'prime', sold: 1, low: 5000, median: 5000, high: 5000 },
  ]);
});

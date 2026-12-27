const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SELLER = '76561198000000201';
const ALICE = '76561198000000202';
const BOB = '76561198000000203';
const STAFF = '76561198000000299';
const ON = { AUCTIONS_ENABLED: 'true', AUCTION_SELLER_FEE_PERCENT: '5', AUCTION_DURATION_MINUTES: '60', AUCTION_ANTI_SNIPE_SECONDS: '120' };
const T0 = Date.parse('2026-12-06T06:00:00Z');
const MIN = 60 * 1000;

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-auction-'));
  const oldDbPath = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = [
    '../src/services/auctionService',
    '../src/services/economyStore',
    '../src/services/dinoScrapService',
    '../src/services/automationStore',
    '../src/services/auditService',
    '../src/services/parkedDinoFileService',
  ];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const files = require('../src/services/parkedDinoFileService');
  const calls = [];
  const fake = { escrow: new Set(), stored: new Map([[`${SELLER}:slot1`, { classPath: '/Game/BP_Carnotaurus.BP_Carnotaurus_C', growth: 1, isFemale: true, isPrime: true, mutations: { a: 'Hematophagy' } }]]) };
  files.readStoredDino = async (steam, slot) => {
    const dino = fake.stored.get(`${steam}:${slot}`);
    if (!dino) { const e = new Error('no parked dino'); e.code = 'DINO_FILE_NOT_FOUND'; throw e; }
    return dino;
  };
  files.moveStoredToEscrow = async ({ listingId, steamId, slot }) => {
    calls.push(['escrow', listingId, steamId, slot]);
    fake.escrow.add(listingId); fake.stored.delete(`${steamId}:${slot}`);
  };
  files.transferEscrowToStored = async ({ listingId, buyerSteamId, buyerSlot }) => {
    calls.push(['transfer', listingId, buyerSteamId, buyerSlot]);
    if (fake.transferError) throw fake.transferError;
    fake.escrow.delete(listingId); fake.stored.set(`${buyerSteamId}:${buyerSlot}`, { delivered: listingId });
  };
  files.restoreEscrowToSeller = async ({ listingId, sellerSteamId, sellerSlot }) => {
    calls.push(['restore', listingId, sellerSteamId, sellerSlot]);
    fake.escrow.delete(listingId); fake.stored.set(`${sellerSteamId}:${sellerSlot}`, { restored: listingId });
  };
  files.escrowExists = async (id) => fake.escrow.has(id);
  files.storedExists = async (steam, slot) => fake.stored.has(`${steam}:${slot}`);
  const auctions = require('../src/services/auctionService');
  const store = require('../src/services/economyStore');
  t.after(() => {
    try { store.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (oldDbPath === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { auctions, store, calls, fake };
}

let n = 0;
const key = () => `auction-test-key-${++n}`;

function fund(store, steamId, amount) {
  store.applyWalletTransaction({ steamId, amount, kind: 'admin_credit', reason: 'test', idempotencyKey: `fund-${steamId}-${++n}` });
}
const balance = (store, steamId) => Number(store.getWallet(steamId).balance);

function exclusiveSkin(store, owner, id = 'gold-rex') {
  store.ensureWallet(owner);
  store.db.prepare(`INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, exclusive)
    VALUES (?, 'Tyrannosaurus', 'Gold Rex', '{}', 1, 0, 1)`).run(id);
  store.db.prepare("INSERT INTO economy_skin_grants (steam_id, preset_id, note) VALUES (?, ?, 'Event prize')").run(owner, id);
  return id;
}

function skinAuction(auctions, opts = {}) {
  return auctions.createAuction({
    sellerSteamId: SELLER, itemType: 'skin', presetId: 'gold-rex', startPrice: 100,
    idempotencyKey: key(), now: T0, env: ON, ...opts,
  });
}

test('auctions are refused while the flag is off', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  await assert.rejects(skinAuction(auctions, { env: {} }), (e) => e.status === 403 && e.code === 'AUCTIONS_DISABLED');
  assert.equal(auctions.state(null, { env: {} }).enabled, false);
  assert.equal(store.hasSkinGrant(SELLER, 'gold-rex'), true);
});

test('a skin auction holds bids, refunds the outbid bidder and pays the seller minus the fee', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  fund(store, ALICE, 1000); fund(store, BOB, 1000);
  const { auction } = await skinAuction(auctions);
  assert.equal(auction.status, 'active');
  assert.equal(store.hasSkinGrant(SELLER, 'gold-rex'), false, 'skin is held while the auction runs');

  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 100, now: T0 + MIN, env: ON });
  assert.equal(balance(store, ALICE), 900);
  await assert.rejects(() => Promise.resolve().then(() => auctions.placeBid({ bidderSteamId: BOB, auctionId: auction.id, amount: 104, now: T0 + 2 * MIN, env: ON })),
    (e) => e.code === 'BID_TOO_LOW' && e.payload.minimumBid === 105);
  const bob = auctions.placeBid({ bidderSteamId: BOB, auctionId: auction.id, amount: 200, now: T0 + 2 * MIN, env: ON });
  assert.equal(bob.auction.highBid, 200);
  assert.equal(balance(store, ALICE), 1000, 'outbid coins return immediately');
  assert.equal(balance(store, BOB), 800);

  const result = await auctions.settleDue({ now: T0 + 61 * MIN, env: ON });
  assert.equal(result.settled, 1);
  const done = auctions.getAuction(auction.id, { viewerSteamId: SELLER });
  assert.equal(done.status, 'sold');
  assert.equal(done.sellerPayout, 190);
  assert.equal(balance(store, SELLER), 190);
  assert.equal(balance(store, BOB), 800);
  assert.equal(store.hasSkinGrant(BOB, 'gold-rex'), true);
  assert.equal(store.hasSkinGrant(SELLER, 'gold-rex'), false);
  assert.equal(auctions.getAuction(auction.id, { viewerSteamId: BOB }).youWon, true);
});

test('a bid in the last two minutes extends the auction', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  fund(store, ALICE, 1000);
  const { auction } = await skinAuction(auctions);
  const late = T0 + 59 * MIN + 30 * 1000;
  const bid = auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 150, now: late, env: ON });
  assert.equal(bid.extended, true);
  assert.equal(bid.auction.endsAt, new Date(late + 120 * 1000).toISOString());
  assert.equal((await auctions.settleDue({ now: T0 + 60 * MIN + 1000, env: ON })).settled, 0);
  assert.equal((await auctions.settleDue({ now: late + 121 * 1000, env: ON })).settled, 1);
});

test('a hidden reserve that is not met returns the skin and refunds the high bid', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  fund(store, ALICE, 1000);
  const { auction } = await skinAuction(auctions, { reservePrice: 500 });
  const publicView = auctions.getAuction(auction.id, { viewerSteamId: ALICE });
  assert.equal(publicView.hasReserve, true);
  assert.equal(publicView.reservePrice, undefined, 'reserve stays hidden from bidders');
  assert.equal(auctions.getAuction(auction.id, { viewerSteamId: SELLER }).reservePrice, 500);
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 300, now: T0 + MIN, env: ON });
  await auctions.settleDue({ now: T0 + 61 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'unsold');
  assert.equal(balance(store, ALICE), 1000);
  assert.equal(store.hasSkinGrant(SELLER, 'gold-rex'), true);
  assert.equal(store.getSkinGrant(SELLER, 'gold-rex').note, 'Event prize');
});

test('a bid at the buy-now price ends the auction and never charges more than buy-now', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  fund(store, ALICE, 5000);
  const { auction } = await skinAuction(auctions, { buyNowPrice: 1000 });
  const bid = auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 3000, now: T0 + MIN, env: ON });
  assert.equal(bid.boughtOutright, true);
  assert.equal(bid.price, 1000);
  assert.equal(balance(store, ALICE), 4000);
  assert.equal((await auctions.settleDue({ now: T0 + MIN, env: ON })).settled, 1);
  assert.equal(auctions.getAuction(auction.id).status, 'sold');
  assert.equal(balance(store, SELLER), 950);
});

test('an auction with no bids returns the item', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  const { auction } = await skinAuction(auctions);
  await auctions.settleDue({ now: T0 + 61 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'unsold');
  assert.equal(store.hasSkinGrant(SELLER, 'gold-rex'), true);
});

test('bids are checked: own auction, already highest, not enough coin, ended', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  fund(store, SELLER, 1000); fund(store, ALICE, 120);
  const { auction } = await skinAuction(auctions);
  const bid = (who, amount, at = T0 + MIN) => Promise.resolve().then(() => auctions.placeBid({ bidderSteamId: who, auctionId: auction.id, amount, now: at, env: ON }));
  await assert.rejects(bid(SELLER, 200), (e) => e.code === 'OWN_AUCTION');
  await bid(ALICE, 100);
  await assert.rejects(bid(ALICE, 120), (e) => e.code === 'ALREADY_HIGHEST');
  fund(store, BOB, 50);
  await assert.rejects(bid(BOB, 200), (e) => e.code === 'INSUFFICIENT_FUNDS');
  assert.equal(balance(store, BOB), 50);
  assert.equal(balance(store, ALICE), 20, 'a failed bid leaves the high bid untouched');
  await assert.rejects(bid(BOB, 200, T0 + 61 * MIN), (e) => e.code === 'AUCTION_ENDED');
});

test('skins still sold in the store cannot be auctioned; retired store skins can', async (t) => {
  const { auctions, store } = load(t);
  store.ensureWallet(SELLER);
  store.db.prepare("INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, price) VALUES ('store-skin','Rex','Store','{}',1,1,500)").run();
  store.db.prepare("INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, price) VALUES ('retired-skin','Rex','Retired','{}',1,0,500)").run();
  store.db.prepare("INSERT INTO economy_skin_unlocks (steam_id, preset_id, purchase_price) VALUES (?, 'store-skin', 500)").run(SELLER);
  store.db.prepare("INSERT INTO economy_skin_unlocks (steam_id, preset_id, purchase_price, unlocked_at) VALUES (?, 'retired-skin', 500, '2026-01-01 00:00:00')").run(SELLER);
  await assert.rejects(skinAuction(auctions, { presetId: 'store-skin' }), (e) => e.code === 'SKIN_STILL_IN_STORE');
  await assert.rejects(skinAuction(auctions, { presetId: 'nope' }), (e) => e.code === 'SKIN_NOT_FOUND');
  const { auction } = await skinAuction(auctions, { presetId: 'retired-skin' });
  assert.equal(store.hasSkinUnlock(SELLER, 'retired-skin'), false);
  await auctions.settleDue({ now: T0 + 61 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'unsold');
  assert.equal(store.hasSkinUnlock(SELLER, 'retired-skin'), true);
  const restored = store.db.prepare("SELECT purchase_price, unlocked_at FROM economy_skin_unlocks WHERE steam_id = ? AND preset_id = 'retired-skin'").get(SELLER);
  assert.deepEqual({ ...restored }, { purchase_price: 500, unlocked_at: '2026-01-01 00:00:00' });
});

test('a parked dinosaur moves through escrow to the winner', async (t) => {
  const { auctions, store, calls } = load(t);
  fund(store, ALICE, 1000);
  const { auction } = await auctions.createAuction({ sellerSteamId: SELLER, itemType: 'dino', slot: 'slot1', startPrice: 300, idempotencyKey: key(), now: T0, env: ON });
  assert.equal(auction.status, 'active');
  assert.equal(auction.item.species, 'Carnotaurus');
  assert.equal(auction.item.isPrime, true);
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 400, now: T0 + MIN, env: ON });
  await auctions.settleDue({ now: T0 + 62 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'sold');
  assert.deepEqual(calls.map((c) => c[0]), ['escrow', 'transfer']);
  assert.equal(calls[1][2], ALICE);
  assert.equal(calls[1][3], auctions._test.auctionSlot(auction.id));
  assert.equal(balance(store, SELLER), 380);
});

test('a failed dinosaur delivery refunds the winner and returns the dinosaur', async (t) => {
  const { auctions, store, calls, fake } = load(t);
  fund(store, ALICE, 1000);
  const { auction } = await auctions.createAuction({ sellerSteamId: SELLER, itemType: 'dino', slot: 'slot1', startPrice: 300, idempotencyKey: key(), now: T0, env: ON });
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 400, now: T0 + MIN, env: ON });
  const error = new Error('target slot occupied'); error.code = 'DINO_TARGET_EXISTS';
  fake.transferError = error;
  await auctions.settleDue({ now: T0 + 62 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'failed');
  assert.equal(balance(store, ALICE), 1000);
  assert.equal(balance(store, SELLER), 0);
  assert.deepEqual(calls.map((c) => c[0]), ['escrow', 'transfer', 'restore']);
});

test('an uncertain dinosaur delivery keeps the coins held for staff to resolve', async (t) => {
  const { auctions, store, fake } = load(t);
  fund(store, ALICE, 1000);
  const { auction } = await auctions.createAuction({ sellerSteamId: SELLER, itemType: 'dino', slot: 'slot1', startPrice: 300, idempotencyKey: key(), now: T0, env: ON });
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 400, now: T0 + MIN, env: ON });
  const error = new Error('timed out'); error.code = 'TRANSFER_UNCERTAIN';
  fake.transferError = error;
  await auctions.settleDue({ now: T0 + 62 * MIN, env: ON });
  assert.equal(auctions.listForStaff()[0].status, 'transfer_uncertain');
  assert.equal(balance(store, ALICE), 600);
  assert.equal(balance(store, SELLER), 0);
});

test('a seller can cancel before any bid, not after', async (t) => {
  const { auctions, store, calls } = load(t);
  fund(store, ALICE, 1000);
  const first = await auctions.createAuction({ sellerSteamId: SELLER, itemType: 'dino', slot: 'slot1', startPrice: 300, idempotencyKey: key(), now: T0, env: ON });
  await auctions.cancelAuction({ sellerSteamId: SELLER, auctionId: first.auction.id, env: ON });
  assert.equal(auctions.getAuction(first.auction.id).status, 'cancelled');
  assert.deepEqual(calls.map((c) => c[0]), ['escrow', 'restore']);

  exclusiveSkin(store, SELLER);
  const second = await skinAuction(auctions);
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: second.auction.id, amount: 100, now: T0 + MIN, env: ON });
  await assert.rejects(auctions.cancelAuction({ sellerSteamId: SELLER, auctionId: second.auction.id, env: ON }), (e) => e.code === 'AUCTION_HAS_BIDS');
  await assert.rejects(auctions.cancelAuction({ sellerSteamId: ALICE, auctionId: second.auction.id, env: ON }), (e) => e.code === 'AUCTION_NOT_FOUND');
});

test('a staff skin auction grants the winner and removes the coins from circulation', async (t) => {
  const { auctions, store } = load(t);
  store.ensureWallet(STAFF);
  store.db.prepare("INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, price) VALUES ('event-skin','Rex','Event','{}',1,1,800)").run();
  fund(store, ALICE, 2000);
  const { auction } = await auctions.createAuction({ sellerSteamId: STAFF, itemType: 'skin', presetId: 'event-skin', startPrice: 500, staff: true, idempotencyKey: key(), now: T0, env: ON });
  assert.equal(auction.seller.staff, true);
  assert.equal(auction.feePercent, 0);
  auctions.placeBid({ bidderSteamId: ALICE, auctionId: auction.id, amount: 900, now: T0 + MIN, env: ON });
  await auctions.settleDue({ now: T0 + 61 * MIN, env: ON });
  assert.equal(auctions.getAuction(auction.id).status, 'sold');
  assert.equal(store.hasSkinGrant(ALICE, 'event-skin'), true);
  assert.equal(balance(store, STAFF), 0);
  assert.equal(balance(store, ALICE), 1100);
  const preset = store.getSkinPreset('event-skin');
  assert.equal(preset.published, true, 'the store listing is unchanged');
});

test('prices are validated and sellers are limited to three open auctions', async (t) => {
  const { auctions, store } = load(t);
  for (const id of ['s1', 's2', 's3', 's4']) exclusiveSkin(store, SELLER, id);
  await assert.rejects(skinAuction(auctions, { presetId: 's1', startPrice: 0 }), (e) => e.code === 'INVALID_PRICE');
  await assert.rejects(skinAuction(auctions, { presetId: 's1', buyNowPrice: 50 }), (e) => e.code === 'INVALID_PRICE');
  await assert.rejects(skinAuction(auctions, { presetId: 's1', reservePrice: 900, buyNowPrice: 500 }), (e) => e.code === 'INVALID_PRICE');
  for (const id of ['s1', 's2', 's3']) await skinAuction(auctions, { presetId: id });
  await assert.rejects(skinAuction(auctions, { presetId: 's4' }), (e) => e.code === 'AUCTION_LIMIT');
});

test('repeating a create request returns the same auction', async (t) => {
  const { auctions, store } = load(t);
  exclusiveSkin(store, SELLER);
  const k = key();
  const first = await skinAuction(auctions, { idempotencyKey: k });
  const second = await skinAuction(auctions, { idempotencyKey: k });
  assert.equal(second.duplicate, true);
  assert.equal(second.auction.id, first.auction.id);
});

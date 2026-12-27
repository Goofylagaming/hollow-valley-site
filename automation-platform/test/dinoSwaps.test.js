const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.DINO_SWAPS_ENABLED = 'true';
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
const swaps = require('../src/services/dinoSwapService');
const gifts = require('../src/services/dinoGiftService');
const scrap = require('../src/services/dinoScrapService');
test.after(() => store.db.close());

const dino = (name) => ({ classPath: `/Game/BP_${name}.BP_${name}_C`, growth: 0.8, isFemale: true, isPrime: false, mutations: {} });
let n = 0;
function reset() {
  stored.clear(); escrow.clear(); fault = null;
  store.db.exec('DELETE FROM economy_dino_swaps; DELETE FROM economy_dino_swap_legs; DELETE FROM economy_dino_gifts');
  stored.set(`${ANNA}:a`, dino('Triceratops'));
  stored.set(`${BEN}:b`, dino('Carnotaurus'));
}
const start = (extra = {}) => swaps.startSwap({ steamId: ANNA, partnerSteamId: BEN, slot: 'a', requestKey: `swap:test:${n += 1}`, ...extra });
const offer = (swap, extra = {}) => swaps.offerDino({ steamId: BEN, swapId: swap.id, slot: 'b', requestKey: `swap:test:${n += 1}`, ...extra });
const agree = (swap, extra = {}) => swaps.agreeSwap({ steamId: ANNA, swapId: swap.id, offerId: swap.partnerDino?.offerId, ...extra });
const stop = (steamId, swap) => swaps.stopSwap({ steamId, swapId: swap.id });
const names = (steam) => [...stored].filter(([key]) => key.startsWith(steam)).map(([, value]) => /BP_(\w+)\./.exec(value.classPath)[1]).sort().join();
const state = () => [names(ANNA), names(BEN), escrow.size];
const only = (steam = ANNA) => swaps.listSwaps(steam).swaps[0];
const later = (ms = MIN) => ({ now: Date.now() + ms });
const HOME = ['Triceratops', 'Carnotaurus', 0];
const SWAPPED = ['Carnotaurus', 'Triceratops', 0];

test('both dinosaurs are held, then change owner once the starter agrees', async () => {
  reset();
  const { swap } = await start({ requestKey: 'swap:test:same', wantedSpecies: 'Carnotaurus' });
  assert.deepEqual([swap.status, swap.starterDino.species, swap.partnerDino, swap.wantedSpecies], ['open', 'Triceratops', null, 'Carnotaurus']);
  assert.equal((await start({ requestKey: 'swap:test:same' })).duplicate, true);
  assert.deepEqual(state(), ['', 'Carnotaurus', 1]);
  await assert.rejects(agree(swap), { status: 409 });
  await assert.rejects(offer(swap, { steamId: ANNA }), { status: 404 });
  const offered = (await offer(swap, { requestKey: 'swap:test:offer' })).swap;
  assert.equal(offered.status, 'proposed');
  assert.equal((await offer(swap, { requestKey: 'swap:test:offer' })).duplicate, true);
  // Only the starter agrees, only to the dinosaur they were shown, and strangers see nothing.
  await assert.rejects(agree(offered, { steamId: BEN }), { status: 404 });
  await assert.rejects(agree(offered, { offerId: 'another' }), { status: 409 });
  await assert.rejects(stop('76561198000000099', offered), { status: 404 });
  assert.equal((await agree(offered)).swap.status, 'done');
  assert.deepEqual(state(), SWAPPED);
  await assert.rejects(agree(offered), { status: 409 });
  await assert.rejects(stop(ANNA, offered), { status: 409 });
  assert.deepEqual(state(), SWAPPED);
});

test('either player can stop, and an unanswered swap ends after 7 days', async () => {
  reset();
  let { swap } = await start();
  assert.equal((await stop(BEN, swap)).swap.outcome, 'declined');
  assert.deepEqual(state(), HOME);
  swap = (await offer((await start()).swap)).swap;
  assert.equal((await stop(ANNA, swap)).swap.outcome, 'cancelled');
  assert.deepEqual(state(), HOME);
  await offer((await start()).swap);
  await swaps.reconcileSwaps(later(6 * DAY));
  assert.equal(only().status, 'proposed');
  stored.set(`${ANNA}:a`, dino('Tyrannosaurus')); // the old slot was used again
  await swaps.reconcileSwaps(later(8 * DAY));
  assert.deepEqual([only().status, only().outcome], ['returned', 'expired']);
  assert.deepEqual(state(), ['Triceratops,Tyrannosaurus', 'Carnotaurus', 0]);
});

test('lost answers at every step never lose or copy a dinosaur', async () => {
  reset();
  fault = () => 'after';
  await assert.rejects(start(), { status: 202 });
  await swaps.reconcileSwaps(later());
  await assert.rejects(offer(only()), { status: 202 });
  await swaps.reconcileSwaps(later());
  assert.equal(only().status, 'proposed');
  assert.equal((await agree(only())).swap.status, 'done');
  assert.deepEqual(state(), SWAPPED);
});

test('a game that stops halfway through the exchange finishes it later', async () => {
  reset();
  const { swap } = await offer((await start()).swap);
  let calls = 0;
  fault = () => { if ((calls += 1) === 2) throw err('TRANSFER_UNCERTAIN', 'game offline'); };
  await assert.rejects(agree(swap), { status: 202 });
  assert.equal(only().status, 'swapping');
  // No way back once one dinosaur has changed owner.
  await assert.rejects(stop(ANNA, swap), { status: 409 });
  await assert.rejects(stop(BEN, swap), { status: 409 });
  await swaps.reconcileSwaps(later());
  assert.equal(only().status, 'done');
  assert.deepEqual(state(), SWAPPED);
});

test('a full storage leaves the swap waiting, unless one side already moved', async () => {
  reset();
  const { swap } = await offer((await start()).swap);
  const full = () => { throw Object.assign(new Error('Storage full'), { status: 409 }); };
  fault = full;
  await assert.rejects(agree(swap), /Storage full/);
  assert.equal(only().status, 'proposed');
  let calls = 0;
  fault = () => { if ((calls += 1) === 2) full(); };
  await assert.rejects(agree(swap), { status: 202 });
  fault = null;
  await swaps.reconcileSwaps(later());
  assert.deepEqual(state(), SWAPPED);
});

test('a dinosaur the game never took stays home', async () => {
  reset();
  const offline = () => { throw err('TRANSFER_UNCERTAIN', 'game offline'); };
  fault = offline;
  await assert.rejects(start(), { status: 202 });
  await swaps.reconcileSwaps(later(5 * MIN));
  assert.equal(only().status, 'sending');
  await swaps.reconcileSwaps(later(11 * MIN));
  assert.equal(only(), undefined);
  fault = null;
  const { swap } = await start();
  fault = offline;
  await assert.rejects(offer(swap), { status: 202 });
  await swaps.reconcileSwaps(later(11 * MIN));
  fault = null;
  assert.equal(only().status, 'open');
  stored.delete(`${BEN}:b`);
  await assert.rejects(offer(swap), { code: 'DINO_FILE_NOT_FOUND' });
  assert.equal(only().status, 'open');
  stored.set(`${BEN}:b`, dino('Carnotaurus'));
  assert.equal((await agree((await offer(swap)).swap)).swap.status, 'done');
});

test('two clicks at once only do one thing', async () => {
  reset();
  const { swap } = await offer((await start()).swap);
  const results = await Promise.allSettled([agree(swap), stop(BEN, swap), stop(ANNA, swap), swaps.reconcileSwaps(later())]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'rejected', 'fulfilled']);
  assert.deepEqual(state(), SWAPPED);
});

test('a dinosaur on its way out cannot be scrapped, gifted or swapped again', async () => {
  reset();
  fault = () => { throw err('TRANSFER_UNCERTAIN', 'game offline'); };
  await assert.rejects(start(), { status: 202 });
  fault = null;
  await assert.rejects(scrap.scrapStoredDino({ steamId: ANNA, slot: 'a' }), { code: 'DINO_LEAVING' });
  await assert.rejects(gifts.sendGift({ senderSteamId: ANNA, recipientSteamId: BEN, slot: 'a', requestKey: 'gift:test:1' }), { code: 'DINO_LEAVING' });
  await assert.rejects(start(), { code: 'DINO_LEAVING' });
  reset();
  requests.createRequest({ id: 'scrap-1', kind: 'dino_scrap', steamId: ANNA, status: 'unknown', details: { payment: { slot: 'a' } }, message: 'x' });
  await assert.rejects(start(), { code: 'DINO_SCRAP_PENDING' });
  requests.updateRequest('scrap-1', { status: 'failed', message: 'x' });
});

test('limits and the switch', async () => {
  reset();
  await assert.rejects(start({ partnerSteamId: ANNA }), { code: 'SWAP_WITH_SELF' });
  await assert.rejects(start({ wantedSpecies: '<b>' }), { status: 400 });
  for (const slot of ['a', 'c', 'd', 'e']) stored.set(`${ANNA}:${slot}`, dino('Triceratops'));
  for (const slot of ['a', 'c', 'd']) await start({ slot });
  await assert.rejects(start({ slot: 'e' }), { code: 'SWAP_LIMIT' });
  const [first, second] = swaps.listSwaps(BEN).swaps;
  const offered = (await offer(first)).swap;
  process.env.DINO_SWAPS_ENABLED = 'false';
  await assert.rejects(start({ slot: 'e' }), { status: 503 });
  await assert.rejects(offer(second), { status: 503 });
  assert.equal((await agree(offered)).swap.status, 'done');
  assert.equal((await stop(BEN, second)).swap.status, 'returned');
  process.env.DINO_SWAPS_ENABLED = 'true';
});

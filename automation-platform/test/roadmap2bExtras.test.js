const test = require('node:test');
const assert = require('node:assert/strict');
process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.SKIN_SYSTEM_ENABLED = 'true';
process.env.MEMBERSHIP_PREMIUM_SKINS_ENABLED = 'true';
const storagePath = require.resolve('../src/services/dinoStorageService');
require.cache[storagePath] = { id: storagePath, filename: storagePath, loaded: true, exports: { validateSlot: (value) => value } };
const store = require('../src/services/economyStore');
const premium = require('../src/services/premiumSkinService');
const rentals = require('../src/services/skinRentalService');
const inventory = require('../src/services/inventoryService');

const OWNER = '76561198000000001';
const RENTER = '76561198000000002';
const ON = { SKIN_RENTALS_ENABLED: '1', SKIN_RENTAL_PRICE: '500', SKIN_RENTAL_DAYS: '7' };

function published() {
  const skin = premium.seedDrafts({ ownerSteamId: OWNER }).skins[0];
  premium.verifyDraft({ skinId: skin.id, actorSteamId: OWNER, verifiedSpecies: ['Tyrannosaurus'], note: 'Checked this exact palette on a live test dinosaur.', confirmedInGame: true, expectedVersion: skin.version });
  premium.setPublished({ skinId: skin.id, actorSteamId: OWNER, published: true });
  return skin;
}
function fund(steamId, amount) {
  store.applyWalletTransaction({ steamId, amount, kind: 'admin_credit', reason: 'test', idempotencyKey: `test:${steamId}:${amount}:${Math.random()}` });
}

test('skin rentals (#49): off by default, charge once, unlock for 7 days, then remove the unlock', () => {
  const skin = published();
  assert.throws(() => rentals.rent({ steamId: RENTER, skinId: skin.id, requestId: 'rent-req-0001' }, { env: {} }), { code: 'SKIN_RENTALS_DISABLED' });
  assert.throws(() => rentals.rent({ steamId: RENTER, skinId: skin.id, requestId: 'rent-req-0001' }, { env: ON }), { code: 'INSUFFICIENT_FUNDS' });
  fund(RENTER, 800);
  const now = Date.now();
  const first = rentals.rent({ steamId: RENTER, skinId: skin.id, requestId: 'rent-req-0002' }, { env: ON, now });
  assert.equal(first.duplicate, false);
  assert.equal(first.balance, 300);
  assert.equal(store.hasSkinUnlock(RENTER, skin.presetId), true);
  // Retrying the same request never charges again.
  assert.equal(rentals.rent({ steamId: RENTER, skinId: skin.id, requestId: 'rent-req-0002' }, { env: ON, now }).duplicate, true);
  assert.equal(store.getWallet(RENTER).balance, 300);
  assert.throws(() => rentals.rent({ steamId: RENTER, skinId: skin.id, requestId: 'rent-req-0003' }, { env: ON, now }), { code: 'SKIN_RENTAL_ACTIVE' });
  const cat = rentals.catalog(RENTER, { env: ON, now });
  assert.ok(cat.skins.find((s) => s.skinId === skin.id).rentedUntil);
  const inv = inventory.summary(RENTER);
  assert.equal(inv.coins, 300);
  assert.equal(inv.skins.find((s) => s.id === skin.presetId).source, 'rented');
  assert.equal(rentals.expire(now + 8 * 86_400_000), 1);
  assert.equal(store.hasSkinUnlock(RENTER, skin.presetId), false);
  assert.equal(rentals.myRentals(RENTER)[0].active, false);
});

test('skin rentals: claiming a rented premium skin as a supporter makes it permanent', () => {
  const skin = premium.listCatalog(null, { admin: true }).skins.find((s) => s.published);
  const OTHER = '76561198000000003';
  fund(OTHER, 1000);
  rentals.rent({ steamId: OTHER, skinId: skin.id, requestId: 'rent-req-0100' }, { env: ON });
  const claimed = premium.fulfillClaim({ claimId: 'claim_rented_0001', steamId: OTHER, skinId: skin.id });
  assert.equal(claimed.convertedRental, true);
  assert.equal(rentals.expire(Date.now() + 30 * 86_400_000), 0);
  assert.equal(store.hasSkinUnlock(OTHER, skin.presetId), true);
});

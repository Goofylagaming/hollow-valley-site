const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.SKIN_SYSTEM_ENABLED = 'true';
process.env.MEMBERSHIP_PREMIUM_SKINS_ENABLED = 'true';
const storagePath = require.resolve('../src/services/dinoStorageService');
require.cache[storagePath] = { id: storagePath, filename: storagePath, loaded: true, exports: { validateSlot: (value) => value } };

const store = require('../src/services/economyStore');
const skins = require('../src/services/skinPresetService');
const premium = require('../src/services/premiumSkinService');
const perks = require('../src/services/supporterPerksService');
const teleport = require('../src/services/teleportService');

const OWNER = '76561198000000001';
const MEMBER = '76561198000000002';
const OTHER = '76561198000000003';
const KEYS = ['SUPPORTER_PERKS_ENABLED', 'PREMIUM_SKIN_MEMBER_WEAR_ENABLED', 'TELEPORT_ENABLED', 'TELEPORT_COST_COINS'];

function env(t, values) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

function reset() {
  store.db.exec('DELETE FROM economy_membership_skin_claims; DELETE FROM economy_membership_skin_catalog; DELETE FROM economy_skin_unlocks; DELETE FROM economy_skin_grants; DELETE FROM economy_skin_presets;');
}

function fund(steamId, amount) {
  store.applyWalletTransaction({ steamId, amount, kind: 'admin_credit', reason: 'test funds', idempotencyKey: `fund:${steamId}:${Math.random()}` });
}

function publishedPremium() {
  const skin = premium.seedDrafts({ ownerSteamId: OWNER }).skins[0];
  premium.verifyDraft({ skinId: skin.id, actorSteamId: OWNER, verifiedSpecies: ['Tyrannosaurus'], note: 'Checked this palette in-game on a live test dinosaur.', confirmedInGame: true, expectedVersion: skin.version });
  premium.setPublished({ skinId: skin.id, actorSteamId: OWNER, published: true });
  return skin;
}

test('discounts, extra slots and fee cuts apply only to real tiers while perks are on', (t) => {
  env(t, {});
  assert.deepEqual(perks.price(250, 'legend'), { base: 250, price: 250, percent: 0, tier: null });
  assert.equal(perks.auctionSlots(3, 'legend'), 3);
  process.env.SUPPORTER_PERKS_ENABLED = 'true';
  assert.equal(perks.price(250, 'supporter').price, 225);
  assert.equal(perks.price(250, 'guardian').price, 212);
  assert.equal(perks.price(250, 'legend').price, 200);
  assert.equal(perks.price(250, 'member').price, 225, 'legacy tier name still counts');
  assert.equal(perks.price(250, 'admin').price, 250);
  assert.equal(perks.price(250, null).price, 250);
  assert.equal(perks.auctionSlots(3, 'guardian'), 5);
  assert.equal(perks.auctionFeePercent(5, 'legend'), 2);
  assert.equal(perks.auctionFeePercent(1, 'legend'), 0);
});

test('supporters see and pay a cheaper teleport; everyone else pays the full cost', (t) => {
  env(t, { TELEPORT_ENABLED: 'true', TELEPORT_COST_COINS: '250', SUPPORTER_PERKS_ENABLED: 'true' });
  fund(MEMBER, 1000);
  const supporter = teleport.state(MEMBER, { supporterTier: 'legend' });
  assert.equal(supporter.cost, 200);
  assert.equal(supporter.baseCost, 250);
  assert.equal(supporter.supporterDiscountPercent, 20);
  assert.equal(teleport.state(MEMBER).cost, 250);
});

test('buying a skin costs supporters less', (t) => {
  env(t, { SUPPORTER_PERKS_ENABLED: 'true' });
  reset();
  const created = skinsCreate();
  skins.publishPreset({ presetId: created.id, price: 1000, published: true });
  fund(OTHER, 5000);
  const before = store.getWallet(OTHER).balance;
  skins.purchasePreset({ steamId: OTHER, presetId: created.id, idempotencyKey: 'buy-test-0001', supporterTier: 'guardian' });
  assert.equal(before - store.getWallet(OTHER).balance, 850);
});

function skinsCreate() {
  const base = premium.seedDrafts({ ownerSteamId: OWNER }).skins[0];
  const source = store.getSkinPreset(base.presetId);
  const id = require('node:crypto').randomUUID();
  store.db.prepare(`INSERT INTO economy_skin_presets (id, owner_steam_id, species, name, description, skin_json, is_premium, active, published, price)
    VALUES (?, ?, 'Universal', 'Shop skin', '', ?, 0, 1, 0, 0)`).run(id, OWNER, JSON.stringify(source.skin));
  return { id };
}

test('supporters can wear published premium skins while subscribed, only when switched on', (t) => {
  env(t, {});
  reset();
  const skin = publishedPremium();
  assert.throws(() => skins.getPresetForPlayer(MEMBER, skin.presetId, { supporterTier: 'supporter' }), { code: 'SKIN_PRESET_NOT_FOUND' });
  process.env.PREMIUM_SKIN_MEMBER_WEAR_ENABLED = 'true';
  assert.equal(skins.getPresetForPlayer(MEMBER, skin.presetId, { supporterTier: 'supporter' }).id, skin.presetId);
  assert.throws(() => skins.getPresetForPlayer(MEMBER, skin.presetId), { code: 'SKIN_PRESET_NOT_FOUND' });
  const card = premium.listCatalog(MEMBER, { supporterTier: 'supporter' }).skins[0];
  assert.equal(card.memberWear, true);
  assert.equal(premium.listCatalog(MEMBER).skins[0].memberWear, false);
  premium.setPublished({ skinId: skin.id, actorSteamId: OWNER, published: false });
  assert.throws(() => skins.getPresetForPlayer(MEMBER, skin.presetId, { supporterTier: 'legend' }), { code: 'SKIN_PRESET_NOT_FOUND' });
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM economy_skin_unlocks').get().n, 0, 'wearing never grants the skin permanently');
});

test('auction slots and fees use the supporter perks; storage is never a perk', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/auctionService.js'), 'utf8');
  assert.match(src, /perks\.auctionSlots\(cfg\.maxOpenPerSeller, supporterTier, env\)/);
  assert.match(src, /perks\.auctionFeePercent\(cfg\.feePercent, supporterTier, env\)/);
  const perkSrc = fs.readFileSync(path.join(__dirname, '../src/services/supporterPerksService.js'), 'utf8');
  assert.doesNotMatch(perkSrc, /storageBonusSlots|dinoStorage|DINOSTORAGE/);
});

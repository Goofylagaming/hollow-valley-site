'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUYER = '76561198000000901';
const NOW = Date.now();
const HOUR = 3600 * 1000;

function load(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-dino-shop-'));
  const keys = ['AUTOMATION_DB_PATH', 'MARKETPLACE_WRITE_ENABLED', 'OFFICIAL_MARKETPLACE_FULFILLMENT_ENABLED', 'DINO_SHOP_DEALS_ENABLED', 'DINO_SHOP_EXTRA_TIERS', 'DINOSTORAGE_CAPACITY_ENABLED'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'economy.sqlite');
  process.env.MARKETPLACE_WRITE_ENABLED = 'true';
  process.env.OFFICIAL_MARKETPLACE_FULFILLMENT_ENABLED = 'true';
  delete process.env.DINOSTORAGE_CAPACITY_ENABLED;
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  const modules = ['../src/services/economyStore', '../src/services/officialMarketplacePolicy', '../src/services/officialMarketplaceCatalogService',
    '../src/services/marketplaceService', '../src/services/dinoShopDealsService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const store = require('../src/services/economyStore');
  const catalog = require('../src/services/officialMarketplaceCatalogService');
  const marketplace = require('../src/services/marketplaceService');
  const deals = require('../src/services/dinoShopDealsService');
  catalog.seedOfficialCatalog();
  t.after(() => {
    try { store.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, catalog, marketplace, deals };
}

let n = 0;
const key = () => `dino-shop-test-${++n}`;
const fund = (store, amount) => store.applyWalletTransaction({ steamId: BUYER, amount, kind: 'admin_credit', reason: 't', idempotencyKey: `f-${++n}` });
const balance = (store) => Number(store.getWallet(BUYER).balance);
const buy = (marketplace, catalogId, supporterTier = null) => marketplace.purchaseCatalogItem({ steamId: BUYER, catalogId, idempotencyKey: key(), supporterTier });

test('with deals off the shop sells at the listed price with unlimited stock, as before', (t) => {
  const { store, marketplace, deals } = load(t);
  fund(store, 100000);
  const item = store.getCatalogItem('dino:carnotaurus:49');
  deals.createSale({ name: 'Ignored while off', scope: 'all', percent: 50, endsAt: NOW + HOUR });
  const result = buy(marketplace, item.id, 'legend');
  assert.equal(result.order.price, item.price);
  assert.equal(balance(store), 100000 - item.price);
});

test('the best running sale and the supporter discount both apply', (t) => {
  const { store, marketplace, deals } = load(t, { DINO_SHOP_DEALS_ENABLED: 'true' });
  fund(store, 100000);
  const item = store.getCatalogItem('dino:carnotaurus:49');
  deals.createSale({ name: 'Carno week', scope: 'species', target: 'carnotaurus', percent: 20, endsAt: NOW + HOUR });
  deals.createSale({ name: 'Small sale', scope: 'all', percent: 10, endsAt: NOW + HOUR });
  const quote = deals.priceFor(item, { supporterTier: 'guardian' });
  assert.equal(quote.salePercent, 20);
  assert.equal(quote.supporterPercent, 10);
  assert.equal(quote.final, Math.round(item.price * 0.8 * 0.9));
  const result = buy(marketplace, item.id, 'guardian');
  assert.equal(result.order.price, quote.final);
  assert.equal(balance(store), 100000 - quote.final);
  const ledger = store.db.prepare("SELECT reason FROM economy_wallet_ledger WHERE kind = 'marketplace_purchase'").get();
  assert.match(ledger.reason, /20% sale, 10% supporter discount/);
});

test('discounts never take 75% Prime below its 50,000 VC minimum', (t) => {
  const { store, deals } = load(t, { DINO_SHOP_DEALS_ENABLED: 'true' });
  const item = store.getCatalogItem('dino:tyrannosaurus:75');
  deals.createSale({ name: 'Huge', scope: 'tier', target: '75', percent: 90, endsAt: NOW + HOUR });
  const quote = deals.priceFor(item, { supporterTier: 'legend' });
  assert.equal(quote.final, Math.max(50000, Math.min(item.price, Math.round(item.price * 0.1 * 0.85))));
  assert.ok(quote.final >= 50000);
});

test('a sale only applies between its start and end, and can be ended early', (t) => {
  const { store, deals } = load(t, { DINO_SHOP_DEALS_ENABLED: 'true' });
  const item = store.getCatalogItem('dino:troodon:49');
  const sale = deals.createSale({ name: 'Later', scope: 'item', target: item.id, percent: 30, startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR });
  assert.equal(deals.priceFor(item, { now: NOW }).salePercent, 0);
  assert.equal(deals.priceFor(item, { now: NOW + 1.5 * HOUR }).salePercent, 30);
  assert.equal(deals.priceFor(item, { now: NOW + 3 * HOUR }).salePercent, 0);
  deals.endSale(sale.id);
  assert.equal(deals.priceFor(item, { now: NOW + 1.5 * HOUR }).salePercent, 0);
  assert.throws(() => deals.createSale({ name: 'Bad', scope: 'all', percent: 95, endsAt: NOW + HOUR }), (e) => e.code === 'INVALID_SALE');
  assert.throws(() => deals.createSale({ name: 'Bad', scope: 'all', percent: 10, endsAt: NOW - HOUR }), (e) => e.code === 'INVALID_SALE');
});

test('limited stock sells out, and a refund puts the unit back once', (t) => {
  const { store, marketplace, deals } = load(t, { DINO_SHOP_DEALS_ENABLED: 'true' });
  fund(store, 100000);
  const item = store.getCatalogItem('dino:troodon:49');
  deals.setStock(item.id, 1);
  const first = buy(marketplace, item.id);
  assert.equal(deals.decorate([item])[0].stock.remaining, 0);
  const before = balance(store);
  assert.throws(() => buy(marketplace, item.id), (e) => e.code === 'SOLD_OUT');
  assert.equal(balance(store), before, 'a sold-out purchase charges nothing');
  marketplace.refundOrder(first.order.id);
  marketplace.refundOrder(first.order.id);
  assert.equal(deals.decorate([item])[0].stock.remaining, 1);
  deals.setStock(item.id, null);
  assert.equal(deals.decorate([item])[0].stock, null, 'removing the limit makes it unlimited again');
});

test('extra 25% and 100% tiers are only sold when switched on', (t) => {
  const off = load(t);
  assert.equal(off.store.getCatalogItem('dino:triceratops:25'), null);
});

test('extra tiers seed with the right growth and no Prime', (t) => {
  const { store, catalog } = load(t, { DINO_SHOP_EXTRA_TIERS: '25,100' });
  const small = store.getCatalogItem('dino:triceratops:25');
  const adult = store.getCatalogItem('dino:triceratops:100');
  assert.equal(small.payload.growthPercent, 25);
  assert.equal(small.payload.isPrime, false);
  assert.equal(adult.payload.growthPercent, 100);
  assert.equal(adult.active, true);
  assert.doesNotThrow(() => catalog.assertOfficialDinoSalePolicy(adult));
  assert.equal(store.listCatalog({ activeOnly: true }).length, catalog.OFFICIAL_DINO_CATALOG.length * 4);
});

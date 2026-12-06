'use strict';

// Dino Shop deals: timed sales, limited stock and supporter discounts on the
// official catalogue. Off unless DINO_SHOP_DEALS_ENABLED=true; while off, the
// shop sells at the listed price with unlimited stock, as before.
//
// Price = listed price, less the best running sale, less the supporter
// discount for the buyer's tier, rounded, and never below the tier minimum
// (50,000 VC for 75% Prime) or 1 VC.

const { randomUUID } = require('node:crypto');
const { tierPolicyForItem } = require('./officialMarketplacePolicy');

const prepared = new WeakSet();

// Always use the store's current connection (tests and restarts reopen it),
// and make sure the deal tables exist on it.
function conn() {
  const handle = require('./economyStore').db;
  if (!prepared.has(handle)) {
    handle.exec(`
  CREATE TABLE IF NOT EXISTS dino_shop_sales (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('all', 'species', 'item', 'tier')),
    target TEXT,
    percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 90),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    created_by TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_dino_shop_sales_time ON dino_shop_sales(starts_at, ends_at);
  CREATE TABLE IF NOT EXISTS dino_shop_stock (
    catalog_id TEXT PRIMARY KEY,
    remaining INTEGER NOT NULL CHECK(remaining >= 0),
    initial INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS dino_shop_stock_moves (
    order_id TEXT PRIMARY KEY,
    catalog_id TEXT NOT NULL,
    returned INTEGER NOT NULL DEFAULT 0
  );
`);
    prepared.add(handle);
  }
  return handle;
}

const TIER_ALIASES = { member: 'supporter', elite: 'guardian', supporter: 'supporter', guardian: 'guardian', legend: 'legend' };

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function integer(value, fallback, { min = 0, max = 90 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.DINO_SHOP_DEALS_ENABLED),
    supporterPercent: {
      supporter: integer(env.DINO_SHOP_DISCOUNT_SUPPORTER, 5),
      guardian: integer(env.DINO_SHOP_DISCOUNT_GUARDIAN, 10),
      legend: integer(env.DINO_SHOP_DISCOUNT_LEGEND, 15),
    },
  };
}

function fail(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code };
  return error;
}

function normalizeTier(value) {
  return TIER_ALIASES[String(value || '').trim().toLowerCase()] || null;
}

function iso(value) {
  const ms = typeof value === 'number' ? value : Date.parse(String(value || ''));
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function activeSales(now = Date.now()) {
  const at = new Date(now).toISOString();
  return conn().prepare(`
    SELECT * FROM dino_shop_sales
    WHERE ended_at IS NULL AND starts_at <= ? AND ends_at > ?
    ORDER BY percent DESC
  `).all(at, at);
}

function saleFor(item, sales) {
  const speciesId = String(item.payload?.speciesId || '').toLowerCase();
  const tierKey = String(item.payload?.growthTier || '');
  return sales.find((sale) => sale.scope === 'all'
    || (sale.scope === 'item' && sale.target === item.id)
    || (sale.scope === 'species' && sale.target === speciesId)
    || (sale.scope === 'tier' && sale.target === tierKey)) || null;
}

// The price one buyer pays for one catalogue item right now.
function priceFor(item, { supporterTier = null, now = Date.now(), env = process.env, sales = null } = {}) {
  const base = Number(item.price);
  const cfg = config(env);
  if (!cfg.enabled || item.item_type !== 'dino') {
    return { base, final: base, salePercent: 0, supporterPercent: 0, sale: null, floor: null };
  }
  const sale = saleFor(item, sales || activeSales(now));
  const tier = normalizeTier(supporterTier);
  const salePercent = sale ? Number(sale.percent) : 0;
  const supporterPercent = tier ? cfg.supporterPercent[tier] : 0;
  const discounted = Math.round(base * (100 - salePercent) / 100 * (100 - supporterPercent) / 100);
  const minimum = tierPolicyForItem(item)?.minimumPrice || 1;
  const final = Math.min(base, Math.max(minimum, discounted, 1));
  return {
    base,
    final,
    salePercent,
    supporterPercent,
    sale: sale ? { id: sale.id, name: sale.name, endsAt: sale.ends_at } : null,
    floor: final > discounted ? minimum : null,
  };
}

function stockFor(catalogId) {
  const row = conn().prepare('SELECT remaining, initial FROM dino_shop_stock WHERE catalog_id = ?').get(catalogId);
  return row ? { remaining: Number(row.remaining), initial: Number(row.initial) } : null;
}

// Adds price, sale and stock to each catalogue item for one viewer.
function decorate(items, { supporterTier = null, now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  const sales = cfg.enabled ? activeSales(now) : [];
  return items.map((item) => {
    if (!cfg.enabled || item.item_type !== 'dino') return item;
    const stock = stockFor(item.id);
    return { ...item, pricing: priceFor(item, { supporterTier, now, env, sales }), stock };
  });
}

// Inside the purchase transaction: take one unit of limited stock.
function takeStock(catalogId, orderId, { env = process.env } = {}) {
  if (!config(env).enabled) return false;
  const row = conn().prepare('SELECT remaining FROM dino_shop_stock WHERE catalog_id = ?').get(catalogId);
  if (!row) return false;
  if (Number(row.remaining) <= 0) throw fail(409, 'SOLD_OUT', 'This dinosaur is sold out.');
  conn().prepare("UPDATE dino_shop_stock SET remaining = remaining - 1, updated_at = datetime('now') WHERE catalog_id = ?").run(catalogId);
  conn().prepare('INSERT OR IGNORE INTO dino_shop_stock_moves (order_id, catalog_id) VALUES (?, ?)').run(orderId, catalogId);
  return true;
}

// Inside the refund transaction: put back the unit an order took, once.
function returnStock(orderId) {
  const move = conn().prepare('SELECT * FROM dino_shop_stock_moves WHERE order_id = ? AND returned = 0').get(orderId);
  if (!move) return false;
  conn().prepare('UPDATE dino_shop_stock_moves SET returned = 1 WHERE order_id = ?').run(orderId);
  conn().prepare("UPDATE dino_shop_stock SET remaining = remaining + 1, updated_at = datetime('now') WHERE catalog_id = ?").run(move.catalog_id);
  return true;
}

// ---------- staff ----------

function createSale({ name, scope, target = null, percent, startsAt = Date.now(), endsAt, createdBy = null }) {
  const label = String(name || '').trim().slice(0, 80);
  if (!label) throw fail(400, 'INVALID_SALE', 'Give the sale a name.');
  if (!['all', 'species', 'item', 'tier'].includes(scope)) throw fail(400, 'INVALID_SALE', 'Choose what the sale covers.');
  const value = Number(percent);
  if (!Number.isInteger(value) || value < 1 || value > 90) throw fail(400, 'INVALID_SALE', 'A sale is 1% to 90% off.');
  const start = iso(startsAt);
  const end = iso(endsAt);
  if (!start || !end || Date.parse(end) <= Date.parse(start)) throw fail(400, 'INVALID_SALE', 'The sale must end after it starts.');
  const cleanTarget = scope === 'all' ? null : String(target || '').trim().toLowerCase();
  if (scope !== 'all' && !cleanTarget) throw fail(400, 'INVALID_SALE', 'Say which species, item or tier the sale covers.');
  if (scope === 'item' && !require('./economyStore').getCatalogItem(String(target).trim())) throw fail(404, 'INVALID_SALE', 'That catalogue item does not exist.');
  const id = randomUUID();
  conn().prepare(`
    INSERT INTO dino_shop_sales (id, name, scope, target, percent, starts_at, ends_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, label, scope, scope === 'item' ? String(target).trim() : cleanTarget, value, start, end, createdBy);
  return conn().prepare('SELECT * FROM dino_shop_sales WHERE id = ?').get(id);
}

function endSale(id) {
  const changed = conn().prepare("UPDATE dino_shop_sales SET ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL").run(String(id || ''));
  if (!changed.changes) throw fail(404, 'SALE_NOT_FOUND', 'That sale is not running.');
  return { ok: true };
}

// remaining null removes the limit (unlimited stock).
function setStock(catalogId, remaining) {
  const item = require('./economyStore').getCatalogItem(String(catalogId || '').trim());
  if (!item || item.item_type !== 'dino') throw fail(404, 'CATALOG_ITEM_UNAVAILABLE', 'Catalogue item not found.');
  if (remaining === null || remaining === '' || remaining === undefined) {
    conn().prepare('DELETE FROM dino_shop_stock WHERE catalog_id = ?').run(item.id);
    return { catalogId: item.id, stock: null };
  }
  const value = Number(remaining);
  if (!Number.isSafeInteger(value) || value < 0 || value > 100000) throw fail(400, 'INVALID_STOCK', 'Stock is a whole number from 0 to 100,000.');
  conn().prepare(`
    INSERT INTO dino_shop_stock (catalog_id, remaining, initial) VALUES (?, ?, ?)
    ON CONFLICT(catalog_id) DO UPDATE SET remaining = excluded.remaining, initial = excluded.initial, updated_at = datetime('now')
  `).run(item.id, value, value);
  return { catalogId: item.id, stock: stockFor(item.id) };
}

function staffState({ now = Date.now(), env = process.env } = {}) {
  return {
    ...config(env),
    sales: conn().prepare('SELECT * FROM dino_shop_sales WHERE ended_at IS NULL AND ends_at > ? ORDER BY starts_at').all(new Date(now).toISOString()),
    stock: conn().prepare('SELECT catalog_id AS catalogId, remaining, initial FROM dino_shop_stock ORDER BY catalog_id').all(),
  };
}

module.exports = {
  config, normalizeTier, priceFor, decorate, takeStock, returnStock,
  createSale, endSale, setStock, staffState, activeSales,
};

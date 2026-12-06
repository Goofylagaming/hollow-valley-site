const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const { assertOfficialDinoSalePolicy } = require('./officialMarketplacePolicy');

const db = store.db;

function writeEnabled() {
  return String(process.env.MARKETPLACE_WRITE_ENABLED || '').toLowerCase() === 'true';
}

function officialFulfillmentEnabled() {
  return String(process.env.OFFICIAL_MARKETPLACE_FULFILLMENT_ENABLED || '').toLowerCase() === 'true';
}

function assertWriteEnabled() {
  if (!writeEnabled()) {
    const error = new Error('Marketplace writes are disabled');
    error.code = 'MARKETPLACE_WRITE_DISABLED';
    throw error;
  }
}

function assertOfficialPurchaseEnabled() {
  assertWriteEnabled();
  if (!officialFulfillmentEnabled()) {
    const error = new Error('Official marketplace DinoStorage fulfillment is disabled');
    error.code = 'OFFICIAL_MARKETPLACE_FULFILLMENT_DISABLED';
    throw error;
  }
}

function purchaseCatalogItem({ steamId, catalogId, idempotencyKey, reservedOrderId = null, supporterTier = null }) {
  assertOfficialPurchaseEnabled();
  const buyer = store.validateSteamId(steamId);
  const itemId = String(catalogId || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!key || key.length > 160) throw new Error('Marketplace idempotency key is required');
  const capacity = require('./dinoStorageCapacityService');
  if (capacity.enabled()) capacity.initialize();

  db.exec('BEGIN IMMEDIATE');
  try {
    store.ensureWallet(buyer);
    const existingOrder = db.prepare('SELECT * FROM economy_marketplace_orders WHERE idempotency_key = ?').get(key);
    if (existingOrder) {
      if (existingOrder.steam_id !== buyer || existingOrder.catalog_id !== itemId) {
        throw new Error('Marketplace idempotency key already exists with different order data');
      }
      db.exec('COMMIT');
      return { duplicate: true, order: store.getOrder(existingOrder.id), wallet: store.getWallet(buyer) };
    }

    const item = store.getCatalogItem(itemId);
    if (!item || !item.active) {
      const error = new Error('Marketplace item is unavailable');
      error.code = 'CATALOG_ITEM_UNAVAILABLE';
      throw error;
    }

    if (item.item_type === 'dino') {
      assertOfficialDinoSalePolicy(item);
    }

    const orderId = reservedOrderId || randomUUID();
    if (item.item_type === 'dino' && capacity.enabled()) {
      capacity.assertReservation({ steamId: buyer, slot: capacity.officialSlot(orderId), operation: `official:${orderId}` });
    }

    // Sales and supporter discounts (when Dino Shop deals are on) set the
    // price this buyer pays; limited stock is taken in this transaction.
    const deals = require('./dinoShopDealsService');
    const pricing = deals.priceFor(item, { supporterTier });
    const price = pricing.final;
    const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(buyer);
    if (Number(wallet.balance) < price) {
      const error = new Error('Not enough Valley Coin');
      error.code = 'INSUFFICIENT_FUNDS';
      throw error;
    }
    if (item.item_type === 'dino') deals.takeStock(item.id, orderId);

    const nextBalance = Number(wallet.balance) - price;
    const snapshot = {
      id: item.id,
      itemType: item.item_type,
      name: item.name,
      description: item.description,
      price,
      listedPrice: Number(item.price),
      ...(price !== Number(item.price) ? { pricing } : {}),
      payload: item.payload,
    };

    db.prepare('UPDATE economy_wallets SET balance = ?, updated_at = datetime(\'now\') WHERE steam_id = ?')
      .run(nextBalance, buyer);
    db.prepare(`
      INSERT INTO economy_wallet_ledger
        (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
      VALUES (?, ?, ?, 'marketplace_purchase', ?, ?, 'marketplace_order', ?, ?)
    `).run(
      randomUUID(),
      buyer,
      -price,
      price !== Number(item.price)
        ? `Marketplace purchase: ${item.name} (${[pricing.salePercent ? `${pricing.salePercent}% sale` : null, pricing.supporterPercent ? `${pricing.supporterPercent}% supporter discount` : null].filter(Boolean).join(', ')})`
        : `Marketplace purchase: ${item.name}`,
      `wallet:${key}`,
      orderId,
      JSON.stringify({ catalogId: item.id })
    );
    db.prepare(`
      INSERT INTO economy_marketplace_orders
        (id, steam_id, catalog_id, price, status, idempotency_key, item_snapshot_json)
      VALUES (?, ?, ?, ?, 'pending', ?, ?)
    `).run(orderId, buyer, item.id, price, key, JSON.stringify(snapshot));
    db.exec('COMMIT');

    return {
      duplicate: false,
      order: store.getOrder(orderId),
      wallet: store.getWallet(buyer),
    };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

async function purchaseCatalogItemWithCapacity(input) {
  const capacity = require('./dinoStorageCapacityService');
  if (!capacity.enabled()) return purchaseCatalogItem(input);
  assertOfficialPurchaseEnabled();
  const buyer = store.validateSteamId(input.steamId);
  const key = String(input.idempotencyKey || '').trim();
  if (!key || key.length > 160) throw new Error('Marketplace idempotency key is required');
  // Existing orders are already paid for; retries must return their original
  // receipt rather than reserve another slot or charge a second time.
  const existing = db.prepare('SELECT id FROM economy_marketplace_orders WHERE idempotency_key = ?').get(key);
  if (existing) return purchaseCatalogItem(input);
  const item = store.getCatalogItem(String(input.catalogId || '').trim());
  if (!item || !item.active || item.item_type !== 'dino') return purchaseCatalogItem(input);
  assertOfficialDinoSalePolicy(item);
  const orderId = randomUUID();
  const operation = `official:${orderId}`;
  const admission = await capacity.reserveIncoming({ steamId: buyer, slot: capacity.officialSlot(orderId), operation });
  try {
    const result = purchaseCatalogItem({ ...input, reservedOrderId: orderId });
    if (result.duplicate && admission.enabled) capacity.releaseReservation(operation);
    return result;
  } catch (error) {
    // The synchronous transaction rolled back and no delivery was attempted.
    if (admission.enabled) capacity.releaseReservation(operation);
    throw error;
  }
}

function updateOrderFulfillmentProgress(orderId, fulfillment = {}) {
  const id = String(orderId || '').trim();
  const order = store.getOrder(id);
  if (!order) throw new Error('Marketplace order not found');
  if (order.status !== 'pending') return order;
  db.prepare(`
    UPDATE economy_marketplace_orders
    SET fulfillment_json = ?, updated_at = datetime('now')
    WHERE id = ? AND status = 'pending'
  `).run(JSON.stringify(fulfillment || {}), id);
  return store.getOrder(id);
}

function markOrderFulfilled(orderId, fulfillment = {}) {
  const id = String(orderId || '').trim();
  const order = store.getOrder(id);
  if (!order) throw new Error('Marketplace order not found');
  if (order.status === 'fulfilled') return order;
  if (order.status !== 'pending') throw new Error(`Cannot fulfill marketplace order in status ${order.status}`);
  db.prepare(`
    UPDATE economy_marketplace_orders
    SET status = 'fulfilled', fulfillment_json = ?, error = NULL,
        fulfilled_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ? AND status = 'pending'
  `).run(JSON.stringify(fulfillment || {}), id);
  return store.getOrder(id);
}

function markOrderFailed(orderId, errorMessage) {
  const id = String(orderId || '').trim();
  const order = store.getOrder(id);
  if (!order) throw new Error('Marketplace order not found');
  if (order.status === 'fulfilled' || order.status === 'refunded') return order;
  db.prepare(`
    UPDATE economy_marketplace_orders
    SET status = 'failed', error = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(String(errorMessage || 'Marketplace fulfillment failed').slice(0, 500), id);
  return store.getOrder(id);
}

function refundOrder(orderId, reason = 'Marketplace order refund') {
  const id = String(orderId || '').trim();
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = store.getOrder(id);
    if (!order) throw new Error('Marketplace order not found');
    if (order.status === 'refunded') {
      db.exec('COMMIT');
      return { duplicate: true, order, wallet: store.getWallet(order.steam_id) };
    }
    if (order.status === 'fulfilled') throw new Error('Fulfilled marketplace orders require an explicit return workflow before refund');

    const refundKey = `marketplace-refund:${id}`;
    const existing = db.prepare('SELECT id FROM economy_wallet_ledger WHERE idempotency_key = ?').get(refundKey);
    if (!existing) {
      const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(order.steam_id);
      db.prepare('UPDATE economy_wallets SET balance = ?, updated_at = datetime(\'now\') WHERE steam_id = ?')
        .run(Number(wallet.balance) + Number(order.price), order.steam_id);
      db.prepare(`
        INSERT INTO economy_wallet_ledger
          (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
        VALUES (?, ?, ?, 'marketplace_refund', ?, ?, 'marketplace_order', ?, '{}')
      `).run(randomUUID(), order.steam_id, Number(order.price), String(reason), refundKey, id);
    }

    db.prepare(`
      UPDATE economy_marketplace_orders
      SET status = 'refunded', error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(id);
    require('./dinoShopDealsService').returnStock(id);
    db.exec('COMMIT');
    return { duplicate: false, order: store.getOrder(id), wallet: store.getWallet(order.steam_id) };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

module.exports = {
  writeEnabled,
  officialFulfillmentEnabled,
  assertWriteEnabled,
  assertOfficialPurchaseEnabled,
  purchaseCatalogItem,
  purchaseCatalogItemWithCapacity,
  updateOrderFulfillmentProgress,
  markOrderFulfilled,
  markOrderFailed,
  refundOrder,
};

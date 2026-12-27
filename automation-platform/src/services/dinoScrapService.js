const store = require('./economyStore');
const dinoStorage = require('./dinoStorageService');
const requests = require('./automationStore');
const commandBridge = require('./commandBridgeService');

// A scrap whose delete the game has not confirmed yet. The coins are paid
// once the delete is confirmed, or once the dino is gone from storage.
const PENDING_KIND = 'dino_scrap';
const PENDING_STATUSES = Object.freeze(['queued', 'unknown']);
// After this long without a game answer, storage itself decides: dino gone
// means it was deleted (pay), dino still there means it never happened.
const SETTLE_BY_STORAGE_AFTER_MS = 10 * 60 * 1000;

const ACTIVE_LISTING_STATUSES = Object.freeze([
  'escrowing',
  'active',
  'reserved',
  'transfer_uncertain',
  'cancelling',
]);

function enabled() {
  return String(process.env.DINO_SCRAP_ENABLED || 'true').toLowerCase() === 'true';
}

function percent() {
  const value = Number(process.env.DINO_SCRAP_PERCENT || 20);
  if (!Number.isFinite(value)) return 20;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function growthPercent(dino) {
  const value = Number(dino?.growth);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value <= 1 ? Math.round(value * 100) : Math.round(value)));
}

function tierForDino(dino) {
  if (dino?.isPrime === true) return 'prime';
  const growth = growthPercent(dino);
  if (growth >= 75) return 'high';
  if (growth >= 50) return 'mid';
  return 'starter';
}

function quoteFromDino(dino) {
  if (!enabled()) return { enabled: false, payout: 0, percent: percent(), referencePrice: 0, tier: null };
  const species = String(dino?.species || dinoStorage.speciesFromClassPath?.(dino?.classPath) || '').trim();
  const wantedTier = tierForDino(dino);
  const items = store.listCatalog({ activeOnly: true }).filter((item) =>
    item.item_type === 'dino' &&
    String(item.payload?.species || '').toLowerCase() === species.toLowerCase()
  );
  const item = items.find((entry) => String(entry.payload?.growthTier || '').toLowerCase() === wantedTier)
    || items.sort((a, b) => Number(a.price) - Number(b.price))[0]
    || null;
  if (!item) {
    return {
      enabled: false,
      payout: 0,
      percent: percent(),
      referencePrice: 0,
      tier: wantedTier,
      reason: 'No official marketplace price is configured for this species.',
    };
  }
  const referencePrice = Math.max(0, Number(item.price) || 0);
  const payout = Math.max(0, Math.floor(referencePrice * percent() / 100));
  return {
    enabled: payout > 0,
    payout,
    percent: percent(),
    referencePrice,
    catalogId: item.id,
    tier: wantedTier,
  };
}

function activeListingForSlot(steamId, slot) {
  return store.listDinoListings({
    sellerSteamId: steamId,
    statuses: [...ACTIVE_LISTING_STATUSES],
    limit: 500,
  }).find((listing) => String(listing.original_slot || '') === String(slot || '')) || null;
}

function assertNotListed(steamId, slot) {
  const listing = activeListingForSlot(steamId, slot);
  if (listing) {
    const error = new Error('Listed dinosaurs cannot be deleted or scrapped. Cancel the marketplace listing first.');
    error.code = 'DINO_LISTED';
    throw error;
  }
}

// A scrap still waiting for the game pays out once the dinosaur is gone, so the
// same dinosaur must not leave storage any other way in the meantime.
function pendingScrapForSlot(steamId, slot) {
  return requests.listRequests({ kind: PENDING_KIND, statuses: [...PENDING_STATUSES], limit: 200 })
    .find((request) => request.steam_id === steamId && request.details?.payment?.slot === slot) || null;
}

// True while the game may still be taking this dinosaur out of storage for a
// gift or a swap. Those services create their tables when they load.
function isLeaving(steamId, slot) {
  return [
    ['economy_dino_gifts', "sender_steam_id = ? AND original_slot = ? AND status = 'escrowing'"],
    ['economy_dino_swap_legs', "owner_steam_id = ? AND original_slot = ? AND state = 'moving'"],
  ].some(([table, where]) => store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    && store.db.prepare(`SELECT 1 FROM ${table} WHERE ${where}`).get(steamId, slot));
}

// Also refuses a dinosaur that is leaving as a gift or in a swap: the game may
// take it at any moment, and a scrap would then be paid for nothing.
function assertNotBeingScrapped(steamId, slot) {
  if (isLeaving(String(steamId || ''), String(slot || ''))) {
    const error = new Error('This dinosaur is already being sent to another player. Check again in a few minutes.');
    error.code = 'DINO_LEAVING';
    throw error;
  }
  const waiting = pendingScrapForSlot(String(steamId || ''), String(slot || ''));
  if (!waiting) return;
  const error = new Error('This dinosaur is already being scrapped. Your coins will be added as soon as the game confirms.');
  error.code = 'DINO_SCRAP_PENDING';
  error.requestId = waiting.id;
  throw error;
}

async function quoteStoredDino(steamId, slot) {
  const steam = store.validateSteamId(steamId);
  const selectedSlot = dinoStorage.validateSlot(slot);
  const dino = await dinoStorage.getStoredDino(steam, selectedSlot);
  return { dino, quote: quoteFromDino(dino) };
}

async function scrapStoredDino({ steamId, slot }) {
  if (!enabled()) {
    const error = new Error('Dinosaur scrapping is currently disabled.');
    error.code = 'DINO_SCRAP_DISABLED';
    throw error;
  }

  const steam = store.validateSteamId(steamId);
  const selectedSlot = dinoStorage.validateSlot(slot);
  assertNotListed(steam, selectedSlot);

  await reconcilePendingScraps({ steamId: steam }).catch(() => null);
  assertNotBeingScrapped(steam, selectedSlot);

  const dino = await dinoStorage.getStoredDino(steam, selectedSlot);
  const quote = quoteFromDino(dino);
  if (!quote.enabled || quote.payout <= 0) {
    const error = new Error(quote.reason || 'This dinosaur does not currently have a scrap value.');
    error.code = 'DINO_SCRAP_UNAVAILABLE';
    throw error;
  }

  const capturedAt = Math.max(0, Math.floor(Number(dino.capturedAt) || 0));
  const payment = {
    slot: selectedSlot,
    payout: quote.payout,
    ledgerKey: `dino-scrap:${steam}:${selectedSlot}:${capturedAt}`,
    species: dino.species || null,
    metadata: {
      species: dino.species || null,
      growth: Number(dino.growth) || 0,
      isPrime: dino.isPrime === true,
      capturedAt,
      referencePrice: quote.referencePrice,
      scrapPercent: quote.percent,
      catalogId: quote.catalogId || null,
      tier: quote.tier || null,
    },
  };

  // Record the scrap (with its game command) before the delete is sent, so a
  // slow game answer can never delete the dino without paying for it.
  let pendingId = null;
  try {
    await dinoStorage.deleteStoredDino({
      steamId: steam,
      slot: selectedSlot,
      beforePublish: (command) => {
        pendingId = command.id;
        requests.createRequest({
          id: command.id,
          kind: PENDING_KIND,
          steamId: steam,
          status: 'queued',
          commandId: command.id,
          details: { command, payment },
          message: 'Waiting for the game to confirm the scrap.',
        });
      },
    });
  } catch (error) {
    if (pendingId && error.code === 'DINOSTORAGE_COMMAND_TIMEOUT') {
      requests.updateRequest(pendingId, {
        status: 'unknown',
        message: 'The game has not confirmed the delete yet. Coins are paid when it does.',
      });
      const pending = new Error('The game is slow to confirm. Your coins will be added as soon as it confirms the scrap, so please don\'t scrap it again.');
      pending.code = 'DINO_SCRAP_PENDING';
      pending.requestId = pendingId;
      throw pending;
    }
    if (pendingId) {
      requests.updateRequest(pendingId, { status: 'failed', message: error.message, error: error.message });
    }
    throw error;
  }

  const walletResult = payScrap(steam, payment);
  if (pendingId) requests.updateRequest(pendingId, { status: 'completed', message: `Paid ${payment.payout} Valley Coin.` });

  return {
    ok: true,
    slot: selectedSlot,
    species: dino.species || 'Dinosaur',
    payout: quote.payout,
    quote,
    wallet: walletResult.wallet,
    duplicateCredit: Boolean(walletResult.duplicate),
  };
}

function payScrap(steamId, payment) {
  return store.applyWalletTransaction({
    steamId,
    amount: payment.payout,
    kind: 'dino_scrap',
    reason: `Scrapped parked ${payment.species || 'dinosaur'}`,
    idempotencyKey: payment.ledgerKey,
    referenceType: 'dinostorage_slot',
    referenceId: payment.slot,
    metadata: payment.metadata,
  });
}

function sqliteTime(value) {
  const parsed = Date.parse(String(value || '').replace(' ', 'T') + (/[zZ+]/.test(String(value || '').slice(10)) ? '' : 'Z'));
  return Number.isFinite(parsed) ? parsed : null;
}

// Settles scraps whose delete timed out. Safe to run repeatedly: the wallet
// credit uses the same idempotency key as the original attempt.
async function reconcilePendingScraps({ steamId = null, now = Date.now() } = {}) {
  const pending = requests.listRequests({ kind: PENDING_KIND, statuses: [...PENDING_STATUSES], limit: 200 })
    .filter((request) => !steamId || request.steam_id === steamId);
  let paid = 0;
  let failed = 0;
  for (const request of pending) {
    const { command, payment } = request.details || {};
    if (!command || !payment) {
      requests.updateRequest(request.id, { status: 'failed', message: 'Scrap record incomplete.', error: 'incomplete' });
      failed += 1;
      continue;
    }
    let outcome = null;
    try { outcome = await commandBridge.readOutcome(command); } catch { outcome = null; }
    if (outcome?.state === 'failed') {
      requests.updateRequest(request.id, { status: 'failed', message: outcome.message || 'The game refused the delete.', error: outcome.message || null });
      failed += 1;
      continue;
    }
    let deleted = outcome?.state === 'confirmed';
    if (!deleted) {
      const created = sqliteTime(request.created_at);
      if (!created || now - created < SETTLE_BY_STORAGE_AFTER_MS) continue;
      try {
        dinoStorage.invalidateStoredDinoCache(request.steam_id);
        const stored = await dinoStorage.listStoredDinos(request.steam_id);
        const still = stored.find((dino) => dino.slot === payment.slot
          && Math.floor(Number(dino.capturedAt) || 0) === Number(payment.metadata?.capturedAt || 0));
        if (still) {
          requests.updateRequest(request.id, { status: 'failed', message: 'The game never deleted the dinosaur, so nothing was scrapped.', error: 'not_deleted' });
          failed += 1;
          continue;
        }
        deleted = true;
      } catch {
        continue; // Storage unreachable: try again next time.
      }
    }
    if (deleted) {
      payScrap(request.steam_id, payment);
      requests.updateRequest(request.id, { status: 'completed', message: `Paid ${payment.payout} Valley Coin after the game confirmed.` });
      paid += 1;
    }
  }
  return { checked: pending.length, paid, failed };
}

function startScrapReconciler() {
  const intervalMs = Math.max(10_000, Number(process.env.DINO_SCRAP_RECONCILE_INTERVAL_MS || 30_000));
  const timer = setInterval(() => {
    reconcilePendingScraps().catch((error) => console.warn('[dino-scrap-reconcile]', error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = {
  reconcilePendingScraps,
  startScrapReconciler,
  PENDING_KIND,
  ACTIVE_LISTING_STATUSES,
  enabled,
  percent,
  growthPercent,
  tierForDino,
  quoteFromDino,
  quoteStoredDino,
  activeListingForSlot,
  assertNotListed,
  assertNotBeingScrapped,
  scrapStoredDino,
};

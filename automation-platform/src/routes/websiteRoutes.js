const express = require('express');
const officialCatalog = require('../services/officialMarketplaceCatalogService');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const speciesBodyDrop = require('../services/speciesBodyDropService');
const dinoStorage = require('../services/dinoStorageService');
const dinoScrap = require('../services/dinoScrapService');
const audit = require('../services/auditService');
const store = require('../services/automationStore');
const statusService = require('../services/statusService');
const economy = require('../services/economyStore');
const marketplace = require('../services/marketplaceService');
const playtimeRewards = require('../services/playtimeRewardsService');
const questBoosts = require('../services/questBoostService');
const supporterBonuses = require('../services/supporterBonusService');
const dinoMarketplace = require('../services/dinoMarketplaceService');
const dinoGifts = require('../services/dinoGiftService');
const dinoSwaps = require('../services/dinoSwapService');
const parkedDinoMutations = require('../services/parkedDinoMutationService');
const skinPresets = require('../services/skinPresetService');
const skinWear = require('../services/skinWearService');
const officialMarketplaceFulfillment = require('../services/officialMarketplaceFulfillmentService');
const playerPresence = require('../services/playerPresenceService');
const eventRewards = require('../services/eventRewardService');
const eventAttendance = require('../services/eventAttendanceService');
const combatEvents = require('../services/combatEventService');
const discordEvents = require('../services/discordEventService');
const discordPosts = require('../services/discordPostService');
const primeTracker = require('../services/primeTrackerService');
const progression = require('../services/progressionService');

const router = express.Router();
router.use(requireWebsiteToken);
router.get('/milestones/:steamId', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { res.json(require('../services/playerMilestoneService').feed(validateSteamId(req.params.steamId), req.query.after)); }
  catch { res.status(400).json({ error: 'Unable to read player notifications' }); }
});
router.post('/milestones/:steamId/preferences', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { res.json({ preferences: require('../services/playerMilestoneService').get().setPreferences(validateSteamId(req.params.steamId), req.body) }); }
  catch { res.status(400).json({ error: 'Invalid player notification settings' }); }
});
router.use('/premium-skins', require('./premiumSkinsRoutes'));
router.use('/skin-promos', require('./skinPromoRoutes'));
router.use('/skin-gifts', require('./skinGiftRoutes'));
router.use('/skin-trading', require('./skinTradingRoutes').createSkinTradingRouter());

function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw new Error('A valid 17-digit Steam ID is required');
  return steamId;
}

router.get('/server-snapshot', async (_req, res) => {
  try {
    const snapshot = await statusService.getServerSnapshot();
    return res.json({
      configured: snapshot.configured,
      online: snapshot.online,
      players: snapshot.players || [],
      characters: snapshot.characters || [],
      maxPlayers: snapshot.maxPlayers ?? null,
      checkedAt: snapshot.checkedAt || null,
      cached: Boolean(snapshot.cached),
      stale: snapshot.stale === true,
      source: typeof snapshot.source === "string" ? snapshot.source : null,
      error: snapshot.error || null,
    });
  } catch (error) {
    return res.status(503).json({ error: error.message || 'Unable to read cached server snapshot.' });
  }
});

router.post('/wallet/migrate', (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = economy.migrateLegacyWallet({
      legacyUserId: req.body?.legacyUserId,
      steamId,
      balance: req.body?.balance,
    });
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'LEGACY_WALLET_MIGRATION_CONFLICT' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Unable to migrate legacy Valley Coin wallet.',
      code: error.code || null,
    });
  }
});

router.get('/wallet/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const wallet = economy.getWallet(steamId);
    const progress = economy.getPlaytimeProgress(steamId);
    const rewardState = playtimeRewards.state();
    const questState = questBoosts.getQuestStatus(steamId);
    const intervalMs = rewardState.intervalSeconds * 1000;
    const accruedMs = Math.max(0, Number(progress?.accrued_ms || 0));
    const activeBoostPercent = Number(questState.activeBoostPercent || 0);
    const bonusCoins = Math.floor((rewardState.coinsPer5Minutes * activeBoostPercent) / 100);
    const questBoostedCoins = rewardState.coinsPer5Minutes + bonusCoins;
    const supporter = supporterBonuses.applyBonus(questBoostedCoins, steamId);

    res.json({
      ...wallet,
      earning: {
        enabled: rewardState.enabled,
        configured: rewardState.configured,
        coinsPer5Minutes: rewardState.coinsPer5Minutes,
        activeBoostPercent,
        questBoostedCoinsPer5Minutes: questBoostedCoins,
        supporterTier: supporter.tier,
        supporterMultiplier: supporter.multiplier,
        supporterBonusCoinsPer5Minutes: supporter.supporterBonusCoins,
        boostedCoinsPer5Minutes: supporter.payoutCoins,
        intervalSeconds: rewardState.intervalSeconds,
        accruedSeconds: Math.floor(accruedMs / 1000),
        nextRewardInSeconds: rewardState.configured
          ? Math.max(0, Math.ceil((intervalMs - accruedMs) / 1000))
          : null,
        rewardedIntervals: Number(progress?.rewarded_intervals || 0),
      },
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read Valley Coin wallet.' });
  }
});

router.get('/quests/:steamId', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({
      ...questBoosts.getQuestStatus(steamId),
      trackingEnabled: playerPresence.enabled(),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read playtime quests.' });
  }
});

router.post('/prime/:steamId/reset-zones', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const steamId = validateSteamId(req.params.steamId);
    const result = primeTracker.resetZoneVisits({
      steamId,
      lifeId: req.body?.lifeId,
      requestId: req.body?.requestId,
      confirm: req.body?.confirm,
    });
    return res.json(result);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    return res.status(status).json({
      error: status >= 500 ? 'Prime Tracker reset is temporarily unavailable.' : error.message,
      code: error.code || 'RESET_UNAVAILABLE',
    });
  }
});

router.get('/prime/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json(primeTracker.trackerState(steamId));
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read Prime tracker.' });
  }
});

router.get('/progression/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({ profile: progression.getProfile(steamId) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read Hollow Valley progression.' });
  }
});

router.post('/progression/link', (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const link = progression.linkDiscordIdentity({
      steamId,
      discordId: req.body?.discordId,
      discordName: req.body?.discordName,
    });
    res.json({ ok: true, link, profile: progression.getProfile(steamId) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to link Discord progression identity.' });
  }
});

router.get('/leaderboards/progression', (_req, res) => {
  try {
    res.json({ players: progression.getLeaderboard({ limit: 100 }) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read progression leaderboard.' });
  }
});

router.get('/discord-posts', (_req, res) => {
  res.json(discordPosts.getPosts());
});

router.get('/events', (_req, res) => {
  res.json(discordEvents.getEvents());
});

router.get('/events/rewards/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({
      state: eventRewards.state(),
      rewards: eventRewards.listRewards({ steamId, limit: 100 }),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read event rewards.' });
  }
});

router.get('/events/attendance/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({
      state: eventAttendance.state(),
      attendance: eventAttendance.listAttendance({ steamId, includeWithdrawn: true, limit: 250 }),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read event attendance.' });
  }
});

router.post('/events/attendance', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const event = {
      eventId: req.body?.eventId,
      eventTitle: req.body?.eventTitle,
      eventStart: req.body?.eventStart,
      eventEnd: req.body?.eventEnd,
    };
    if (req.body?.attending === false) {
      const result = await audit.run('economy', 'event_rsvp_withdraw', {
        steamId,
        eventId: String(req.body?.eventId || '').trim(),
      }, async () => eventAttendance.withdrawAttendee({
        steamId,
        eventId: req.body?.eventId,
      }), (value) => ({
        changed: Boolean(value.changed),
        status: value.attendance?.status || null,
      }));
      return res.json({ ok: true, ...result });
    }

    const result = await audit.run('economy', 'event_rsvp', {
      steamId,
      eventId: String(req.body?.eventId || '').trim(),
      eventTitle: String(req.body?.eventTitle || '').trim(),
    }, async () => eventAttendance.upsertAttendee({
      steamId,
      event,
      source: 'website_rsvp',
    }), (value) => ({
      duplicate: Boolean(value.duplicate),
      status: value.attendance?.status || null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'EVENT_ATTENDANCE_ALREADY_PAID' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Unable to update event attendance.',
      code: error.code || null,
    });
  }
});

router.get('/map/activity', (req, res) => {
  try {
    const hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 24));
    const analytics = playerPresence.getPresenceAnalytics({ hours });
    const samples = playerPresence.listPresenceSamples({ hours, limit: 5000 });
    const lastSample = samples.at(-1) || null;
    res.json({
      trackingEnabled: analytics.enabled,
      hours: analytics.hours,
      sampleCount: analytics.sampleCount,
      uniquePlayers: analytics.uniquePlayers,
      sessions: analytics.sessions,
      averageOnline: analytics.averageOnline,
      peakConcurrent: analytics.peakConcurrent,
      topSpecies: analytics.topSpecies || [],
      activityTrend: analytics.activityTrend || [],
      lastVerifiedAt: lastSample?.sampledAt || null,
      windowStart: analytics.windowStart,
      windowEnd: analytics.windowEnd,
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read map activity history.' });
  }
});

router.get('/presence/busy-hours', (req, res) => {
  try {
    res.json(playerPresence.getBusyHours({ days: req.query.days }));
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read busy hours.' });
  }
});

router.get('/leaderboards/combat', (req, res) => {
  try {
    const hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 24 * 31));
    res.json(combatEvents.leaderboard({ hours, limit: 100 }));
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read combat leaderboard.' });
  }
});

router.get('/leaderboards/playtime', (req, res) => {
  try {
    const hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 24 * 31));
    const analytics = playerPresence.getPresenceAnalytics({ hours });
    const players = (analytics.topPlayers || []).map((player) => ({
      username: player.name || 'Unknown',
      playtime_minutes: Number(player.trackedMinutes || 0),
      sessions: Number(player.sessions || 0),
    }));
    res.json({
      windowHours: analytics.hours,
      windowStart: analytics.windowStart,
      windowEnd: analytics.windowEnd,
      trackingEnabled: analytics.enabled,
      players,
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read playtime leaderboard.' });
  }
});

// Website monitoring must not refresh the separate authenticated bot-contact source.
router.get('/discord/health', (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if(process.env.STATUS_DISCORD_BRIDGE_HEALTH_ENABLED!=='1')return res.status(503).json({available:false});
  return res.json({available:true,...require('../services/discordBridgeHealthService').getDefaultService().read()});
});

// This is a passive source: never invoke getServerSnapshot/getRconSnapshot here.
router.get('/rcon/health', (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if(process.env.STATUS_RCON_HEALTH_ENABLED!=='1')return res.status(503).json({available:false});
  return res.json({available:true,...require('../services/rconHealthService').getDefaultService().read()});
});

// A health read must not call the catalog endpoint, which performs seeding.
router.get('/marketplace/health', (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if(process.env.STATUS_MARKETPLACE_HEALTH_ENABLED!=='1')return res.status(503).json({available:false});
  return res.json({available:true,...require('../services/marketplaceHealthService').readMarketplaceHealth(economy.db)});
});

router.get('/marketplace/catalog', (req, res) => {
  officialCatalog.seedOfficialCatalog();
  const deals = require('../services/dinoShopDealsService');
  const catalog = deals.decorate(economy.listCatalog({ activeOnly: true }), { supporterTier: req.query.supporterTier || null });
  res.json({ catalog, deals: { enabled: deals.config().enabled, sales: deals.config().enabled ? deals.activeSales() : [] } });
});

// Staff: Dino Shop sales and limited stock. The website restricts these to admins.
router.get('/marketplace/deals', (_req, res) => {
  res.json(require('../services/dinoShopDealsService').staffState());
});

router.post('/marketplace/deals/:action', (req, res) => {
  const deals = require('../services/dinoShopDealsService');
  const b = req.body || {};
  try {
    switch (req.params.action) {
      case 'sale': return res.json(deals.createSale({ name: b.name, scope: b.scope, target: b.target, percent: b.percent, startsAt: b.startsAt || Date.now(), endsAt: b.endsAt, createdBy: b.staffSteamId || null }));
      case 'end-sale': return res.json(deals.endSale(b.saleId));
      case 'stock': return res.json(deals.setStock(b.catalogId, b.remaining));
      default: return res.sendStatus(404);
    }
  } catch (error) {
    return res.status(Number.isInteger(error.status) ? error.status : 400).json(error.payload || { error: error.message });
  }
});

router.put('/marketplace/catalog/:catalogId', (req, res) => {
  try {
    const item = officialCatalog.updateOfficialCatalogItem({
      catalogId: String(req.params.catalogId || '').trim(),
      price: req.body?.price,
      active: req.body?.active,
    });
    res.json({ ok: true, item });
  } catch (error) {
    res.status(error.code === 'CATALOG_ITEM_UNAVAILABLE' ? 404 : 400).json({ error: error.message || 'Unable to update marketplace item.' });
  }
});

router.get('/marketplace/orders/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 25));
    res.json({ orders: economy.listOrders({ steamId, limit }) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read marketplace orders.' });
  }
});

router.post('/marketplace/catalog/:catalogId/buy', async (req, res) => {
  const catalogId = String(req.params.catalogId || '').trim();
  const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'marketplace_purchase', {
      catalogId,
      steamId,
    }, async () => marketplace.purchaseCatalogItemWithCapacity({
      steamId,
      catalogId,
      idempotencyKey,
      supporterTier: req.body?.supporterTier || null,
    }), (value) => ({
      orderId: value.order?.id || null,
      duplicate: Boolean(value.duplicate),
      balance: value.wallet?.balance ?? null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    if (error.code === 'MARKETPLACE_WRITE_DISABLED') {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    if (error.code === 'INSUFFICIENT_FUNDS') {
      return res.status(402).json({ error: error.message });
    }
    if (error.code === 'MARKETPLACE_WRITE_DISABLED' || error.code === 'OFFICIAL_MARKETPLACE_FULFILLMENT_DISABLED') {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    if (error.code === 'CATALOG_ITEM_UNAVAILABLE') {
      return res.status(404).json({ error: error.message });
    }
    res.status(Number.isInteger(error.status) ? error.status : 400).json({ error: error.message || 'Marketplace purchase failed.', code: error.code || null });
  }
});

router.get('/marketplace/state', (_req, res) => {
  const writeEnabled = dinoMarketplace.writeEnabled();
  res.json({
    writeEnabled,
    officialCatalogEnabled: writeEnabled && officialMarketplaceFulfillment.enabled(),
    officialFulfillmentEnabled: officialMarketplaceFulfillment.enabled(),
    reconcileIntervalMs: Math.max(5000, Number(process.env.MARKETPLACE_RECONCILE_INTERVAL_MS || 15000)),
  });
});

router.get('/marketplace/listings', (_req, res) => {
  res.json({ listings: dinoMarketplace.listPublicListings({ limit: 200 }) });
});

router.get('/marketplace/prices', (_req, res) => {
  res.json({ days: 90, prices: dinoMarketplace.priceHistory({ days: 90 }) });
});

// Dino gifts. The website has already checked that the two players are friends.
function giftError(res, error) {
  const status = Number.isInteger(error.status) ? error.status
    : error.code === 'DINO_FILE_NOT_FOUND' ? 404
      : ['DINO_LISTED', 'DINO_SCRAP_PENDING', 'DINO_LEAVING'].includes(error.code) ? 409 : 400;
  res.status(status).json({ error: error.message || 'That did not work.', code: error.code || null, ...(status === 202 ? { pending: true } : {}) });
}

router.get('/dino-gifts/:steamId', (req, res) => {
  try { res.json(dinoGifts.listGifts(req.params.steamId)); } catch (error) { giftError(res, error); }
});

router.post('/dino-gifts', async (req, res) => {
  try {
    const body = { senderSteamId: req.body?.steamId, recipientSteamId: req.body?.recipientSteamId, slot: req.body?.slot, requestKey: req.body?.requestKey };
    const result = await audit.run('website', 'dino_gift_send', body, () => dinoGifts.sendGift(body),
      (value) => ({ giftId: value.gift.id, status: value.gift.status, duplicate: value.duplicate }));
    res.json({ ok: true, ...result });
  } catch (error) { giftError(res, error); }
});

router.post('/dino-gifts/:id/decide', async (req, res) => {
  try {
    const body = { steamId: req.body?.steamId, giftId: req.params.id, decision: req.body?.decision };
    const result = await audit.run('website', 'dino_gift_decide', body, () => dinoGifts.decideGift(body),
      (value) => ({ giftId: value.gift.id, status: value.gift.status }));
    res.json({ ok: true, ...result });
  } catch (error) { giftError(res, error); }
});

// Dino swaps. The website has already checked that the two players are friends.
router.get('/dino-swaps/:steamId', (req, res) => {
  try { res.json(dinoSwaps.listSwaps(req.params.steamId)); } catch (error) { giftError(res, error); }
});

const swapRoute = (action, run) => async (req, res) => {
  try {
    const body = { ...req.body, swapId: req.params.id };
    const result = await audit.run('website', `dino_swap_${action}`, body, () => run(body),
      (value) => ({ swapId: value.swap.id, status: value.swap.status }));
    res.json({ ok: true, ...result });
  } catch (error) { giftError(res, error); }
};
router.post('/dino-swaps', swapRoute('start', dinoSwaps.startSwap));
router.post('/dino-swaps/:id/offer', swapRoute('offer', dinoSwaps.offerDino));
router.post('/dino-swaps/:id/agree', swapRoute('agree', dinoSwaps.agreeSwap));
router.post('/dino-swaps/:id/stop', swapRoute('stop', dinoSwaps.stopSwap));

router.get('/marketplace/listings/mine/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({ listings: dinoMarketplace.listSellerListings(steamId, { limit: 200 }) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read marketplace listings.' });
  }
});

router.post('/marketplace/listings', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'marketplace_list_dino', {
      steamId,
      slot: req.body?.slot || null,
      price: Number(req.body?.price) || null,
    }, async () => dinoMarketplace.createDinoListing({
      sellerSteamId: steamId,
      slot: req.body?.slot,
      price: req.body?.price,
      idempotencyKey: req.body?.idempotencyKey,
    }), (value) => ({
      listingId: value.listing?.id || null,
      duplicate: Boolean(value.duplicate),
      status: value.listing?.status || null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'MARKETPLACE_WRITE_DISABLED' ? 503 :
      ['DINO_ALREADY_LISTED', 'DINO_SCRAP_PENDING', 'DINO_LEAVING'].includes(error.code) ? 409 :
      error.code === 'DINO_FILE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to list parked dinosaur.' });
  }
});

router.post('/marketplace/listings/:listingId/buy', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'marketplace_buy_listing', {
      listingId: req.params.listingId,
      buyerSteamId: steamId,
    }, async () => dinoMarketplace.buyDinoListing({
      buyerSteamId: steamId,
      listingId: req.params.listingId,
      idempotencyKey: req.body?.idempotencyKey,
    }), (value) => ({
      listingId: value.listing?.id || null,
      status: value.listing?.status || null,
      duplicate: Boolean(value.duplicate),
      balance: value.wallet?.balance ?? null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : error.code === 'MARKETPLACE_WRITE_DISABLED' ? 503 :
      error.code === 'INSUFFICIENT_FUNDS' ? 402 :
      error.code === 'LISTING_NOT_FOUND' ? 404 :
      error.code === 'TRANSFER_UNCERTAIN' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Marketplace listing purchase failed.',
      code: error.code || null,
    });
  }
});

router.post('/marketplace/listings/:listingId/cancel', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'marketplace_cancel_listing', {
      listingId: req.params.listingId,
      sellerSteamId: steamId,
    }, async () => dinoMarketplace.cancelDinoListing({
      sellerSteamId: steamId,
      listingId: req.params.listingId,
    }), (value) => ({
      listingId: value.listing?.id || null,
      status: value.listing?.status || null,
      duplicate: Boolean(value.duplicate),
    }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'MARKETPLACE_WRITE_DISABLED' ? 503 :
      error.code === 'LISTING_NOT_FOUND' ? 404 :
      error.code === 'TRANSFER_UNCERTAIN' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Marketplace listing cancellation failed.',
      code: error.code || null,
    });
  }
});

router.get('/dinostorage/stored/:steamId/:slot/mutations', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json(await parkedDinoMutations.getMutationEditor(steamId, req.params.slot));
  } catch (error) {
    const status = error.code === 'DINO_FILE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to read parked dino mutations.' });
  }
});

router.put('/dinostorage/stored/:steamId/:slot/mutations', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const result = await audit.run('website', 'parked_dino_mutations', {
      steamId,
      slot: req.params.slot,
    }, async () => parkedDinoMutations.updateMutations({
      steamId,
      slot: req.params.slot,
      mutations: req.body?.mutations || {},
    }), (value) => ({
      slot: value.slot,
      mutationCount: Object.values(value.mutations || {}).filter(Boolean).length,
    }));
    res.status(result.pending ? 202 : 200).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'PARKED_DINO_EDIT_DISABLED' ? 503 :
      error.code === 'DINO_FILE_NOT_FOUND' ? 404 :
      error.code === 'DUPLICATE_MUTATION' || error.code === 'MUTATION_NOT_ALLOWED' ? 400 : 400;
    res.status(status).json({ error: error.message || 'Unable to update parked dino mutations.', code: error.code || null, requestId: error.requestId || null });
  }
});

router.get('/dinostorage/stored/:steamId/:slot/mutations/requests/:requestId', async (req, res) => {
  try {
    const result = await parkedDinoMutations.getMutationEditStatus({
      steamId: validateSteamId(req.params.steamId),
      slot: dinoStorage.validateSlot(req.params.slot),
      requestId: req.params.requestId,
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    const status = error.code === 'MUTATION_EDIT_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to check mutation edit.' });
  }
});

router.get('/skins/store', (req, res) => {
  try {
    const steamId = req.query.steamId ? validateSteamId(req.query.steamId) : null;
    const species = req.query.species ? String(req.query.species) : null;
    res.json({
      systemEnabled: skinPresets.systemEnabled(),
      applyEnabled: skinPresets.applyEnabled(),
      liveWearEnabled: skinPresets.liveWearEnabled(),
      createCost: skinPresets.createCost(),
      skins: skinPresets.listStore(steamId, { species }),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read the skin store.' });
  }
});

router.get('/skins/share/:shareCode', (req, res) => {
  try {
    res.json({ preset: skinPresets.getSharedPreset(req.params.shareCode) });
  } catch (error) {
    res.status(error.code === 'SKIN_SHARE_NOT_FOUND' ? 404 : 400)
      .json({ error: error.message || 'Unable to read shared skin.' });
  }
});

router.get('/skins/:steamId', (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const species = req.query.species ? String(req.query.species) : null;
    res.json({
      systemEnabled: skinPresets.systemEnabled(),
      applyEnabled: skinPresets.applyEnabled(),
      createCost: skinPresets.createCost(),
      presets: skinPresets.listAvailablePresets(steamId, { species }),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read skin presets.' });
  }
});

router.post('/skins/studio', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_studio_save', {
      steamId,
      species: req.body?.species || null,
      nameLength: String(req.body?.name || '').trim().length,
    }, async () => skinPresets.createPresetFromStudio({
      steamId,
      species: req.body?.species,
      name: req.body?.name,
      description: req.body?.description,
      skin: req.body?.skin,
      idempotencyKey: req.body?.idempotencyKey,
    }), (value) => ({
      presetId: value.preset?.id || null,
      species: value.preset?.species || null,
      duplicate: Boolean(value.duplicate),
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_SYSTEM_DISABLED' ? 503 : 400;
    res.status(status).json({ error: error.message || 'Unable to save Skin Studio design.', code: error.code || null });
  }
});

router.post('/skins/import', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await skinPresets.importSharedPreset({
      steamId,
      shareCode: req.body?.shareCode,
      idempotencyKey: req.body?.idempotencyKey,
    });
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_SHARE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to import shared skin.', code: error.code || null });
  }
});

router.post('/skins/from-stored', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_preset_create', {
      steamId,
      slot: req.body?.slot || null,
      nameLength: String(req.body?.name || '').trim().length,
    }, async () => skinPresets.createPresetFromStored({
      steamId,
      slot: req.body?.slot,
      name: req.body?.name,
      idempotencyKey: req.body?.idempotencyKey,
      supporterTier: req.body?.supporterTier || null,
    }), (value) => ({
      presetId: value.preset?.id || null,
      species: value.preset?.species || null,
      duplicate: Boolean(value.duplicate),
      balance: value.wallet?.balance ?? null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_SYSTEM_DISABLED' ? 503 :
      error.code === 'INSUFFICIENT_FUNDS' ? 402 :
      error.code === 'DINO_FILE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to create skin preset.', code: error.code || null });
  }
});

router.post('/skins/:presetId/grant', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const grantedBySteamId = req.body?.grantedBySteamId ? validateSteamId(req.body.grantedBySteamId) : null;
    const result = await audit.run('website', 'skin_exclusive_grant', {
      steamId,
      presetId: req.params.presetId,
      grantedBySteamId,
    }, async () => skinPresets.grantExclusivePreset({
      presetId: req.params.presetId,
      steamId,
      grantedBySteamId,
      note: req.body?.note,
    }), (value) => ({
      presetId: value.preset?.id || null,
      steamId: value.grant?.steam_id || steamId,
      exclusive: Boolean(value.preset?.exclusive),
    }));
    res.status(201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_SYSTEM_DISABLED' ? 503 :
      error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to grant exclusive skin.', code: error.code || null });
  }
});

router.post('/skins/:presetId/revoke', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_exclusive_revoke', {
      steamId,
      presetId: req.params.presetId,
    }, async () => skinPresets.revokeExclusiveGrant({
      presetId: req.params.presetId,
      steamId,
    }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to revoke exclusive skin.', code: error.code || null });
  }
});

router.get('/skins/:presetId/grants', (req, res) => {
  try {
    res.json({ ok: true, ...skinPresets.listExclusiveGrants(req.params.presetId) });
  } catch (error) {
    res.status(error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400)
      .json({ error: error.message || 'Unable to list exclusive skin grants.', code: error.code || null });
  }
});

router.put('/skins/:presetId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const preset = await audit.run('website', 'skin_preset_update', {
      steamId,
      presetId: req.params.presetId,
    }, async () => skinPresets.updatePreset({
      steamId,
      presetId: req.params.presetId,
      species: req.body?.species,
      name: req.body?.name,
      description: req.body?.description,
      skin: req.body?.skin,
    }));
    res.json({ ok: true, preset });
  } catch (error) {
    const status = error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to update skin preset.', code: error.code || null });
  }
});

router.delete('/skins/:presetId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_preset_delete', {
      steamId,
      presetId: req.params.presetId,
    }, async () => skinPresets.deletePreset({ steamId, presetId: req.params.presetId }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to delete skin preset.', code: error.code || null });
  }
});

router.post('/skins/:presetId/buy', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_purchase', {
      steamId,
      presetId: req.params.presetId,
    }, async () => skinPresets.purchasePreset({
      steamId,
      presetId: req.params.presetId,
      idempotencyKey: req.body?.idempotencyKey,
      supporterTier: req.body?.supporterTier || null,
    }), (value) => ({
      presetId: value.preset?.id || null,
      duplicate: Boolean(value.duplicate),
      balance: value.wallet?.balance ?? null,
    }));
    res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_SYSTEM_DISABLED' ? 503 :
      error.code === 'INSUFFICIENT_FUNDS' ? 402 :
      error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to unlock skin.', code: error.code || null });
  }
});

router.get('/skins/wear-state/:steamId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json({ ok: true, ...(await skinWear.getWearState(steamId)) });
  } catch (error) {
    res.status(400).json({
      error: error.message || 'Unable to read Wear Live status.',
      code: error.code || null,
    });
  }
});

router.post('/skins/wear-retry', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_live_wear_retry', {
      steamId,
    }, async () => skinWear.retryLastWear(steamId, { supporterTier: req.body?.supporterTier || null }), (value) => ({
      presetId: value.preset?.id || null,
      requestId: value.requestId || null,
      confirmed: Boolean(value.confirmed),
    }));
    res.status(result.confirmed ? 200 : 202).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_WEAR_RETRY_NOT_FOUND' ? 404 :
      error.code === 'SKIN_WEAR_ALREADY_VERIFIED' ? 409 :
      error.code === 'SKIN_LIVE_WEAR_DISABLED' ? 503 :
      error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 :
      error.code === 'SKIN_WEAR_FAILED' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Unable to retry Wear Live.',
      code: error.code || null,
      requestId: error.requestId || null,
    });
  }
});

router.post('/skins/wear-reset', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_live_wear_reset', {
      steamId,
    }, async () => skinWear.resetFailedWear(steamId), (value) => ({
      latestStatus: value.latestJob?.status || null,
      activeAssignment: value.assignment?.presetId || null,
    }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_WEAR_RESET_NOT_FOUND' ? 404 :
      error.code === 'SKIN_WEAR_RESET_NOT_FAILED' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Unable to reset Wear Live.',
      code: error.code || null,
    });
  }
});

router.post('/skins/:presetId/wear', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_live_wear', {
      steamId,
      presetId: req.params.presetId,
    }, async () => skinWear.wearPreset({
      steamId,
      presetId: req.params.presetId,
      supporterTier: req.body?.supporterTier || null,
    }), (value) => ({
      presetId: value.preset?.id || null,
      requestId: value.requestId || null,
      confirmed: Boolean(value.confirmed),
    }));
    res.status(result.confirmed ? 200 : 202).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'SKIN_LIVE_WEAR_DISABLED' ? 503 :
      error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 :
      error.code === 'SKIN_WEAR_FAILED' ? 409 : 400;
    res.status(status).json({
      error: error.message || 'Unable to wear skin.',
      code: error.code || null,
      requestId: error.requestId || null,
    });
  }
});

router.post('/skins/:presetId/publish', (req, res) => {
  try {
    const preset = skinPresets.publishPreset({
      presetId: req.params.presetId,
      price: req.body?.price,
      description: req.body?.description,
      published: req.body?.published !== false,
    });
    res.json({ ok: true, preset });
  } catch (error) {
    res.status(error.code === 'SKIN_PRESET_NOT_FOUND' ? 404 : 400)
      .json({ error: error.message || 'Unable to publish skin.', code: error.code || null });
  }
});

router.post('/skins/:presetId/apply', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const result = await audit.run('website', 'skin_preset_apply', {
      steamId,
      slot: req.body?.slot || null,
      presetId: req.params.presetId,
    }, async () => skinPresets.applyPreset({
      steamId,
      slot: req.body?.slot,
      presetId: req.params.presetId,
      supporterTier: req.body?.supporterTier || null,
    }), (value) => ({
      presetId: value.preset?.id || null,
      slot: value.slot,
      species: value.species,
    }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'PARKED_DINO_EDIT_DISABLED' ? 503 :
      error.code === 'SKIN_PRESET_NOT_FOUND' || error.code === 'DINO_FILE_NOT_FOUND' ? 404 :
      error.code === 'SKIN_SPECIES_MISMATCH' ? 409 : 400;
    res.status(status).json({ error: error.message || 'Unable to apply skin preset.', code: error.code || null });
  }
});

router.get('/bodydrop/cooldown/:steamId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    res.json(await speciesBodyDrop.getBodyDropState(steamId));
  } catch (error) {
    const unavailable = /server|rcon|connection|timeout/i.test(error.message || '');
    res.status(unavailable ? 503 : 400).json({ error: error.message });
  }
});

router.post('/bodydrop', async (req, res) => {
  const dropType = String(req.body?.dropType || '').trim();
  try {
    const request = await audit.run('website', 'bodydrop_request', { dropType },
      () => speciesBodyDrop.requestBodyDrop({ steamId: req.body?.steamId, dropType }),
      (value) => ({ requestId: value.id, status: value.status }));
    res.status(202).json({ ok: true, request });
  } catch (error) {
    if (error.code === 'BODYDROP_COOLDOWN') {
      return res.status(429).json({ error: error.message, cooldown: error.cooldown });
    }
    if (error.code === 'BODYDROP_INELIGIBLE' || error.code === 'BODYDROP_DIET_MISMATCH') {
      return res.status(403).json({
        error: error.message,
        eligibility: error.eligibility,
        allowedDropTypes: error.allowedDropTypes || [],
      });
    }
    const unavailable = /server|rcon|connection|timeout/i.test(error.message || '');
    res.status(unavailable ? 503 : 400).json({ error: error.message || 'BodyDrop request failed.' });
  }
});

router.get('/dinostorage/active-character/:steamId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const snapshot = await statusService.getServerSnapshot();
    if (!snapshot.online) return res.json({ active: false, reason: 'server_offline' });

    const character = (snapshot.characters || []).find((entry) => entry.steamId === steamId);
    if (!character) return res.json({ active: false, reason: 'not_in_game' });

    res.json({
      active: true,
      character: {
        name: character.name || null,
        species: character.species || null,
        gender: character.gender || null,
        growth: Number.isFinite(character.growth) ? character.growth : null,
        health: Number.isFinite(character.health) ? character.health : null,
        stamina: Number.isFinite(character.stamina) ? character.stamina : null,
        hunger: Number.isFinite(character.hunger) ? character.hunger : null,
        thirst: Number.isFinite(character.thirst) ? character.thirst : null,
        isPrime: character.isPrime === true,
        mutations: Array.isArray(character.mutations) ? character.mutations : [],
        location: character.location || null,
      },
    });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read active character.' });
  }
});

router.get('/dinostorage/:steamId', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    await dinoScrap.reconcilePendingScraps({ steamId }).catch(() => null);
    const dinos = (await dinoStorage.listStoredDinos(steamId)).map((dino) => ({
      ...dino,
      scrap: dinoScrap.quoteFromDino(dino),
    }));
    res.json({ steamId, dinos });
  } catch (error) {
    res.status(502).json({ error: error.message || 'Unable to list DinoStorage slots.' });
  }
});

router.get('/dinostorage/stored/:steamId/:slot/scrap-quote', async (req, res) => {
  try {
    const steamId = validateSteamId(req.params.steamId);
    const result = await dinoScrap.quoteStoredDino(steamId, req.params.slot);
    res.json({ ok: true, slot: result.dino.slot, species: result.dino.species, ...result.quote });
  } catch (error) {
    const status = error.code === 'DINO_FILE_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: error.message || 'Unable to quote dinosaur scrap value.', code: error.code || null });
  }
});

async function dinoAction(req, res, action) {
  const slot = String(req.body?.slot || 'default').trim();
  try {
    if (action === 'redeem') {
      await dinoScrap.reconcilePendingScraps({ steamId: String(req.body?.steamId || '') }).catch(() => null);
      dinoScrap.assertNotBeingScrapped(req.body?.steamId, slot);
    }
    const request = await audit.run('website', `dinostorage_${action}`, { slot },
      () => dinoStorage.requestDinoStorageAction({
        action,
        steamId: req.body?.steamId,
        slot,
      }),
      (value) => ({ requestId: value.id, status: value.status }));
    res.status(202).json({ ok: true, completionConfirmed: false, request });
  } catch (error) {
    if (error.code === 'DINOSTORAGE_PENDING') {
      return res.status(409).json({ error: error.message, request: error.request });
    }
    if (['DINO_SCRAP_PENDING', 'DINO_LEAVING'].includes(error.code)) return res.status(409).json({ error: error.message, code: error.code });
    res.status(Number.isInteger(error.status) ? error.status : 502).json({ error: error.message || `DinoStorage ${action} failed.`, code: error.code || null });
  }
}

router.post('/dinostorage/store', (req, res) => dinoAction(req, res, 'store'));
router.post('/dinostorage/redeem', (req, res) => dinoAction(req, res, 'redeem'));

router.post('/dinostorage/delete', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const slot = dinoStorage.validateSlot(req.body?.slot);
    dinoScrap.assertNotListed(steamId, slot);
    dinoScrap.assertNotBeingScrapped(steamId, slot);
    const dino = await dinoStorage.getStoredDino(steamId, slot);
    const result = await audit.run('website', 'dinostorage_delete', { steamId, slot },
      () => dinoStorage.deleteStoredDino({ steamId, slot }),
      (value) => ({ requestId: value.command?.id || null, slot }));
    res.json({ ok: true, slot, species: dino.species, message: `${dino.species} deleted from My Dinos.`, result });
  } catch (error) {
    const status = error.code === 'DINO_FILE_NOT_FOUND' ? 404 :
      ['DINO_LISTED', 'DINO_SCRAP_PENDING', 'DINO_LEAVING'].includes(error.code) ? 409 :
      error.code === 'DINOSTORAGE_COMMAND_TIMEOUT' ? 504 : 400;
    res.status(status).json({ error: error.message || 'Unable to delete parked dinosaur.', code: error.code || null });
  }
});

router.post('/dinostorage/scrap', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const slot = dinoStorage.validateSlot(req.body?.slot);
    const result = await audit.run('website', 'dinostorage_scrap', { steamId, slot },
      () => dinoScrap.scrapStoredDino({ steamId, slot }),
      (value) => ({ slot: value.slot, species: value.species, payout: value.payout, balance: value.wallet?.balance ?? null }));
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'DINO_FILE_NOT_FOUND' ? 404 :
      ['DINO_LISTED', 'DINO_LEAVING'].includes(error.code) ? 409 :
      error.code === 'DINO_SCRAP_DISABLED' ? 503 :
      error.code === 'DINO_SCRAP_UNAVAILABLE' ? 409 :
      error.code === 'DINO_SCRAP_PENDING' ? 202 :
      error.code === 'DINOSTORAGE_COMMAND_TIMEOUT' ? 504 : 400;
    res.status(status).json({
      error: error.message || 'Unable to scrap parked dinosaur.',
      code: error.code || null,
      ...(error.code === 'DINO_SCRAP_PENDING' ? { pending: true, requestId: error.requestId || null } : {}),
    });
  }
});

router.get('/requests/:id', (req, res) => {
  try {
    const steamId = validateSteamId(req.query.steamId);
    const request = store.getRequest(String(req.params.id || '').trim());
    if (!request || request.steam_id !== steamId) return res.status(404).json({ error: 'Automation request not found.' });
    res.json({ request });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

module.exports = router;

const readServerSnapshot = require('./resilientRead').createResilientRead();
function requireConfig() {
  const baseUrl = String(process.env.AUTOMATION_SERVICE_URL || '').trim().replace(/\/$/, '');
  const token = String(process.env.HOLLOW_VALLEY_API_TOKEN || '').trim();
  const timeoutMs = Math.max(1000, Math.min(30000, Number(process.env.AUTOMATION_SERVICE_TIMEOUT_MS || 8000)));
  if (!baseUrl) throw new Error('AUTOMATION_SERVICE_URL is not configured');
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('AUTOMATION_SERVICE_URL must be an http(s) URL');
  if (!token) throw new Error('HOLLOW_VALLEY_API_TOKEN is not configured');
  return { baseUrl, token, timeoutMs };
}

function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw new Error('A valid 17-digit Steam ID is required');
  return steamId;
}

function validateRequestId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid automation request ID');
  return id;
}

async function callAdmin(path, { method = 'GET', body } = {}) {
  if (typeof globalThis.fetch !== 'function') throw new Error('A fetch implementation is required');
  const baseUrl = String(process.env.AUTOMATION_SERVICE_URL || '').trim().replace(/\/$/, '');
  const token = String(process.env.AUTOMATION_ADMIN_TOKEN || '').trim();
  const timeoutMs = Math.max(1000, Math.min(30000, Number(process.env.AUTOMATION_SERVICE_TIMEOUT_MS || 8000)));
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('AUTOMATION_SERVICE_URL is not configured');
  if (!token) {
    const error = new Error('Automation admin API is not configured');
    error.status = 503;
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${baseUrl}/api/admin${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      const error = new Error(payload?.error || `Automation admin request failed (${response.status})`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('Automation service request timed out');
      timeoutError.code = 'AUTOMATION_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function call(path, { method = 'GET', body, timeoutMs: requestTimeoutMs, signal: requestSignal } = {}) {
  if (typeof globalThis.fetch !== 'function') throw new Error('A fetch implementation is required');
  const { baseUrl, token, timeoutMs } = requireConfig();
  const controller = new AbortController();
  const signal = requestSignal ? AbortSignal.any([controller.signal, requestSignal]) : controller.signal;
  const effectiveTimeoutMs = requestTimeoutMs == null ? timeoutMs :
    Math.max(1000, Math.min(30000, Number(requestTimeoutMs) || timeoutMs));
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  timer.unref?.();
  try {
    const request = async () => {
    const response = await fetch(`${baseUrl}/api/website${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      const error = new Error(payload?.error || `Automation service request failed (${response.status})`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
    };
    return await (method === 'GET' && path === '/server-snapshot'
      ? readServerSnapshot(request, controller.signal) : request());
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('Automation service request timed out');
      timeoutError.code = 'AUTOMATION_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function publishTerritoryWarFeedEvent(event) {
  return call('/territory-wars/feed', { method: 'POST', body: event });
}

function getServerSnapshot() {
  return call('/server-snapshot');
}

function getActiveCharacter(steamId) {
  return call(`/dinostorage/active-character/${encodeURIComponent(validateSteamId(steamId))}`);
}

function listStoredDinos(steamId) {
  return call(`/dinostorage/${encodeURIComponent(validateSteamId(steamId))}`);
}

function getMembershipStorage(steamId) {
  return call(`/membership-storage/${encodeURIComponent(validateSteamId(steamId))}`);
}

function requestDinoAction(action, { steamId, slot }) {
  if (!['store', 'redeem'].includes(action)) throw new Error('Unsupported DinoStorage action');
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call(`/dinostorage/${action}`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), slot: selectedSlot },
  });
}

function deleteStoredDino({ steamId, slot }) {
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call('/dinostorage/delete', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), slot: selectedSlot },
  });
}

function scrapStoredDino({ steamId, slot }) {
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call('/dinostorage/scrap', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), slot: selectedSlot },
    timeoutMs: 25000,
  });
}

function getRequestStatus(requestId, steamId) {
  return call(`/requests/${encodeURIComponent(validateRequestId(requestId))}?steamId=${encodeURIComponent(validateSteamId(steamId))}`);
}

function getBodyDropCooldown(steamId) {
  return call(`/bodydrop/cooldown/${encodeURIComponent(validateSteamId(steamId))}`);
}

function requestBodyDrop({ steamId, dropType }) {
  const type = String(dropType || '').trim();
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(type)) throw new Error('Invalid body drop type');
  return call('/bodydrop', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), dropType: type },
  });
}

function getSelfSlayState(steamId, { supporter = false } = {}) {
  const query = supporter ? '?supporter=1' : '';
  return call(`/self-slay/${encodeURIComponent(validateSteamId(steamId))}${query}`);
}

function requestSelfSlay({ steamId, supporter = false }) {
  return call('/self-slay', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), supporter: supporter === true },
    timeoutMs: 15000,
  });
}

// Dino Care (#32): heal or unstuck the player's own dinosaur for Valley Coin.
function getDinoCareState(steamId) {
  return call(`/dino-care/${encodeURIComponent(validateSteamId(steamId))}`);
}

function requestDinoCare({ steamId, service }) {
  if (!['heal', 'unstuck'].includes(service)) throw new Error('Choose heal or unstuck.');
  return call('/dino-care', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), service },
    timeoutMs: 15000,
  });
}

// Supporter tiers are only ever read from the signed-in account by the
// website routes; anything else is dropped here.
function tierQuery(supporterTier, joiner = '?') {
  return SUPPORTER_TIERS.has(supporterTier) ? `${joiner}supporterTier=${supporterTier}` : '';
}
function tierValue(supporterTier) {
  return SUPPORTER_TIERS.has(supporterTier) ? supporterTier : null;
}

function getTeleportState(steamId, { supporterTier = null } = {}) {
  return call(`/teleport/${encodeURIComponent(validateSteamId(steamId))}${tierQuery(supporterTier)}`);
}

function requestTeleport({ steamId, targetSteamId, groupId = null, payWith = 'coins', supporterTier = null }) {
  return call('/teleport', {
    method: 'POST',
    body: {
      supporterTier: tierValue(supporterTier),
      steamId: validateSteamId(steamId),
      targetSteamId: validateSteamId(targetSteamId),
      groupId: groupId == null ? null : String(groupId),
      payWith: payWith === 'points' ? 'points' : 'coins',
    },
    timeoutMs: 15000,
  });
}

function auctionPath(id) {
  const value = String(id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(value)) {
    const error = new Error('Auction not found.');
    error.status = 404;
    throw error;
  }
  return encodeURIComponent(value);
}

function listAuctions(viewerSteamId = null, { supporterTier = null } = {}) {
  const query = viewerSteamId ? `?viewer=${encodeURIComponent(validateSteamId(viewerSteamId))}${tierQuery(supporterTier, '&')}` : '';
  return call(`/auctions${query}`);
}

function listMyAuctions(steamId) {
  return call(`/auctions/mine/${encodeURIComponent(validateSteamId(steamId))}`);
}

function listAuctionableSkins(steamId) {
  return call(`/auctions/skins/${encodeURIComponent(validateSteamId(steamId))}`);
}

function listStaffAuctions() {
  return call('/auctions/staff');
}

function getAuction(id, viewerSteamId = null) {
  const query = viewerSteamId ? `?viewer=${encodeURIComponent(validateSteamId(viewerSteamId))}` : '';
  return call(`/auctions/${auctionPath(id)}${query}`);
}

function createAuction(body) {
  return call('/auctions', {
    method: 'POST',
    body: { ...body, supporterTier: tierValue(body.supporterTier), steamId: validateSteamId(body.steamId) },
    timeoutMs: 20000,
  });
}

function bidOnAuction(id, { steamId, amount }) {
  return call(`/auctions/${auctionPath(id)}/bid`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), amount },
  });
}

function cancelAuction(id, { steamId, staffOverride = false }) {
  return call(`/auctions/${auctionPath(id)}/cancel`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), staffOverride: staffOverride === true },
    timeoutMs: 20000,
  });
}

function listBounties(viewerSteamId = null) {
  const query = viewerSteamId ? `?viewer=${encodeURIComponent(validateSteamId(viewerSteamId))}` : '';
  return call(`/bounties${query}`);
}

function getHeatBoard(viewerSteamId = null) {
  const query = viewerSteamId ? `?viewer=${encodeURIComponent(validateSteamId(viewerSteamId))}` : '';
  return call(`/heat${query}`);
}

function searchBountyTargets(query) {
  return call(`/bounties/targets?q=${encodeURIComponent(String(query || '').slice(0, 64))}`);
}

function listStaffBounties() {
  return call('/bounties/staff');
}

function placeBounty({ steamId, targetSteamId, amount, idempotencyKey }) {
  return call('/bounties', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), targetSteamId: validateSteamId(targetSteamId), amount, idempotencyKey },
  });
}

function placeStaffBounty({ steamId, targetSteamId, amount, note = '', idempotencyKey }) {
  return call('/bounties/staff', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), targetSteamId: validateSteamId(targetSteamId), amount, note, idempotencyKey },
  });
}

function cancelBounty(id, { steamId }) {
  const bountyId = String(id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(bountyId)) {
    const error = new Error('Bounty not found.');
    error.status = 404;
    throw error;
  }
  return call(`/bounties/${encodeURIComponent(bountyId)}/cancel`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId) },
  });
}

function getPoints(steamId) {
  return call(`/points/${encodeURIComponent(validateSteamId(steamId))}`);
}

function pointsAction(action, { steamId, ...body }) {
  if (!['convert', 'crate', 'skin'].includes(action)) throw new Error('Unknown Valley Points action');
  return call(`/points/${action}`, { method: 'POST', body: { ...body, steamId: validateSteamId(steamId) } });
}

function getWallet(steamId) {
  return call(`/wallet/${encodeURIComponent(validateSteamId(steamId))}`);
}

function getQuests(steamId) {
  return call(`/quests/${encodeURIComponent(validateSteamId(steamId))}`);
}

function getProgression(steamId) {
  return call(`/progression/${encodeURIComponent(validateSteamId(steamId))}`);
}

function linkProgressionIdentity({ steamId, discordId, discordName = null }) {
  const discord = String(discordId || '').trim();
  if (!/^\d{15,22}$/.test(discord)) throw new Error('A valid Discord user ID is required');
  const name = String(discordName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
  const safeName = name && name.length <= 32 && !/\d{15,}/.test(name) && !/[<>@#]/.test(name) ? name : null;
  return call('/progression/link', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), discordId: discord, discordName: safeName },
  });
}

function getProgressionLeaderboard() {
  return call('/leaderboards/progression');
}

function getPrimeTracker(steamId) {
  return call(`/prime/${encodeURIComponent(validateSteamId(steamId))}`);
}
function resetPrimeZones({ steamId, lifeId, requestId, confirm }) {
  return call(`/prime/${encodeURIComponent(validateSteamId(steamId))}/reset-zones`, {
    method: 'POST',
    body: { lifeId, requestId, confirm },
  });
}

function getDailyLoginBonus(steamId) {
  return call(`/daily-login/${encodeURIComponent(validateSteamId(steamId))}`);
}

function claimDailyLoginBonus(steamId) {
  return call(`/daily-login/${encodeURIComponent(validateSteamId(steamId))}/claim`, { method: 'POST' });
}

function getDiscordScheduledEvents() {
  return call('/events');
}

function getDiscordPosts() {
  return call('/discord-posts');
}

function getEventRewards(steamId) {
  return call(`/events/rewards/${encodeURIComponent(validateSteamId(steamId))}`);
}

function getEventAttendance(steamId) {
  return call(`/events/attendance/${encodeURIComponent(validateSteamId(steamId))}`);
}

function setEventAttendance({ steamId, eventId, eventTitle, eventStart = null, eventEnd = null, attending = true }) {
  const id = String(eventId || '').trim();
  if (!/^[A-Za-z0-9:_-]{2,80}$/.test(id)) throw new Error('Invalid event ID');
  const title = String(eventTitle || '').trim();
  if (title.length < 2 || title.length > 120) throw new Error('Invalid event title');
  return call('/events/attendance', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId: id,
      eventTitle: title,
      eventStart,
      eventEnd,
      attending: attending !== false,
    },
  });
}

function getMapActivity({ hours = 24 } = {}) {
  const safeHours = Math.max(1, Math.min(24 * 31, Number(hours) || 24));
  return call(`/map/activity?hours=${safeHours}`);
}

function getBusyHours({ days = 14 } = {}) {
  const safeDays = Math.max(1, Math.min(31, Math.floor(Number(days) || 14)));
  return call(`/presence/busy-hours?days=${safeDays}`);
}

function getPlaytimeLeaderboard({ hours = 24 * 31 } = {}) {
  const safeHours = Math.max(1, Math.min(24 * 31, Number(hours) || 24 * 31));
  return call(`/leaderboards/playtime?hours=${safeHours}`);
}

function getPublicKillFeed({ limit = 12 } = {}) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 12));
  return call(`/kill-feed?limit=${safeLimit}`);
}

function getNestingLeaderboard({ from, to, limit = 20 }) {
  return call(`/legacy/nesting?from=${Number(from)}&to=${Number(to)}&limit=${Number(limit) || 20}`);
}

function getGlobalChat({ limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  return call(`/chat/global?limit=${safeLimit}`);
}

function getStaffKillFeed({ limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 20));
  return callAdmin(`/combat/kills?limit=${safeLimit}`);
}

function getCombatLeaderboard({ hours = 24 * 31 } = {}) {
  const safeHours = Math.max(1, Math.min(24 * 31, Number(hours) || 24 * 31));
  return call(`/leaderboards/combat?hours=${safeHours}`);
}

function getDiscordBridgeHealth({signal}={}) {
  return call('/discord/health',{signal,timeoutMs:5000});
}

function getRconHealth({signal}={}) {
  return call('/rcon/health',{signal,timeoutMs:5000});
}

function getMarketplaceHealth({signal}={}) {
  return call('/marketplace/health',{signal,timeoutMs:5000});
}

const SUPPORTER_TIERS = new Set(['supporter', 'guardian', 'legend']);

function listMarketplaceCatalog({ supporterTier = null } = {}) {
  const tier = SUPPORTER_TIERS.has(supporterTier) ? supporterTier : null;
  return call(`/marketplace/catalog${tier ? `?supporterTier=${tier}` : ''}`);
}

function supporterPerks() {
  return call('/supporter-perks');
}

// Staff tools for private in-game messages (sent by the game mod, not RCON).
function privateMessages(action, body = {}) {
  if (action === 'state') return call('/private-messages');
  if (!['test', 'probe'].includes(action)) throw new Error('Unknown private message action');
  return call(`/private-messages/${action}`, { method: 'POST', body, timeoutMs: 15000 });
}

function dinoShopDeals(action, body = {}) {
  if (action === 'state') return call('/marketplace/deals');
  if (!['sale', 'end-sale', 'stock'].includes(action)) throw new Error('Unknown Dino Shop deals action');
  return call(`/marketplace/deals/${action}`, { method: 'POST', body });
}

function updateMarketplaceCatalogItem({ catalogId, price, active }) {
  const id = String(catalogId || '').trim();
  if (!/^[A-Za-z0-9:_-]{2,80}$/.test(id)) throw new Error('Invalid marketplace catalog ID');
  return call(`/marketplace/catalog/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { price, active },
  });
}

function listMarketplaceOrders(steamId) {
  return call(`/marketplace/orders/${encodeURIComponent(validateSteamId(steamId))}`);
}

function purchaseMarketplaceItem({ steamId, catalogId, idempotencyKey, supporterTier = null }) {
  const itemId = String(catalogId || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{2,80}$/.test(itemId)) throw new Error('Invalid marketplace catalog ID');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid marketplace idempotency key');
  return call(`/marketplace/catalog/${encodeURIComponent(itemId)}/buy`, {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      idempotencyKey: key,
      supporterTier: SUPPORTER_TIERS.has(supporterTier) ? supporterTier : null,
    },
  });
}

function adminCreditWallet({ steamId, amount }) {
  const credit = Number(amount);
  if (!Number.isSafeInteger(credit) || credit <= 0 || credit > 1000000) {
    throw new Error('Credit amount must be a whole number between 1 and 1,000,000');
  }
  return call('/admin-wallet/credit', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), amount: credit },
  });
}

// Streamer rewards (#47): a credit with a stable key, paid at most once per key.
// One-time website rewards. The key prefix names the reward type, and the
// wallet pays each key once, so retries are safe.
function creditReward({ steamId, amount, rewardKey }) {
  const credit = Number(amount);
  if (!Number.isSafeInteger(credit) || credit <= 0 || credit > 100000) throw new Error('Reward must be 1 to 100,000 coins');
  if (!/^(streamer|viewer|nesting|loot|arena|invite|skincontest|creatorcode|ladder):[\w:-]{8,100}$/.test(String(rewardKey || ''))) throw new Error('Invalid reward key');
  return call('/admin-wallet/credit', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), amount: credit, rewardKey },
  });
}

// Roadmap 2: #33 item inventory and #49 skin rentals.
function getInventory(steamId) {
  return call(`/inventory/${encodeURIComponent(validateSteamId(steamId))}`);
}
function getSkinRentals(steamId) {
  return call(`/skin-rentals/${encodeURIComponent(validateSteamId(steamId))}`);
}
function rentSkin({ steamId, skinId, requestId }) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(String(skinId || ''))) throw new Error('Invalid skin');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(requestId || ''))) throw new Error('Invalid request');
  return call('/skin-rentals', { method: 'POST', body: { steamId: validateSteamId(steamId), skinId: String(skinId), requestId: String(requestId) } });
}

function getDinoMarketplaceState() {
  return call('/marketplace/state');
}

function listDinoMarketplaceListings() {
  return call('/marketplace/listings');
}

function getMarketplacePrices() {
  return call('/marketplace/prices');
}

function listDinoGifts(steamId) {
  return call(`/dino-gifts/${encodeURIComponent(validateSteamId(steamId))}`);
}

function sendDinoGift({ steamId, recipientSteamId, slot, requestKey }) {
  return call('/dino-gifts', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), recipientSteamId: validateSteamId(recipientSteamId), slot: String(slot || ''), requestKey },
    timeoutMs: 25000,
  });
}

function decideDinoGift({ steamId, giftId, decision }) {
  return call(`/dino-gifts/${encodeURIComponent(String(giftId || ''))}/decide`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), decision },
    timeoutMs: 25000,
  });
}

function listDinoSwaps(steamId) {
  return call(`/dino-swaps/${encodeURIComponent(validateSteamId(steamId))}`);
}

// Two dinosaurs may move in one request, so these wait longer than a gift.
function postDinoSwap(path, { steamId, ...body }) {
  return call(`/dino-swaps${path}`, { method: 'POST', body: { steamId: validateSteamId(steamId), ...body }, timeoutMs: 40000 });
}

function startDinoSwap({ steamId, partnerSteamId, slot, wantedSpecies, requestKey }) {
  return postDinoSwap('', { steamId, partnerSteamId: validateSteamId(partnerSteamId), slot: String(slot || ''), wantedSpecies, requestKey });
}

function offerDinoSwap({ steamId, swapId, slot, requestKey }) {
  return postDinoSwap(`/${encodeURIComponent(swapId)}/offer`, { steamId, slot: String(slot || ''), requestKey });
}

function agreeDinoSwap({ steamId, swapId, offerId }) {
  return postDinoSwap(`/${encodeURIComponent(swapId)}/agree`, { steamId, offerId: String(offerId || '') });
}

function stopDinoSwap({ steamId, swapId }) {
  return postDinoSwap(`/${encodeURIComponent(swapId)}/stop`, { steamId });
}

function listMyDinoMarketplaceListings(steamId) {
  return call(`/marketplace/listings/mine/${encodeURIComponent(validateSteamId(steamId))}`);
}

function createDinoMarketplaceListing({ steamId, slot, price, idempotencyKey }) {
  const selectedSlot = String(slot || '').trim();
  const listingPrice = Number(price);
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  if (!Number.isSafeInteger(listingPrice) || listingPrice <= 0 || listingPrice > 100000000) {
    throw new Error('Listing price must be a positive whole number');
  }
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid marketplace idempotency key');
  return call('/marketplace/listings', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      slot: selectedSlot,
      price: listingPrice,
      idempotencyKey: key,
    },
  });
}

function cancelDinoMarketplaceListing({ steamId, listingId }) {
  const id = String(listingId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid marketplace listing ID');
  return call(`/marketplace/listings/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId) },
  });
}

function buyDinoMarketplaceListing({ steamId, listingId, idempotencyKey }) {
  const id = String(listingId || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid marketplace listing ID');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid marketplace idempotency key');
  return call(`/marketplace/listings/${encodeURIComponent(id)}/buy`, {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      idempotencyKey: key,
    },
  });
}

function getParkedDinoMutations(steamId, slot) {
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call(`/dinostorage/stored/${encodeURIComponent(validateSteamId(steamId))}/${encodeURIComponent(selectedSlot)}/mutations`);
}

function updateParkedDinoMutations({ steamId, slot, mutations }) {
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call(`/dinostorage/stored/${encodeURIComponent(validateSteamId(steamId))}/${encodeURIComponent(selectedSlot)}/mutations`, {
    method: 'PUT',
    body: { mutations: mutations && typeof mutations === 'object' ? mutations : {} },
  });
}

function getParkedDinoMutationEditStatus({ steamId, slot, requestId }) {
  const selectedSlot = String(slot || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  return call(`/dinostorage/stored/${encodeURIComponent(validateSteamId(steamId))}/${encodeURIComponent(selectedSlot)}/mutations/requests/${encodeURIComponent(validateRequestId(requestId))}`);
}

function listSkinPresets(steamId, species = null) {
  const id = validateSteamId(steamId);
  const query = species ? `?species=${encodeURIComponent(String(species))}` : '';
  return call(`/skins/${encodeURIComponent(id)}${query}`);
}

function createSkinPresetFromStored({ steamId, slot, name, idempotencyKey, supporterTier = null }) {
  const selectedSlot = String(slot || '').trim();
  const presetName = String(name || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  if (presetName.length < 2 || presetName.length > 60) throw new Error('Skin preset name must be 2-60 characters');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid idempotency key');
  return call('/skins/from-stored', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), slot: selectedSlot, name: presetName, idempotencyKey: key, supporterTier: tierValue(supporterTier) },
  });
}

function applySkinPreset({ steamId, slot, presetId, supporterTier = null }) {
  const selectedSlot = String(slot || '').trim();
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selectedSlot)) throw new Error('Invalid DinoStorage slot');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), slot: selectedSlot, supporterTier: tierValue(supporterTier) },
  });
}

function listSkinStore(steamId = null, species = null) {
  const params = new URLSearchParams();
  if (steamId) params.set('steamId', validateSteamId(steamId));
  if (species) params.set('species', String(species));
  const query = params.toString();
  return call(`/skins/store${query ? `?${query}` : ''}`);
}

function saveStudioSkin({ steamId, species, name, description, skin, idempotencyKey }) {
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid idempotency key');
  return call('/skins/studio', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      species,
      name,
      description,
      skin,
      idempotencyKey: key,
    },
  });
}

function importSharedSkin({ steamId, shareCode, idempotencyKey }) {
  const code = String(shareCode || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9-]{4,40}$/.test(code)) throw new Error('Invalid skin share code');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid idempotency key');
  return call('/skins/import', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), shareCode: code, idempotencyKey: key },
  });
}

function getSharedSkin(shareCode) {
  const code = String(shareCode || '').trim();
  if (!/^[A-Za-z0-9-]{4,40}$/.test(code)) throw new Error('Invalid skin share code');
  return call(`/skins/share/${encodeURIComponent(code)}`);
}

function buySkin({ steamId, presetId, idempotencyKey, supporterTier = null }) {
  const id = String(presetId || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw new Error('Invalid idempotency key');
  return call(`/skins/${encodeURIComponent(id)}/buy`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), idempotencyKey: key, supporterTier: tierValue(supporterTier) },
  });
}

function updateSkin({ steamId, presetId, species, name, description, skin }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { steamId: validateSteamId(steamId), species, name, description, skin },
  });
}

function deleteSkin({ steamId, presetId }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: { steamId: validateSteamId(steamId) },
  });
}

function wearSkin({ steamId, presetId, supporterTier = null }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/wear`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), supporterTier: tierValue(supporterTier) },
  });
}

function getSkinWearState(steamId) {
  return call(`/skins/wear-state/${encodeURIComponent(validateSteamId(steamId))}`);
}

function retrySkinWear(steamId, { supporterTier = null } = {}) {
  return call('/skins/wear-retry', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId), supporterTier: tierValue(supporterTier) },
    timeoutMs: 25000,
  });
}

function resetSkinWear(steamId) {
  return call('/skins/wear-reset', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId) },
  });
}

function grantExclusiveSkin({ presetId, steamId, grantedBySteamId = null, note = '' }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/grant`, {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      grantedBySteamId: grantedBySteamId ? validateSteamId(grantedBySteamId) : null,
      note: String(note || '').trim().slice(0, 240),
    },
  });
}

function revokeExclusiveSkin({ presetId, steamId }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    body: { steamId: validateSteamId(steamId) },
  });
}

function listExclusiveSkinGrants(presetId) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/grants`);
}

function publishSkin({ presetId, price, description, published = true }) {
  const id = String(presetId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw new Error('Invalid skin preset ID');
  return call(`/skins/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
    body: { price, description, published },
  });
}

function getAdminEventRewards({ limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return callAdmin(`/events/rewards?limit=${safeLimit}`);
}

function awardAdminEventReward({ steamId, eventId, eventTitle, baseAmount }) {
  return callAdmin('/events/reward', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId,
      eventTitle,
      baseAmount,
    },
  });
}

function getAdminEventAttendance({ eventId = null, limit = 500 } = {}) {
  const params = new URLSearchParams();
  if (eventId) params.set('eventId', String(eventId));
  params.set('limit', String(Math.max(1, Math.min(1000, Number(limit) || 500))));
  return callAdmin(`/events/attendance?${params.toString()}`);
}

function addAdminEventAttendee({ steamId, eventId, eventTitle, eventStart = null, eventEnd = null, addedBySteamId = null }) {
  return callAdmin('/events/attendance/add', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId,
      eventTitle,
      eventStart,
      eventEnd,
      addedBySteamId: addedBySteamId ? validateSteamId(addedBySteamId) : null,
    },
  });
}

function removeAdminEventAttendee({ steamId, eventId, removedBySteamId = null }) {
  return callAdmin('/events/attendance/remove', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId,
      removedBySteamId: removedBySteamId ? validateSteamId(removedBySteamId) : null,
    },
  });
}

function confirmAdminEventAttendance({ steamId, eventId, confirmedBySteamId = null }) {
  return callAdmin('/events/attendance/confirm', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId,
      confirmedBySteamId: confirmedBySteamId ? validateSteamId(confirmedBySteamId) : null,
    },
  });
}

function confirmAllAdminEventAttendance({ eventId, confirmedBySteamId = null }) {
  return callAdmin('/events/attendance/confirm-all', {
    method: 'POST',
    body: {
      eventId,
      confirmedBySteamId: confirmedBySteamId ? validateSteamId(confirmedBySteamId) : null,
    },
  });
}

function awardAdminEventBonus({
  steamId,
  eventId,
  eventTitle,
  amount,
  label,
  bonusId,
  applySupporterMultiplier = false,
  awardedBySteamId = null,
}) {
  const payout = Number(amount);
  if (!Number.isSafeInteger(payout) || payout <= 0 || payout > 1000000) {
    throw new Error('Bonus payout must be a whole number between 1 and 1,000,000');
  }
  return callAdmin('/events/bonus', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      eventId,
      eventTitle,
      amount: payout,
      label,
      bonusId,
      applySupporterMultiplier: applySupporterMultiplier === true,
      awardedBySteamId: awardedBySteamId ? validateSteamId(awardedBySteamId) : null,
    },
  });
}

function getAdminReportContext({reporterSteamId,reportedSteamId,occurredAt}) {
  const params=new URLSearchParams({reporterSteamId:String(reporterSteamId||''),occurredAt:String(occurredAt||'')});
  if(reportedSteamId)params.set('reportedSteamId',String(reportedSteamId));
  return callAdmin('/combat/report-context?'+params.toString());
}
function getAdminIncidentMarketplaceContext({steamId,occurredAt}) {
  return callAdmin('/incident-marketplace/context?'+new URLSearchParams({steamId:validateSteamId(steamId),occurredAt:String(occurredAt||'')}));
}
function getAdminIncidentPeerMarketplaceContext({steamId,occurredAt}) {
  return callAdmin('/incident-marketplace/peer-context?'+new URLSearchParams({steamId:validateSteamId(steamId),occurredAt:String(occurredAt||'')}));
}
function getAdminIncidentOperationsContext({steamId,occurredAt}) {
  return callAdmin('/incident-operations/context?'+new URLSearchParams({steamId:validateSteamId(steamId),occurredAt:String(occurredAt||'')}));
}
function getAdminSpectatorSummary() {return callAdmin('/spectator/summary');}

function getAdminOperationsStatus({ force = false } = {}) {
  return callAdmin(`/status${force ? '?force=1' : ''}`);
}

function getAdminAudit({ limit = 50, category = null, action = null } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(Math.max(1, Math.min(200, Number(limit) || 50))));
  if (category) params.set('category', String(category));
  if (action) params.set('action', String(action));
  return callAdmin(`/audit?${params.toString()}`);
}

function getAdminRequests({ limit = 50, kind = null } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(Math.max(1, Math.min(200, Number(limit) || 50))));
  if (kind) params.set('kind', String(kind));
  return callAdmin(`/requests?${params.toString()}`);
}

function getAdminPresence({ limit = 50, activeOnly = false, steamId = null } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(Math.max(1, Math.min(200, Number(limit) || 50))));
  if (activeOnly) params.set('active', '1');
  if (steamId) params.set('steamId', validateSteamId(steamId));
  return callAdmin(`/presence?${params.toString()}`);
}

function getAdminMigrationReadiness() {
  return callAdmin('/migration-readiness');
}

function getAdminBackupState() {
  return callAdmin('/backups');
}

function getAdminGlobalBodyDropState() {
  return callAdmin('/bodydrop/global');
}

function setAdminGlobalBodyDropEnabled(enabled) {
  return callAdmin('/bodydrop/global/toggle', {
    method: 'POST',
    body: { enabled: enabled === true },
  });
}

function activateAdminGlobalBodyDrop() {
  return callAdmin('/bodydrop/global/activate', {
    method: 'POST',
  });
}

function getAdminOmniraptorGrowthValidation(steamId) {
  return callAdmin('/growth-validation/omniraptor?steamId=' +
    encodeURIComponent(validateSteamId(steamId)));
}

function getAdminSpeciesCoinEvents() {
  return callAdmin('/species-coin-events');
}

function createAdminSpeciesCoinEvent(payload) {
  return callAdmin('/species-coin-events', {
    method: 'POST',
    body: payload,
  });
}

function stopAdminSpeciesCoinEvent(id, actorSteamId) {
  return callAdmin('/species-coin-events/' + encodeURIComponent(String(id)) + '/stop', {
    method: 'POST',
    body: { confirm: 'STOP EVENT', actorSteamId },
  });
}

function setAdminGrowthMultiplier(value, confirm) {
  if (confirm !== 'TEST GROWTH') throw new Error('Growth test requires TEST GROWTH confirmation');
  if (![2, 3].includes(value)) throw new Error('Invalid experimental growth value');
  return callAdmin('/rcon/growth-multiplier', {
    method: 'POST',
    body: { value, confirm, experimental: true },
  });
}

function queueAdminFeatureAnnouncement(payload) {
  return callAdmin('/feature-announcements', {
    method: 'POST',
    body: payload,
  });
}

function queueAdminConsoleAnnouncement(payload) {
  return callAdmin('/console-announcements', {
    method: 'POST',
    body: payload,
  });
}

function wipeAdminCorpses(confirm) {
  if (String(confirm || '') !== 'WIPE CORPSES') {
    throw new Error('Corpse wipe requires the exact confirmation WIPE CORPSES');
  }
  return callAdmin('/rcon/wipe-corpses', {
    method: 'POST',
    body: { confirm: 'WIPE CORPSES' },
  });
}

function createAdminBackup() {
  return callAdmin('/backups', { method: 'POST' });
}

function getAdminServerHealth({ hours = 24 } = {}) {
  const safeHours = Math.max(1, Math.min(24 * 31, Number(hours) || 24));
  return callAdmin(`/server-health/analytics?hours=${safeHours}`);
}

function getAdminDiscordState() {
  return callAdmin('/discord');
}

function syncAdminDiscordStatus() {
  return callAdmin('/discord/sync-status', { method: 'POST' });
}

function sendAdminDiscordAnnouncement(message) {
  return callAdmin('/discord/announce', {
    method: 'POST',
    body: { message: String(message || '') },
  });
}

function getAdminJobs() {
  return callAdmin('/jobs');
}

function scheduleAdminDiscordAnnouncement({ message, runAt, recurrence = 'none' }) {
  return callAdmin('/jobs/discord-announcement', {
    method: 'POST',
    body: {
      message: String(message || ''),
      runAt,
      recurrence,
    },
  });
}

function cancelAdminJob(jobId) {
  const id = String(jobId || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(id)) throw new Error('Invalid scheduled job ID');
  return callAdmin(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

function grantAdminPrime(steamId) {
  return callAdmin('/dinostorage/prime/grant', {
    method: 'POST',
    body: { steamId: validateSteamId(steamId) },
  });
}

function slayAdminPlayer({ steamId, actorSteamId, actorName }) {
  const verifiedActorSteamId = validateSteamId(actorSteamId);
  return callAdmin('/admin-actions/slay', {
    method: 'POST',
    body: {
      steamId: validateSteamId(steamId),
      actorSteamId: verifiedActorSteamId,
      actorName: String(actorName || '').trim().slice(0, 100) || verifiedActorSteamId,
    },
  });
}

function getAdminRestoreState() {
  return callAdmin('/dinostorage/admin-restore');
}

function buildAdminRestoreJson({ restore, fullNutrients = false }) {
  return callAdmin('/dinostorage/admin-restore-json', {
    method: 'POST',
    body: { restore, fullNutrients: Boolean(fullNutrients) },
  });
}

function uploadAdminRestore({ steamId, slot, restore, fullNutrients = false }) {
  return callAdmin('/dinostorage/admin-restore/upload', {
    method: 'POST',
    body: { steamId, slot, restore, fullNutrients: Boolean(fullNutrients) },
  });
}

module.exports = {
  getInventory, getSkinRentals, rentSkin,
  getPlayerMilestones: (steamId, after) => call('/milestones/' + encodeURIComponent(validateSteamId(steamId)) + (after === undefined ? '' : '?after=' + encodeURIComponent(String(after)))),
  setPlayerMilestonePreferences: (steamId, body) => call('/milestones/' + encodeURIComponent(validateSteamId(steamId)) + '/preferences', { method: 'POST', body }),
  arcadeRewardsRequest: (action, body) => call('/admin-wallet/arcade-rewards/' + action, {method:'POST',body}),
  arcadeRequest: (action, body) => call("/admin-wallet/arcade/" + action, {method:"POST",body}),
  getTitleEvidence: steamIds => call('/title-evidence',{method:'POST',body:{steamIds}}),
  getAchievementReviews: () => callAdmin('/achievement-reviews'),
  challengeAttendanceRequest: (action,body) => callAdmin('/challenge-attendance/'+action,{method:'POST',body}),
  decideAchievementReview: body => callAdmin('/achievement-reviews',{method:'POST',body}),
  publishTerritoryWarFeedEvent,
  getAdminChat: () => callAdmin('/chat'),
  getServerSnapshot,
  getActiveCharacter,
  listStoredDinos,
  getMembershipStorage,
  requestDinoAction,
  deleteStoredDino,
  scrapStoredDino,
  getRequestStatus,
  getBodyDropCooldown,
  requestBodyDrop,
  getWallet,
  getQuests,
  getProgression,
  linkProgressionIdentity,
  getProgressionLeaderboard,
  getPrimeTracker,
  resetPrimeZones,
  getDailyLoginBonus,
  claimDailyLoginBonus,
  getDiscordScheduledEvents,
  getDiscordPosts,
  getEventRewards,
  getEventAttendance,
  setEventAttendance,
  getMapActivity,
  getBusyHours,
  getPlaytimeLeaderboard,
  getCombatLeaderboard,
  getDiscordBridgeHealth,
  getRconHealth,
  getMarketplaceHealth,
  getPublicKillFeed,
  getStaffKillFeed,
  queueAdminConsoleAnnouncement,
  listMarketplaceCatalog,
  updateMarketplaceCatalogItem,
  listMarketplaceOrders,
  purchaseMarketplaceItem,
  adminCreditWallet,
  getDinoMarketplaceState,
  listDinoMarketplaceListings,
  listMyDinoMarketplaceListings,
  getMarketplacePrices,
  listDinoGifts,
  sendDinoGift,
  decideDinoGift,
  listDinoSwaps,
  startDinoSwap,
  offerDinoSwap,
  agreeDinoSwap,
  stopDinoSwap,
  createDinoMarketplaceListing,
  cancelDinoMarketplaceListing,
  buyDinoMarketplaceListing,
  getParkedDinoMutations,
  updateParkedDinoMutations,
  getParkedDinoMutationEditStatus,
  listSkinPresets,
  createSkinPresetFromStored,
  applySkinPreset,
  listSkinStore,
  saveStudioSkin,
  importSharedSkin,
  getSharedSkin,
  buySkin,
  updateSkin,
  deleteSkin,
  wearSkin,
  getSkinWearState,
  retrySkinWear,
  resetSkinWear,
  grantExclusiveSkin,
  revokeExclusiveSkin,
  listExclusiveSkinGrants,
  publishSkin,
  getAdminEventRewards,
  awardAdminEventReward,
  getAdminEventAttendance,
  addAdminEventAttendee,
  removeAdminEventAttendee,
  confirmAdminEventAttendance,
  confirmAllAdminEventAttendance,
  awardAdminEventBonus,
  getAdminReportContext,
  getAdminIncidentMarketplaceContext,
  getAdminIncidentPeerMarketplaceContext,
  getAdminIncidentOperationsContext,
  getAdminSpectatorSummary,
  getAdminOperationsStatus,
  getAdminAudit,
  getAdminRequests,
  getAdminPresence,
  getAdminMigrationReadiness,
  getAdminBackupState,
  getAdminGlobalBodyDropState,
  setAdminGlobalBodyDropEnabled,
  activateAdminGlobalBodyDrop,
  wipeAdminCorpses,
  setAdminGrowthMultiplier,
  getAdminSpeciesCoinEvents,
  getAdminOmniraptorGrowthValidation,
  createAdminSpeciesCoinEvent,
  stopAdminSpeciesCoinEvent,
  queueAdminFeatureAnnouncement,
  createAdminBackup,
  getAdminServerHealth,
  getAdminDiscordState,
  syncAdminDiscordStatus,
  sendAdminDiscordAnnouncement,
  getAdminJobs,
  scheduleAdminDiscordAnnouncement,
  cancelAdminJob,
  grantAdminPrime,
  slayAdminPlayer,
  getSelfSlayState,
  requestSelfSlay,
  getDinoCareState,
  creditStreamerReward: creditReward,
  creditReward,
  getGlobalChat,
  getNestingLeaderboard,
  requestDinoCare,
  getTeleportState,
  requestTeleport,
  listAuctions,
  listMyAuctions,
  listStaffAuctions,
  listAuctionableSkins,
  getAuction,
  createAuction,
  bidOnAuction,
  cancelAuction,
  listBounties,
  searchBountyTargets,
  listStaffBounties,
  placeBounty,
  placeStaffBounty,
  cancelBounty,
  getPoints,
  dinoShopDeals,
  supporterPerks,
  privateMessages,
  pointsAction,
  getAdminRestoreState,
  buildAdminRestoreJson,
  uploadAdminRestore,
};

module.exports.legacyRequest = (path, options) => call(`/legacy${path}`, options);
module.exports.seasonTrackRequest = (action, body) => {
  if (!['catalog','status','participation','sync'].includes(action)) throw new Error('Unsupported season request');
  return call(`/season-track/${action}`, { method: 'POST', body });
};
module.exports.postTerritoryVictory = payload => call('/territory-results', {method:'POST',body:payload});
module.exports.groupTreasuryRequest=(action,body)=>{
  if(!['read','outcome','donate','cancel','closure-begin','closure-abort','closure-complete','spending-read','spend-status','spend-reserve','spend-commit','spend-release','spend-dispatch-territory','spend-settle-territory','group-event-preview','group-event-registrations','group-event-index','group-event-roster'].includes(action))throw new Error('Unsupported Group Treasury action');
  return call(`/group-treasury/${action}`,{method:'POST',body}).catch(error=>{
    if(typeof error.payload?.code==='string'&&/^[A-Z_]{1,80}$/.test(error.payload.code))error.code=error.payload.code;
    throw error;
  });
};
module.exports.postTerritoryHolderRewards = payload => call('/territory-holder-rewards', { method: 'POST', body: payload });
module.exports.postTerritorySeasonArchive = payload => call('/territory-season-archives', { method: 'POST', body: payload });
module.exports.dailyLogin = (action, body) => call('/admin-wallet/daily-login/' + action, { method:'POST', body });
module.exports.getHeatBoard = getHeatBoard;
module.exports.getCompensation = ({ steamId, before } = {}) => callAdmin(steamId
  ? `/compensation?steamId=${encodeURIComponent(validateSteamId(steamId))}&before=${encodeURIComponent(String(before || ''))}`
  : '/compensation');
module.exports.grantCompensation = ({ steamId, snapshotId, incidentAt, reason, staffSteamId }) => callAdmin('/compensation', {
  method: 'POST',
  body: { steamId: validateSteamId(steamId), snapshotId: Number(snapshotId), incidentAt, reason, staffSteamId: validateSteamId(staffSteamId) },
});
module.exports.syncBountyGroups = (members) => call('/bounties/groups', { method: 'POST', body: { members } });

const express = require("express");
const { randomUUID } = require("node:crypto");
const { requireAuth, requireAdmin } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const wishlist = require("../services/marketWishlist");

const router = express.Router();

// The tier of a current paid supporter period, or null. Sent to the
// automation service only for the Dino Shop supporter discount.
const { getSupporterStatus } = require("../db");
const { normalizeTier } = require("../services/supporterTiers");
const { timestamp } = require("../services/membershipEntitlements");
const { activeSupporterTier } = require("../services/supporterPerkTier");

// A browser retry of the same purchase click must reuse its key so the
// automation service can recognise the duplicate. Keys are scoped to the
// signed-in player, so one player's key can never match another's order.
const CLIENT_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
function purchaseIdempotencyKey(req, prefix) {
  const clientKey = String(req.body?.idempotencyKey || "").trim();
  const suffix = CLIENT_KEY_PATTERN.test(clientKey) ? clientKey : randomUUID();
  return `${prefix}:${String(req.user.steam_id)}:${suffix}`;
}

function mapAutomationError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

function mapListing(listing) {
  return {
    id: listing.id,
    status: listing.status || null,
    price: Number(listing.price) || 0,
    original_slot: listing.original_slot || listing.originalSlot || listing.snapshot?.originalSlot || null,
    species_id: listing.snapshot?.species || "Unknown",
    size_percent: Math.round((Number(listing.snapshot?.growth) || 0) * 100),
    gender: listing.snapshot?.gender || null,
    is_prime: Boolean(listing.snapshot?.isPrime),
    mutations: listing.snapshot?.mutationList || [],
    skin: listing.snapshot?.skin || null,
    created_at: listing.createdAt || listing.created_at || null,
  };
}

router.get("/catalog", async (req, res) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const result = await automation.listMarketplaceCatalog({ supporterTier: activeSupporterTier(req.user) });
    const catalog = (result.catalog || []).map((item) => ({
      id: item.id,
      species_id: item.payload?.speciesId || item.payload?.species || item.id,
      price: Number(item.price) || 0,
      size_percent: Number(item.payload?.sizePercent ?? item.payload?.growthPercent ?? 75),
      name: item.name || null,
      item_type: item.item_type || null,
      growth_tier: item.payload?.growthTier || null,
      growth_tier_label: item.payload?.growthTierLabel || null,
      is_prime: Boolean(item.payload?.isPrime),
      active: item.active !== false,
      // Present only while Dino Shop deals are on.
      pricing: item.pricing || null,
      stock: item.stock || null,
    }));
    res.json(catalog);
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read marketplace catalog.");
    res.status(mapped.status).json(mapped.body);
  }
});

router.put("/catalog/:id", requireAdmin, async (req, res) => {
  try {
    const result = await automation.updateMarketplaceCatalogItem({
      catalogId: req.params.id,
      price: req.body?.price,
      active: req.body?.active,
    });
    return res.json(result);
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not update marketplace item.");
    return res.status(mapped.status).json(mapped.body);
  }
});

// Staff: Dino Shop sales and limited stock.
router.get("/deals", requireAdmin, async (_req, res) => {
  try { return res.json(await automation.dinoShopDeals("state")); }
  catch (error) { const mapped = mapAutomationError(error, "Could not read Dino Shop deals."); return res.status(mapped.status).json(mapped.body); }
});
router.post("/deals/:action", requireAdmin, async (req, res) => {
  if (!["sale", "end-sale", "stock"].includes(req.params.action)) return res.sendStatus(404);
  try {
    const b = req.body || {};
    return res.json(await automation.dinoShopDeals(req.params.action, {
      name: b.name, scope: b.scope, target: b.target, percent: b.percent, startsAt: b.startsAt, endsAt: b.endsAt,
      saleId: b.saleId, catalogId: b.catalogId, remaining: b.remaining, staffSteamId: req.user?.steam_id || null,
    }));
  } catch (error) { const mapped = mapAutomationError(error, "Could not update Dino Shop deals."); return res.status(mapped.status).json(mapped.body); }
});

router.get("/orders/mine", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.listMarketplaceOrders(String(req.user.steam_id));
    return res.json(Array.isArray(result.orders) ? result.orders : []);
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read marketplace orders.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/catalog/:id/buy", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.purchaseMarketplaceItem({
      steamId: String(req.user.steam_id),
      catalogId: req.params.id,
      idempotencyKey: purchaseIdempotencyKey(req, "website-marketplace"),
      supporterTier: activeSupporterTier(req.user),
    });
    return res.status(result.duplicate ? 200 : 202).json({
      ok: true,
      accepted: true,
      fulfilled: result.order?.status === "fulfilled",
      order: result.order || null,
      wallet: result.wallet || null,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Marketplace purchase failed.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/state", async (_req, res) => {
  try {
    const state = await automation.getDinoMarketplaceState();
    const p2pWritesEnabled = state.p2pWritesEnabled ?? state.writeEnabled ?? false;
    const officialWritesEnabled = state.officialWritesEnabled
      ?? state.officialCatalogEnabled
      ?? state.officialFulfillmentEnabled
      ?? false;
    res.json({
      ...state,
      officialWritesEnabled: Boolean(officialWritesEnabled),
      p2pWritesEnabled: Boolean(p2pWritesEnabled),
      p2pCreateEnabled: Boolean(p2pWritesEnabled),
      p2pBuyEnabled: Boolean(p2pWritesEnabled),
      p2pCancelEnabled: Boolean(p2pWritesEnabled),
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read marketplace state.");
    res.status(mapped.status).json(mapped.body);
  }
});

router.get("/listings", async (_req, res) => {
  try {
    const result = await automation.listDinoMarketplaceListings();
    res.json((result.listings || []).map(mapListing));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read dino marketplace listings.");
    res.status(mapped.status).json(mapped.body);
  }
});

// Prices similar dinosaurs sold for in the last 90 days. No player names.
router.get("/prices", async (_req, res) => {
  try {
    res.json(await automation.getMarketplacePrices());
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read past prices.");
    res.status(mapped.status).json(mapped.body);
  }
});

// Wishlist: what a player is looking for, with the listings that match now.
function wishlistRoute(handler) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (!/^\d{17}$/.test(String(req.user?.steam_id || ""))) {
      return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
    }
    try {
      return res.json(await handler(String(req.user.steam_id), req));
    } catch (error) {
      const mapped = mapAutomationError(error, "Could not read your wishlist.");
      return res.status(mapped.status).json(mapped.body);
    }
  };
}

// Wishes with the current listings that match each one, never the player's own.
async function wishesWithListings(steamId) {
  const wishes = wishlist.list(steamId);
  if (!wishes.length) return [];
  const [all, mine] = await Promise.all([automation.listDinoMarketplaceListings(), automation.listMyDinoMarketplaceListings(steamId)]);
  const own = new Set((mine.listings || []).map((listing) => String(listing.id)));
  const listings = (all.listings || []).map(mapListing).filter((listing) => !own.has(String(listing.id)));
  return wishes.map((wish) => ({ ...wish, listings: wishlist.matches(wish, listings) }));
}

async function wishlistMatches(steamId) {
  const found = (await wishesWithListings(steamId)).flatMap((wish) => wish.listings);
  return [...new Map(found.map((listing) => [String(listing.id), listing])).values()];
}

router.get("/wishlist", requireAuth, wishlistRoute(async (steamId) => ({
  wishes: (await wishesWithListings(steamId)).map(({ listings, ...wish }) => ({ ...wish, matches: listings.map((listing) => listing.id) })),
  limit: wishlist.MAX_WISHES,
})));

router.post("/wishlist", requireAuth, wishlistRoute((steamId, req) => ({ ok: true, wish: wishlist.add(steamId, req.body || {}) })));

router.delete("/wishlist/:id", requireAuth, wishlistRoute((steamId, req) => ({ ok: wishlist.remove(steamId, req.params.id) })));

router.get("/listings/mine", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.listMyDinoMarketplaceListings(String(req.user.steam_id));
    res.json((result.listings || []).map(mapListing));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read your marketplace listings.");
    res.status(mapped.status).json(mapped.body);
  }
});

router.post("/listings", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.createDinoMarketplaceListing({
      steamId: String(req.user.steam_id),
      slot: req.body?.slot,
      price: req.body?.price,
      idempotencyKey: `website-p2p-list:${randomUUID()}`,
    });
    return res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      listing: result.listing ? mapListing(result.listing) : null,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Unable to list parked dinosaur.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/listings/:id/cancel", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.cancelDinoMarketplaceListing({
      steamId: String(req.user.steam_id),
      listingId: req.params.id,
    });
    return res.status(200).json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      listing: result.listing ? mapListing(result.listing) : null,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Unable to cancel marketplace listing.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/listings/:id/buy", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  try {
    const result = await automation.buyDinoMarketplaceListing({
      steamId: String(req.user.steam_id),
      listingId: req.params.id,
      idempotencyKey: purchaseIdempotencyKey(req, "website-p2p-buy"),
    });
    return res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      listing: result.listing ? mapListing(result.listing) : null,
      wallet: result.wallet || null,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Unable to buy marketplace listing.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;
module.exports.wishlistMatches = wishlistMatches;

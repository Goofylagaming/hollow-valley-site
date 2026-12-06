"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { requireAuth, requireAdmin } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const { activeSupporterTier } = require("../services/supporterPerkTier");

const router = express.Router();

// Valley Auctions. The automation service holds the coins, items and rules;
// this route supplies the signed-in Steam ID and decides who is staff.

function mapError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { ...(error.payload || {}), error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time. Refresh before trying again." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

function send(res, promise, fallback) {
  res.set("Cache-Control", "private, no-store");
  return Promise.resolve()
    .then(() => promise())
    .then((value) => res.json(value))
    .catch((error) => {
      const mapped = mapError(error, fallback);
      res.status(mapped.status).json(mapped.body);
    });
}

function steamOf(req) {
  const id = String(req.user?.steam_id || "");
  return /^\d{17}$/.test(id) ? id : null;
}

function requireSteam(req, res, next) {
  if (!steamOf(req)) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  return next();
}

function requestKey(value) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9:_-]{8,160}$/.test(key) ? key : `auction:${crypto.randomUUID()}`;
}

function createBody(req, { staff }) {
  const body = req.body || {};
  return {
    steamId: steamOf(req),
    sellerName: String(req.user?.username || "").slice(0, 64) || null,
    itemType: body.itemType,
    slot: body.slot,
    presetId: body.presetId,
    startPrice: body.startPrice,
    buyNowPrice: body.buyNowPrice === "" ? null : body.buyNowPrice,
    reservePrice: body.reservePrice === "" ? null : body.reservePrice,
    idempotencyKey: requestKey(body.idempotencyKey),
    staff,
    supporterTier: staff ? null : activeSupporterTier(req.user),
  };
}

router.get("/", (req, res) => send(res, () => automation.listAuctions(steamOf(req), { supporterTier: activeSupporterTier(req.user) }), "Could not load auctions."));

router.get("/mine", requireAuth, requireSteam, (req, res) =>
  send(res, () => automation.listMyAuctions(steamOf(req)), "Could not load your auctions."));

// What the signed-in player can put up for auction.
router.get("/my-items", requireAuth, requireSteam, (req, res) => send(res, async () => {
  const steamId = steamOf(req);
  const [stored, skins] = await Promise.all([
    automation.listStoredDinos(steamId).catch(() => ({ dinos: [] })),
    automation.listAuctionableSkins(steamId).catch(() => ({ skins: [] })),
  ]);
  const dinos = (stored?.dinos || []).map((dino) => ({
    slot: dino.slot, species: dino.species || dino.speciesName || "Dinosaur",
    growth: dino.growth ?? dino.growthPercent ?? null, isPrime: Boolean(dino.isPrime ?? dino.prime),
  })).filter((dino) => dino.slot);
  return { dinos, skins: skins?.skins || [] };
}, "Could not load your items."));

router.get("/admin/all", requireAdmin, (_req, res) =>
  send(res, () => automation.listStaffAuctions(), "Could not load auctions."));

router.post("/admin", requireAdmin, requireSteam, (req, res) =>
  send(res, () => automation.createAuction(createBody(req, { staff: true })), "Could not start the staff auction."));

router.post("/admin/:id/cancel", requireAdmin, requireSteam, (req, res) =>
  send(res, () => automation.cancelAuction(req.params.id, { steamId: steamOf(req), staffOverride: true }), "Could not cancel the auction."));

router.get("/:id", (req, res) =>
  send(res, () => automation.getAuction(req.params.id, steamOf(req)), "Could not load the auction."));

router.post("/", requireAuth, requireSteam, (req, res) =>
  send(res, () => automation.createAuction(createBody(req, { staff: false })), "Could not start the auction."));

router.post("/:id/bid", requireAuth, requireSteam, (req, res) => {
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: "Confirm your bid first. The coins are held until you are outbid." });
  }
  return send(res, () => automation.bidOnAuction(req.params.id, { steamId: steamOf(req), amount: req.body?.amount }), "Could not place that bid.");
});

router.post("/:id/cancel", requireAuth, requireSteam, (req, res) =>
  send(res, () => automation.cancelAuction(req.params.id, { steamId: steamOf(req), staffOverride: false }), "Could not cancel the auction."));

module.exports = router;

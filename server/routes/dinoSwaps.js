"use strict";
// Dino swaps: two friends trade one stored dinosaur each. The automation
// service holds both dinosaurs and runs the steps; this route checks who is
// signed in and that the two players are friends.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const { areFriends, isFriendBlocked, getFriendUser } = require("../db");
const species = require("../data/species.json");

const router = express.Router();
const STEAM_ID = /^\d{17}$/;
const ID = /^[0-9a-f-]{36}$/i;

router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
router.use(requireAuth);
router.use((req, res, next) => (STEAM_ID.test(String(req.user.steam_id || ""))
  ? next() : res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." })));

function route(handler) {
  return async (req, res) => {
    try {
      const result = await handler(String(req.user.steam_id), req);
      return res.status(result?.pending ? 202 : 200).json(result);
    } catch (error) {
      if (error?.code === "AUTOMATION_TIMEOUT") {
        return res.status(504).json({ error: "The game is slow to answer. Check your swaps again in a few minutes before trying again." });
      }
      return res.status(Number.isInteger(error?.status) ? error.status : 502).json({ error: error?.message || "Dino swaps are unavailable." });
    }
  };
}

const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };

// One player's side of a swap. Names instead of Steam IDs.
function view(swap, steamId) {
  const started = swap.starterSteamId === steamId;
  return {
    id: swap.id, status: swap.status, outcome: swap.outcome, wantedSpecies: swap.wantedSpecies, createdAt: swap.createdAt, expiresAt: swap.expiresAt,
    started,
    player: getFriendUser(started ? swap.partnerSteamId : swap.starterSteamId)?.username || "A player",
    give: started ? swap.starterDino : swap.partnerDino,
    get: started ? swap.partnerDino : swap.starterDino,
  };
}

const answer = (result, steamId) => (result.pending ? result : { ok: true, swap: view(result.swap, steamId) });

function requestKey(steamId, req) {
  const requestId = String(req.body?.requestId || "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) refuse(400, "Invalid swap request.");
  if (req.body?.confirm !== true) refuse(400, "Confirm the swap first.");
  return `swap:${steamId}:${requestId}`;
}

router.param("id", (req, res, next, id) => (ID.test(id) ? next() : res.status(404).json({ error: "Swap not found." })));

router.get("/", route(async (steamId) => {
  const state = await automation.listDinoSwaps(steamId);
  return { enabled: state.enabled === true, swaps: state.swaps.map((swap) => view(swap, steamId)) };
}));

router.post("/", route(async (steamId, req) => {
  const partner = String(req.body?.partnerSteamId || "");
  const key = requestKey(steamId, req);
  const wanted = String(req.body?.wantedSpecies || "");
  if (wanted && !species.some((entry) => entry.name === wanted)) refuse(400, "Choose a species from the list.");
  if (!STEAM_ID.test(partner) || partner === steamId || !areFriends(steamId, partner) || isFriendBlocked(steamId, partner)) {
    refuse(403, "You can only swap with someone on your friends list.");
  }
  return answer(await automation.startDinoSwap({ steamId, partnerSteamId: partner, slot: req.body?.slot, wantedSpecies: wanted || null, requestKey: key }), steamId);
}));

router.post("/:id/offer", route(async (steamId, req) => answer(
  await automation.offerDinoSwap({ steamId, swapId: req.params.id, slot: req.body?.slot, requestKey: requestKey(steamId, req) }), steamId)));

router.post("/:id/agree", route(async (steamId, req) => {
  if (req.body?.confirm !== true || !ID.test(String(req.body?.offerId || ""))) refuse(400, "Confirm the swap first.");
  return answer(await automation.agreeDinoSwap({ steamId, swapId: req.params.id, offerId: req.body.offerId }), steamId);
}));

router.post("/:id/stop", route(async (steamId, req) => answer(await automation.stopDinoSwap({ steamId, swapId: req.params.id }), steamId)));

module.exports = router;

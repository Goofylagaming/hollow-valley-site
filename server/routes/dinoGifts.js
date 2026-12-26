"use strict";
// Dino gifts: send a stored dinosaur to a friend, and answer the ones you get.
// The automation service holds the dinosaur and enforces the limits; this route
// checks who is signed in and that the two players are friends.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const { areFriends, isFriendBlocked, getFriendUser } = require("../db");

const router = express.Router();
const STEAM_ID = /^\d{17}$/;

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
        return res.status(504).json({ error: "The game is slow to answer. Check your gifts again in a few minutes before trying again." });
      }
      return res.status(Number.isInteger(error?.status) ? error.status : 502).json({ error: error?.message || "Dino gifts are unavailable." });
    }
  };
}

const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };

// Players see each other's names here, never Steam IDs.
function view(gift, otherSteamId) {
  return {
    id: gift.id, status: gift.status, outcome: gift.outcome, dino: gift.dino, createdAt: gift.createdAt, expiresAt: gift.expiresAt,
    player: getFriendUser(otherSteamId)?.username || "A player",
  };
}

router.get("/", route(async (steamId) => {
  const state = await automation.listDinoGifts(steamId);
  return {
    enabled: state.enabled === true,
    dailyLimit: state.dailyLimit,
    incoming: state.incoming.map((gift) => view(gift, gift.senderSteamId)),
    outgoing: state.outgoing.map((gift) => view(gift, gift.recipientSteamId)),
  };
}));

router.post("/", route(async (steamId, req) => {
  const recipient = String(req.body?.recipientSteamId || "");
  const requestId = String(req.body?.requestId || "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) refuse(400, "Invalid gift request.");
  if (req.body?.confirm !== true) refuse(400, "Confirm the gift first.");
  if (!STEAM_ID.test(recipient) || recipient === steamId || !areFriends(steamId, recipient) || isFriendBlocked(steamId, recipient)) {
    refuse(403, "You can only send a dinosaur to someone on your friends list.");
  }
  const result = await automation.sendDinoGift({ steamId, recipientSteamId: recipient, slot: req.body?.slot, requestKey: `gift:${steamId}:${requestId}` });
  return result.pending ? result : { ok: true, gift: view(result.gift, recipient) };
}));

router.post("/:id/:decision", route(async (steamId, req) => {
  const { id, decision } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !["accept", "decline", "cancel"].includes(decision)) refuse(404, "Gift not found.");
  const result = await automation.decideDinoGift({ steamId, giftId: id, decision });
  return result.pending ? result : { ok: true, gift: view(result.gift, decision === "cancel" ? result.gift.recipientSteamId : result.gift.senderSteamId) };
}));

module.exports = router;

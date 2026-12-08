"use strict";

const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const { activeSupporterTier } = require("../services/supporterPerkTier");
const groupsStore = require("../groupsStore");

const router = express.Router();

// Teleport is only to a member of the player's own website group. The website
// owns groups, so membership is checked here; the automation service charges
// Valley Coin and sends the game command.

function mapError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { ...(error.payload || {}), error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return {
      status: 504,
      body: { error: "The automation service did not respond in time. Check in-game before trying again." },
    };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

function currentGroup(steamId) {
  return groupsStore.getState(steamId).current || null;
}

router.get("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) {
    return res.json({ enabled: false, steamLinked: false, eligible: false, reason: "steam_not_linked" });
  }
  try {
    const state = await automation.getTeleportState(String(req.user.steam_id), { supporterTier: activeSupporterTier(req.user) });
    return res.json({ ...state, steamLinked: true });
  } catch (error) {
    const mapped = mapError(error, "Could not read teleport state.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: "Confirm the teleport and its Valley Coin cost first." });
  }
  const steamId = String(req.user.steam_id);
  const targetSteamId = String(req.body?.targetSteamId || "").trim();
  if (!/^\d{17}$/.test(targetSteamId)) {
    return res.status(400).json({ error: "Choose a group member to teleport to." });
  }
  if (targetSteamId === steamId) {
    return res.status(400).json({ error: "You cannot teleport to yourself." });
  }
  let group;
  try {
    group = currentGroup(steamId);
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Could not read your group." });
  }
  if (!group) {
    return res.status(403).json({ error: "Join a group to teleport to its members." });
  }
  if (!group.members.some((member) => member.steamId === targetSteamId)) {
    return res.status(403).json({ error: "You can only teleport to members of your own group." });
  }
  try {
    const result = await automation.requestTeleport({
      steamId, targetSteamId, groupId: group.id, payWith: req.body?.payWith === "points" ? "points" : "coins",
      supporterTier: activeSupporterTier(req.user),
    });
    // The AFK/cheat check (#38) must not flag a move the website made.
    try { require("../services/worldWatch").noteTeleport(steamId, "group-teleport"); } catch { /* best effort */ }
    return res.json(result);
  } catch (error) {
    const mapped = mapError(error, "Teleport failed.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;
module.exports._test = { currentGroup };

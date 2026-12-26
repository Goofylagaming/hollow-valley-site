"use strict";

// Dino Care (#32): heal, free, feed or top up the diet of the signed-in player's own dinosaur. The
// Steam ID always comes from the session; the automation service checks price,
// cooldown and the recent-combat lockout and sends the game command.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const serverStatus = require("../services/serverStatus");

const router = express.Router();

function mapError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { ...(error.payload || {}), error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time. Check in-game before trying again." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

// The player's own dinosaur at the last server check (0-1), or null when offline.
function levels(steamId, status = serverStatus.getState()) {
  const mine = (Array.isArray(status?.characters) ? status.characters : []).find((c) => String(c.steamId) === steamId);
  if (!mine) return null;
  const pick = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return { species: mine.species || null, health: pick(mine.health), hunger: pick(mine.hunger), thirst: pick(mine.thirst) };
}

router.get("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) return res.json({ enabled: false, steamLinked: false });
  try {
    return res.json({ ...(await automation.getDinoCareState(String(req.user.steam_id))), steamLinked: true, levels: levels(String(req.user.steam_id)) });
  } catch (error) {
    const mapped = mapError(error, "Could not read Dino Care.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  const service = String(req.body?.service || "");
  if (!["heal", "unstuck", "feed", "diet"].includes(service)) return res.status(400).json({ error: "Choose a Dino Care service." });
  if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm the Valley Coin charge first." });
  try {
    return res.json(await automation.requestDinoCare({ steamId: String(req.user.steam_id), service }));
  } catch (error) {
    const mapped = mapError(error, "Dino Care failed.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;
module.exports._test = { levels };

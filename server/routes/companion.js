"use strict";
const express = require("express");
const { buildSummary } = require("../services/companionSummary");

function createCompanionRouter({
  enabled = () => process.env.COMPANION_ENABLED === "1",
  getStatus = () => require("../services/serverStatus").getDisplayState(),
  getEvents = async () => (await require("../services/automationWebsiteClient").getDiscordScheduledEvents()).events,
  getFriends = (steamId) => require("../db").getFriendState(steamId),
  getLoot = () => { const loot = require("../services/lootDrops"); return loot.config().enabled ? { enabled: true, ...loot.list() } : { enabled: false }; },
  now = Date.now,
} = {}) {
  const router = express.Router();
  router.get("/summary", async (req, res) => {
    if (!enabled()) return res.status(404).json({ error: "Not found" });
    res.set("Cache-Control", "private, no-store");
    let status = null, events = [], friends = null, loot = null;
    try { status = getStatus(); } catch {}
    try { events = await getEvents(); } catch {}
    try { loot = getLoot(); } catch {}
    const steamId = String(req.user?.steam_id || "");
    const signedIn = /^\d{17}$/.test(steamId);
    if (signedIn) { try { friends = getFriends(steamId); } catch {} }
    return res.json(buildSummary({ status, events, friends, loot, signedIn, now: now() }));
  });
  return router;
}

module.exports = { createCompanionRouter };

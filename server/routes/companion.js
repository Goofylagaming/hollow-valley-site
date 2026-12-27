"use strict";
const express = require("express");
const { visible: territoryWarsVisible } = require("../services/territoryVisibility");
const { buildSummary } = require("../services/companionSummary");

function createCompanionRouter({
  enabled = () => process.env.COMPANION_ENABLED === "1",
  getStatus = () => require("../services/serverStatus").getDisplayState(),
  getRawStatus = () => require("../services/serverStatus").getState(),
  discordClientId = () => process.env.DISCORD_PRESENCE_CLIENT_ID || process.env.DISCORD_CLIENT_ID || null,
  getEvents = async () => (await require("../services/automationWebsiteClient").getDiscordScheduledEvents()).events,
  getFriends = (steamId) => require("../db").getFriendState(steamId),
  getLoot = () => { const loot = require("../services/lootDrops"); return loot.config().enabled ? { enabled: true, ...loot.list() } : { enabled: false }; },
  getMessages = (steamId) => (process.env.DIRECT_MESSAGES_ENABLED === "1" ? require("../services/directMessages").unreadSummary(steamId) : null),
  getTerritory = (steamId) => (territoryWarsVisible() && process.env.TERRITORY_WARS_ADMIN_TEST_ENABLED === "1" && process.env.TERRITORY_WARS_REDESIGN_ENABLED === "1" && process.env.TERRITORY_WARS_PLAYER_ACCESS_ENABLED === "1"
    ? require("../services/territoryCompanion").summaryPart(steamId) : null),
  getTrades = require("../services/companionTrades").createCompanionTrades(),
  now = Date.now,
} = {}) {
  const router = express.Router();
  // Apps poll every 20 s for message alerts; the event list only needs a minute.
  let eventsCache = { at: 0, value: [] };
  async function cachedEvents() {
    if (now() - eventsCache.at < 60000) return eventsCache.value;
    const value = await getEvents();
    eventsCache = { at: now(), value };
    return value;
  }
  router.get("/summary", async (req, res) => {
    if (!enabled()) return res.status(404).json({ error: "Not found" });
    res.set("Cache-Control", "private, no-store");
    let status = null, events = [], friends = null, loot = null, messages = null;
    try { status = getStatus(); } catch {}
    try { events = await cachedEvents(); } catch {}
    try { loot = getLoot(); } catch {}
    const steamId = String(req.user?.steam_id || "");
    const signedIn = /^\d{17}$/.test(steamId);
    if (signedIn) { try { friends = getFriends(steamId); } catch {} try { messages = getMessages(steamId); } catch {} }
    let territory = null;
    if (signedIn) { try { territory = getTerritory(steamId); } catch {} }
    let trades = null;
    if (signedIn) { try { trades = getTrades(steamId); } catch {} }
    let raw = null;
    if (signedIn) { try { raw = getRawStatus(); } catch {} }
    return res.json(buildSummary({ status, events, friends, loot, messages, signedIn, steamId: signedIn ? steamId : null, playingStatus: raw, discordClientId: discordClientId(), territory, trades, now: now() }));
  });
  return router;
}

module.exports = { createCompanionRouter };

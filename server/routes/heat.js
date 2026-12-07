"use strict";

const express = require("express");
const automation = require("../services/automationWebsiteClient");
const { REGIONS, nearestRegion, project } = require("../evrimaMap");

const router = express.Router();

// Heat / Wanted board. The automation service tracks threat levels from the
// combat feed and may return where a Wanted player's last kill happened. That
// position is reduced here to the nearest named region, placed at the region's
// own anchor, so browsers never receive a player's real coordinates.

const anchors = new Map(REGIONS.map(([name, lat, long]) => [name, project(lat * 1000, long * 1000)]));

function steamOf(req) {
  const id = String(req.user?.steam_id || "");
  return /^\d{17}$/.test(id) ? id : null;
}

function roughRegion(lastSeen, now = Date.now()) {
  if (!lastSeen) return null;
  const region = nearestRegion(Number(lastSeen.x), Number(lastSeen.y));
  if (!region) return null;
  const anchor = anchors.get(region) || null;
  const at = Date.parse(lastSeen.at);
  return {
    name: region,
    left: anchor ? Math.round(anchor.left * 1000) / 1000 : null,
    top: anchor ? Math.round(anchor.top * 1000) / 1000 : null,
    minutesAgo: Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 60000)) : null,
  };
}

function shape(board, now = Date.now()) {
  const players = (board?.players || []).map((p) => ({
    steamId: p.steamId,
    name: p.name,
    level: p.level,
    levelName: p.levelName,
    heat: p.heat,
    lifeKills: p.lifeKills,
    mostWantedForMs: p.mostWantedForMs,
    bestMostWantedMs: p.bestMostWantedMs,
    isYou: Boolean(p.isYou),
    region: roughRegion(p.lastSeen, now),
  }));
  return {
    state: board?.state || { enabled: false },
    players,
    you: board?.you || null,
    honours: board?.honours || [],
  };
}

router.get("/", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  Promise.resolve()
    .then(() => automation.getHeatBoard(steamOf(req)))
    .then((board) => res.json(shape(board)))
    .catch((error) => {
      const status = Number.isInteger(error?.status) ? error.status : 502;
      res.status(status).json({ error: "Could not load the Wanted board.", state: { enabled: false }, players: [] });
    });
});

module.exports = router;
module.exports._test = { shape, roughRegion };

"use strict";

// Streamer program (#47): public live list and a player's own registration.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const streamers = require("../services/streamers");

const router = express.Router();

function fail(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  res.status(status).json({ error: status === 500 ? "Streamer request failed." : error.message });
}

router.get("/live", (_req, res) => {
  res.set("Cache-Control", "public, max-age=60");
  const cfg = streamers.config();
  res.json({ enabled: cfg.enabled, keyword: cfg.keyword, coinsPerHour: cfg.coinsPerHour, dailyHours: cfg.dailyHours,
    live: cfg.enabled ? streamers.liveNow() : [] });
});
router.get("/me", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try { res.json({ enabled: streamers.config().enabled, streamer: req.user.steam_id ? streamers.mine(req.user.steam_id) : null }); }
  catch (e) { fail(res, e); }
});
router.post("/me", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try { res.json({ streamer: streamers.register(req.user.steam_id, req.body?.twitchLogin) }); }
  catch (e) { fail(res, e); }
});
router.post("/me/remove", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try { streamers.remove(req.user.steam_id); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});

module.exports = router;

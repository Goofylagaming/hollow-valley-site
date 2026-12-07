"use strict";

// Twitch linking and status for stream viewer rewards (#57).
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const viewers = require("../services/viewerRewards");

const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

router.get("/me", requireAuth, (req, res) => {
  if (!req.user.steam_id) return res.json({ enabled: viewers.mine("").enabled, needsSteam: true });
  res.json(viewers.mine(String(req.user.steam_id)));
});

router.get("/link", requireAuth, (req, res) => {
  try {
    if (!req.user.steam_id) return res.redirect("/streamers?twitch=steam");
    res.redirect(viewers.linkUrl(req.session));
  } catch { res.redirect("/streamers?twitch=off"); }
});

router.get("/callback", requireAuth, async (req, res) => {
  if (req.query.error) { delete req.session.twitchLinkState; return res.redirect("/streamers?twitch=cancelled"); }
  try {
    await viewers.completeLink(req.session, req.user.steam_id, { code: req.query.code, state: req.query.state });
    res.redirect("/streamers?twitch=linked");
  } catch (error) {
    res.redirect("/streamers?twitch=" + (error.status === 409 ? "taken" : "failed"));
  }
});

router.post("/unlink", requireAuth, (req, res) => {
  if (!req.user.steam_id) return res.status(400).json({ error: "Link your Steam account first." });
  viewers.unlink(String(req.user.steam_id));
  res.json({ ok: true });
});

module.exports = router;

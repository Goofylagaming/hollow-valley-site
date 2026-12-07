"use strict";

// Public weekly nesting leaderboard (#54). Names and counts only, never SteamIDs.
const express = require("express");
const nesting = require("../services/nestingLeaderboard");

const router = express.Router();
let cache = { at: 0, body: null };

router.get("/", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  const cfg = nesting.config();
  if (!cfg.enabled) return res.json({ enabled: false });
  try {
    if (!cache.body || Date.now() - cache.at > 60_000) {
      cache = { at: Date.now(), body: await nesting.board(require("../services/automationWebsiteClient")) };
    }
    res.json({ enabled: true, prizes: cfg.prizes, minHatchlings: cfg.minHatchlings, ...cache.body });
  } catch {
    res.status(503).json({ error: "The nesting leaderboard couldn't load right now." });
  }
});

module.exports = router;

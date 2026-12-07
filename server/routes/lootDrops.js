"use strict";

// Public loot drop list for the Live Map (#51). Staff controls are in /api/console.
const express = require("express");
const loot = require("../services/lootDrops");

const router = express.Router();
router.get("/", (_req, res) => {
  res.set("Cache-Control", "no-store");
  if (!loot.config().enabled) return res.json({ enabled: false });
  res.json({ enabled: true, ...loot.list() });
});

module.exports = router;

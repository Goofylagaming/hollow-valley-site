"use strict";

// Public dino guides (#59). Staff write them in /api/console.
const express = require("express");
const guides = require("../services/dinoGuides");

const router = express.Router();
router.get("/", (_req, res) => {
  res.set("Cache-Control", "no-store");
  if (!guides.enabled()) return res.json({ enabled: false });
  res.json({ enabled: true, fields: guides.FIELDS, species: guides.publicList() });
});

module.exports = router;

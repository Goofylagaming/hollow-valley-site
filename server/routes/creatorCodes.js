"use strict";
// Player side of creator codes. Staff controls are in /api/console.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const codes = require("../services/creatorCodes");

const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

function sameOrigin(req, res, next) {
  let origin;
  try { origin = process.env.PUBLIC_SITE_URL ? new URL(process.env.PUBLIC_SITE_URL).origin : `${req.protocol}://${req.get("host")}`; }
  catch { return res.status(503).json({ error: "The website address isn't set up." }); }
  if (req.get("origin") !== origin) return res.status(403).json({ error: "Use the Hollow Valley website for this." });
  next();
}

router.get("/", (_req, res) => res.json({ enabled: codes.enabled() }));
router.post("/redeem", requireAuth, sameOrigin, express.json({ limit: "2kb" }), (req, res) => {
  try { res.json(codes.redeem({ steamId: req.user.steam_id, code: req.body?.code })); }
  catch (error) {
    if (!error.status) console.error("[creator-codes]", error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Something went wrong. Try again shortly." });
  }
});

module.exports = router;

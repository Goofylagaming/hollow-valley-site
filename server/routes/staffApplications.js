"use strict";

// Player side of staff applications (#58). Staff review is in /api/console.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const apps = require("../services/staffApplications");

const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
const fail = (res, e) => res.status(e.status || 500).json({ error: e.status ? e.message : "Something went wrong." });

router.get("/me", requireAuth, (req, res) => res.json({ ...apps.mine(String(req.user.steam_id || "")), steamLinked: Boolean(req.user.steam_id) }));
router.post("/", requireAuth, express.json({ limit: "16kb" }), (req, res) => {
  try { res.status(201).json(apps.apply(req.user.steam_id, req.body)); } catch (e) { fail(res, e); }
});
router.post("/withdraw", requireAuth, (req, res) => {
  try { apps.withdraw(req.user.steam_id); res.json({ ok: true }); } catch (e) { fail(res, e); }
});

module.exports = router;

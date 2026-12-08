"use strict";
const express = require("express");
const { requireWebsiteToken } = require("../middleware/websiteAuth");
const { requireAdminToken } = require("../middleware/adminAuth");
const legacy = require("../services/valleyLegacyService");
const router = express.Router();
router.use('/journeys',require('./journeyRoutes'));
router.use('/challenges',require('./dynamicChallengeRoutes'));
router.use('/discovery',require('./discoveryRoutes'));
router.use('/death-recaps',require('./deathRecapRoutes'));
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
const run = (fn) => (req, res) => {
  try {
    res.json(fn(req, legacy.get()));
  } catch (e) {
    res
      .status(e.status || 500)
      .json({
        error: e.status
          ? e.message
          : "Valley Legacy could not complete this request",
      });
  }
};
// Nesting leaderboard (roadmap #54): hatchlings with a recorded parent whose
// life started inside [from, to), counted for each parent's player.
router.get(
  "/nesting",
  requireWebsiteToken,
  run((req, s) => {
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from || to - from > 32 * 86400000)
      throw Object.assign(new Error("Invalid period"), { status: 400 });
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 20));
    legacy.reconcile();
    const rows = s.db.prepare(`SELECT p.steam_id AS steamId, MAX(p.name) AS name, COUNT(DISTINCT c.id) AS hatchlings
      FROM vl_parents vp JOIN vl_lives c ON c.id = vp.child JOIN vl_lives p ON p.id = vp.parent
      WHERE c.started_at >= ? AND c.started_at < ? AND c.steam_id != p.steam_id
      GROUP BY p.steam_id ORDER BY hatchlings DESC, MIN(c.started_at) ASC LIMIT ?`).all(from, to, limit);
    return { from, to, rows: rows.map((r) => ({ steamId: String(r.steamId), name: String(r.name), hatchlings: Number(r.hatchlings) })) };
  }),
);
router.get(
  "/overview",
  requireWebsiteToken,
  run((_r, s) => {
    legacy.reconcile();
    return s.overview();
  }),
);
router.get(
  "/players/:steamId",
  requireWebsiteToken,
  run((r, s) => s.mine(r.params.steamId)),
);
router.post(
  "/nests",
  requireWebsiteToken,
  run((r, s) => s.createNest(r.body.steamId, r.body)),
);
router.post(
  "/nests/:id/request",
  requireWebsiteToken,
  run((r, s) => s.requestEgg(r.body.steamId, r.body.name, r.params.id)),
);
router.post(
  "/nests/:id/manage",
  requireWebsiteToken,
  run((r, s) => s.manageNest(r.body.steamId, r.params.id, r.body)),
);
// Evidence, records and season changes cannot be written with the website token.
router.post(
  "/events",
  requireAdminToken,
  run((r, s) => s.ingest(r.body)),
);
router.post(
  "/hatches",
  requireAdminToken,
  run((r, s) => s.hatch(r.body)),
);
router.post(
  "/seasons",
  requireAdminToken,
  run((r, s) => {
    legacy.reconcile();
    return s.rotate(r.body.name);
  }),
);
module.exports = router;

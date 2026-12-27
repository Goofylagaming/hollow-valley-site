"use strict";
// Player side of skin contests. Staff controls are in /api/console.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const contests = require("../services/skinContests");
const automation = require("../services/automationWebsiteClient");

const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

function sameOrigin(req, res, next) {
  let origin;
  try { origin = process.env.PUBLIC_SITE_URL ? new URL(process.env.PUBLIC_SITE_URL).origin : `${req.protocol}://${req.get("host")}`; }
  catch { return res.status(503).json({ error: "The website address isn't set up." }); }
  if (req.get("origin") !== origin) return res.status(403).json({ error: "Use the Hollow Valley website for this." });
  next();
}
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (error) {
    if (!error.status) console.error("[skin-contests]", error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : "Something went wrong. Try again shortly." });
  }
};
const write = [requireAuth, sameOrigin, express.json({ limit: "4kb" })];

router.get("/", run((req) => contests.list(req.user?.steam_id)));
router.post("/:id/enter", ...write, run(async (req) => {
  if (!contests.enabled()) throw Object.assign(new Error("Skin contests aren't open yet."), { status: 503 });
  if (!req.user.steam_id) throw Object.assign(new Error("Sign in with Steam first."), { status: 403 });
  let presets;
  try { ({ presets } = await automation.listSkinPresets(String(req.user.steam_id))); }
  catch { throw Object.assign(new Error("Your saved skins couldn't be loaded. Try again shortly."), { status: 502 }); }
  return contests.enter({ contestId: req.params.id, steamId: req.user.steam_id, author: req.user.username, presetId: req.body?.presetId, presets });
}));
router.post("/:id/withdraw", ...write, run((req) => { contests.withdraw({ contestId: req.params.id, steamId: req.user.steam_id }); return { ok: true }; }));
router.post("/:id/vote", ...write, run((req) => contests.vote({ contestId: req.params.id, steamId: req.user.steam_id, entryId: req.body?.entryId ?? null })));

module.exports = router;

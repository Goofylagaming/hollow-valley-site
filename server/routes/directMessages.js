"use strict";
// Friend messages (companion 1.5.0). Off unless DIRECT_MESSAGES_ENABLED=1.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const dm = require("../services/directMessages");

const enabled = () => process.env.DIRECT_MESSAGES_ENABLED === "1";
const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
router.get("/status", (_req, res) => res.json({ enabled: enabled(), maxLength: dm.MAX_LENGTH }));
router.use(requireAuth);
router.use((req, res, next) => {
  if (!enabled()) return res.status(503).json({ error: "Messages are not switched on yet." });
  if (!/^\d{17}$/.test(String(req.user?.steam_id || ""))) return res.status(400).json({ error: "Link your Steam account to use messages." });
  next();
});
const handle = (fn) => (req, res) => {
  try { res.json(fn(req)); }
  catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "Messages are unavailable right now." }); }
};
const me = (req) => String(req.user.steam_id);
router.get("/", handle((req) => dm.conversations(me(req))));
router.get("/:steamId", handle((req) => dm.thread(me(req), req.params.steamId, { before: req.query.before })));
router.post("/:steamId", handle((req) => ({ message: dm.send(me(req), req.params.steamId, req.body?.body) })));

module.exports = router;

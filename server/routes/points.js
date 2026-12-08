"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");

const router = express.Router();

// Valley Points. The automation service keeps the balance and the rules;
// this route supplies the signed-in Steam ID.

function steamOf(req) {
  const id = String(req.user?.steam_id || "");
  return /^\d{17}$/.test(id) ? id : null;
}

function requestKey(value) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9:_-]{8,120}$/.test(key) ? key : `points:${crypto.randomUUID()}`;
}

function send(res, task, fallback) {
  res.set("Cache-Control", "private, no-store");
  return Promise.resolve().then(task).then((value) => res.json(value)).catch((error) => {
    if (Number.isInteger(error?.status)) {
      return res.status(error.status).json({ ...(error.payload || {}), error: error.message || fallback });
    }
    return res.status(502).json({ error: error?.message || fallback });
  });
}

router.use(requireAuth);
router.use((req, res, next) => {
  if (!steamOf(req)) return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  return next();
});

router.get("/", (req, res) => send(res, () => automation.getPoints(steamOf(req)), "Could not load Valley Points."));

router.post("/convert", (req, res) => {
  if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm the conversion first. It cannot be reversed." });
  return send(res, () => automation.pointsAction("convert", {
    steamId: steamOf(req), points: req.body?.points, idempotencyKey: requestKey(req.body?.idempotencyKey),
  }), "Could not convert points.");
});

router.post("/crate", (req, res) => send(res, () => automation.pointsAction("crate", {
  steamId: steamOf(req), family: req.body?.family, idempotencyKey: requestKey(req.body?.idempotencyKey),
}), "Could not buy that crate."));

router.post("/skin", (req, res) => send(res, () => automation.pointsAction("skin", {
  steamId: steamOf(req), presetId: req.body?.presetId, idempotencyKey: requestKey(req.body?.idempotencyKey),
}), "Could not unlock that skin."));

module.exports = router;

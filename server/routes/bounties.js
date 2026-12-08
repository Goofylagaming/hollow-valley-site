"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { requireAuth, requireAdmin } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");

const router = express.Router();

// Bounty board. The automation service holds the coins and pays bounties from
// the combat feed; this route supplies the signed-in Steam ID and decides who
// is staff.

function mapError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { ...(error.payload || {}), error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time. Refresh before trying again." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

function send(res, task, fallback) {
  res.set("Cache-Control", "private, no-store");
  return Promise.resolve()
    .then(task)
    .then((value) => res.json(value))
    .catch((error) => {
      const mapped = mapError(error, fallback);
      res.status(mapped.status).json(mapped.body);
    });
}

function steamOf(req) {
  const id = String(req.user?.steam_id || "");
  return /^\d{17}$/.test(id) ? id : null;
}

function requireSteam(req, res, next) {
  if (!steamOf(req)) return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  return next();
}

function requireTarget(req, res, next) {
  if (!/^\d{17}$/.test(String(req.body?.targetSteamId || ""))) {
    return res.status(400).json({ error: "Choose a player to put the bounty on." });
  }
  return next();
}

function requestKey(value) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9:_-]{8,160}$/.test(key) ? key : `bounty:${crypto.randomUUID()}`;
}

router.get("/", (req, res) => send(res, () => automation.listBounties(steamOf(req)), "Could not load bounties."));

router.get("/targets", requireAuth, (req, res) =>
  send(res, () => automation.searchBountyTargets(req.query.q || ""), "Could not search players."));

router.get("/admin/all", requireAdmin, (_req, res) =>
  send(res, () => automation.listStaffBounties(), "Could not load bounties."));

router.post("/admin", requireAdmin, requireSteam, requireTarget, (req, res) =>
  send(res, () => automation.placeStaffBounty({
    steamId: steamOf(req),
    targetSteamId: req.body?.targetSteamId,
    amount: req.body?.amount,
    note: typeof req.body?.note === "string" ? req.body.note.slice(0, 200) : "",
    idempotencyKey: requestKey(req.body?.idempotencyKey),
  }), "Could not place the staff bounty."));

router.post("/admin/:id/cancel", requireAdmin, requireSteam, (req, res) =>
  send(res, () => automation.cancelBounty(req.params.id, { steamId: steamOf(req) }), "Could not cancel the bounty."));

router.post("/", requireAuth, requireSteam, requireTarget, (req, res) => {
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: "Confirm the bounty first. The coins are held until it is claimed or expires." });
  }
  return send(res, () => automation.placeBounty({
    steamId: steamOf(req),
    targetSteamId: req.body?.targetSteamId,
    amount: req.body?.amount,
    idempotencyKey: requestKey(req.body?.idempotencyKey),
  }), "Could not place the bounty.");
});

module.exports = router;

"use strict";

const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const { getSupporterStatus } = require("../db");
const { normalizeTier } = require("../services/supporterTiers");
const { timestamp } = require("../services/membershipEntitlements");

const router = express.Router();

// A paid, current supporter period. Used only for the shorter cooldown.
function isActiveSupporter(userId, now = Date.now()) {
  const status = getSupporterStatus(userId);
  const until = timestamp(status?.renews_at);
  return Boolean(normalizeTier(status?.tier) && status?.stripe_status === "active" && until !== null && until > now);
}

function signedOutState() {
  return {
    enabled: false,
    steamLinked: false,
    eligible: false,
    reason: "steam_not_linked",
    cooldown: { active: false, remainingSeconds: 0, nextAvailableAt: null },
    combatLock: { active: false, remainingSeconds: 0, nextAvailableAt: null },
    latest: null,
  };
}

function mapError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { ...(error.payload || {}), error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return {
      status: 504,
      body: { error: "The automation service did not respond in time. Check in-game before trying again." },
    };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

router.get("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) return res.json(signedOutState());
  try {
    const state = await automation.getSelfSlayState(String(req.user.steam_id), {
      supporter: isActiveSupporter(req.user.id),
    });
    return res.json({ ...state, steamLinked: true });
  } catch (error) {
    const mapped = mapError(error, "Could not read self-slay state.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.user.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: "Confirm that you want to slay your current dinosaur." });
  }
  try {
    const result = await automation.requestSelfSlay({
      steamId: String(req.user.steam_id),
      supporter: isActiveSupporter(req.user.id),
    });
    return res.json(result);
  } catch (error) {
    const mapped = mapError(error, "Self-slay failed.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;
module.exports._test = { isActiveSupporter };

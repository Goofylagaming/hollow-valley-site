// Hollow Valley membership checkout and sandbox subscription management.
const express = require("express");
const { getSupporterStatus, cancelSupporterAutoRenew, resumeSupporterAutoRenew } = require("../db");
const { requireAuth } = require("../middleware/requireAuth");
const { TIERS, checkoutConfigured, stripePriceHealth, createCheckoutSession, CheckoutError } = require("../services/supporterCheckout");
const { normalizeTier, supporterMultiplier } = require("../services/supporterTiers");
const { MONTHLY_SUPPORTER_BONUS } = require("../services/supporterCoinBonus");
const { isEntitled, isCoinBonusEligible } = require("../services/supporterWebhook");
const {
  ManageError,
  changeSubscription,
  cancelSubscription,
  resumeSubscription,
} = require("../services/supporterManage");
const { ReconcileError, reconcileCurrentUser } = require("../services/supporterReconcile");
const {
  DiscordMembershipError,
  syncDiscordMembershipForUser,
} = require("../services/discordMembership");

const router = express.Router();
const discordQueue = require("../services/membershipDiscordQueue");

function requireSteamLink(req, res) {
  if (!req.user?.steam_id) {
    res.status(409).json({
      error: "Link your Steam account before starting or changing a Hollow Valley membership.",
      code: "STEAM_LINK_REQUIRED",
    });
    return false;
  }
  return true;
}

function hasExistingStripeSubscription(status) {
  return Boolean(
    status?.stripe_subscription_id &&
    !["canceled", "incomplete_expired"].includes(status.stripe_status)
  );
}

function sendManageError(res, error) {
  return res.status(error instanceof ManageError ? error.status : 500).json({
    error: error instanceof ManageError ? error.message : "Unable to update membership.",
  });
}

router.get("/tiers", async (req, res) => {
  const stripeHealth = await stripePriceHealth().catch(() => null);
  // Perks live on the automation service; a slow or failed read just leaves
  // them off the page.
  const perks = await require("../services/automationWebsiteClient").supporterPerks().catch(() => null);
  const nameColours = /^(1|true|yes)$/i.test(String(process.env.SUPPORTER_NAME_COLOURS_ENABLED || "").trim());
  res.json({ tiers: TIERS, monthlyCoinBonuses: MONTHLY_SUPPORTER_BONUS, checkoutConfigured: checkoutConfigured(), stripeHealth,
    perks: perks ? { ...perks, nameColours } : (nameColours ? { nameColours } : null) });
});

router.get("/", requireAuth, (req, res) => {
  const status = getSupporterStatus(req.user.id);
  if (!status) return res.json(null);
  const canonicalTier = normalizeTier(status.tier);
  const tier = canonicalTier ? TIERS[canonicalTier] : null;
  res.json({
    tier: canonicalTier || status.tier,
    tierLabel: tier?.label || status.tier,
    multiplier: isCoinBonusEligible(status) ? supporterMultiplier(canonicalTier) : 1,
    coinBonusEligible: isCoinBonusEligible(status),
    auto_renew: Boolean(status.auto_renew),
    renewal_mode: status.renewal_mode || "auto_renew",
    renews_at: status.renews_at,
    cancelled_at: status.cancelled_at,
    stripe_status: status.stripe_status,
    entitled: isEntitled(status),
    managed: Boolean(status.stripe_subscription_id),
  });
});

router.post("/sync-discord", requireAuth, async (req, res) => {
  try {
    discordQueue.enqueue(req.user.id);
    res.json(await syncDiscordMembershipForUser(req.user.id));
  } catch (error) {
    res.status(error instanceof DiscordMembershipError ? error.status : 500).json({
      error: error instanceof DiscordMembershipError ? error.message : "Unable to sync Discord membership role.",
    });
  }
});

router.post("/reconcile", requireAuth, async (req, res) => {
  try {
    const result = await reconcileCurrentUser({
      userId: req.user.id,
      steamId: req.user.steam_id || null,
    });
    discordQueue.enqueue(req.user.id);
    res.json(result);
  } catch (error) {
    res.status(error instanceof ReconcileError ? error.status : 500).json({
      error: error instanceof ReconcileError ? error.message : "Unable to recover membership.",
    });
  }
});

router.post("/:tier/checkout", requireAuth, async (req, res) => {
  if (!requireSteamLink(req, res)) return;
  const status = getSupporterStatus(req.user.id);
  if (hasExistingStripeSubscription(status)) {
    return res.status(409).json({
      error: "You already have a Stripe membership. Change your existing membership instead of starting another subscription.",
    });
  }

  try {
    res.json(await createCheckoutSession({
      tier: req.params.tier,
      renewalMode: req.body?.renewalMode,
      userId: req.user.id,
      steamId: req.user.steam_id || null,
    }));
  } catch (error) {
    res.status(error instanceof CheckoutError ? error.status : 500).json({
      error: error instanceof CheckoutError ? error.message : "Unable to start checkout.",
    });
  }
});

router.post("/:tier/change", requireAuth, async (req, res) => {
  if (!requireSteamLink(req, res)) return;
  const status = getSupporterStatus(req.user.id);
  if (!hasExistingStripeSubscription(status)) {
    return res.status(409).json({ error: "No active Stripe membership was found to change." });
  }

  try {
    res.json(await changeSubscription({
      subscriptionId: status.stripe_subscription_id,
      tier: req.params.tier,
      userId: req.user.id,
      steamId: req.user.steam_id || null,
    }));
  } catch (error) {
    sendManageError(res, error);
  }
});

router.post("/cancel", requireAuth, async (req, res) => {
  const status = getSupporterStatus(req.user.id);
  if (!status?.stripe_subscription_id) {
    return res.json(cancelSupporterAutoRenew(req.user.id));
  }

  try {
    const result = await cancelSubscription({
      subscriptionId: status.stripe_subscription_id,
      userId: req.user.id,
      steamId: req.user.steam_id || null,
    });
    // Stripe commonly schedules cancellation at period end. Reflect the
    // confirmed cancellation locally now; webhook delivery may be delayed.
    if (result.cancelAtPeriodEnd === true) cancelSupporterAutoRenew(req.user.id);
    res.json(result);
  } catch (error) {
    sendManageError(res, error);
  }
});

router.post("/resume", requireAuth, async (req, res) => {
  const status = getSupporterStatus(req.user.id);
  if (!hasExistingStripeSubscription(status)) {
    return res.status(409).json({ error: "No Stripe membership was found to resume." });
  }

  try {
    const result = await resumeSubscription({
      subscriptionId: status.stripe_subscription_id,
      userId: req.user.id,
      steamId: req.user.steam_id || null,
    });
    if (result.cancelAtPeriodEnd === false) resumeSupporterAutoRenew(req.user.id);
    res.json(result);
  } catch (error) {
    sendManageError(res, error);
  }
});

module.exports = router;

"use strict";

const { getSupporterStatus } = require("../db");
const { normalizeTier } = require("./supporterTiers");
const { timestamp } = require("./membershipEntitlements");

// The signed-in account's supporter tier for perks, or null. Read from the
// verified membership record (active Stripe status, paid period not ended),
// never from anything the browser sends.
function activeSupporterTier(user, now = Date.now()) {
  if (!user?.id) return null;
  const status = getSupporterStatus(user.id);
  const until = timestamp(status?.renews_at);
  const tier = normalizeTier(status?.tier);
  return tier && status?.stripe_status === "active" && until !== null && until > now ? tier : null;
}

module.exports = { activeSupporterTier };

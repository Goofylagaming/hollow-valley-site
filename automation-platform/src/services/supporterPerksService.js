'use strict';

// Supporter perks: cheaper features and extra auction slots for active
// supporters. Off unless SUPPORTER_PERKS_ENABLED=true.
//
// The supporter tier always comes from the website, which reads it from the
// signed-in account's verified membership; the automation service never
// takes it from a player's browser. Storage space is deliberately not a perk:
// DinoStorage stays unlimited for everyone.

const TIERS = ['supporter', 'guardian', 'legend'];
const ALIASES = { member: 'supporter', elite: 'guardian' };

function enabled(env = process.env) {
  return env.SUPPORTER_PERKS_ENABLED === 'true';
}

function normalizeTier(value) {
  const raw = String(value || '').trim().toLowerCase();
  const tier = ALIASES[raw] || raw;
  return TIERS.includes(tier) ? tier : null;
}

function integer(raw, fallback, min, max) {
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function config(env = process.env) {
  return {
    enabled: enabled(env),
    discountPercent: {
      supporter: integer(env.SUPPORTER_PERK_DISCOUNT_SUPPORTER, 10, 0, 50),
      guardian: integer(env.SUPPORTER_PERK_DISCOUNT_GUARDIAN, 15, 0, 50),
      legend: integer(env.SUPPORTER_PERK_DISCOUNT_LEGEND, 20, 0, 50),
    },
    extraAuctionSlots: {
      supporter: integer(env.SUPPORTER_PERK_AUCTION_SLOTS_SUPPORTER, 1, 0, 20),
      guardian: integer(env.SUPPORTER_PERK_AUCTION_SLOTS_GUARDIAN, 2, 0, 20),
      legend: integer(env.SUPPORTER_PERK_AUCTION_SLOTS_LEGEND, 3, 0, 20),
    },
    auctionFeeCut: {
      supporter: integer(env.SUPPORTER_PERK_AUCTION_FEE_CUT_SUPPORTER, 1, 0, 50),
      guardian: integer(env.SUPPORTER_PERK_AUCTION_FEE_CUT_GUARDIAN, 2, 0, 50),
      legend: integer(env.SUPPORTER_PERK_AUCTION_FEE_CUT_LEGEND, 3, 0, 50),
    },
  };
}

// The tier that counts for perks right now: null while perks are off.
function activeTier(supporterTier, env = process.env) {
  return enabled(env) ? normalizeTier(supporterTier) : null;
}

// A feature price after the supporter discount: { base, price, percent }.
// Whole Valley Coin, rounded down in the player's favour, never negative.
function price(base, supporterTier, env = process.env) {
  const amount = Math.max(0, Math.floor(Number(base) || 0));
  const tier = activeTier(supporterTier, env);
  const percent = tier ? config(env).discountPercent[tier] : 0;
  const discounted = percent > 0 ? Math.floor(amount * (100 - percent) / 100) : amount;
  return { base: amount, price: discounted, percent, tier };
}

function auctionSlots(base, supporterTier, env = process.env) {
  const tier = activeTier(supporterTier, env);
  return Number(base) + (tier ? config(env).extraAuctionSlots[tier] : 0);
}

function auctionFeePercent(base, supporterTier, env = process.env) {
  const tier = activeTier(supporterTier, env);
  return Math.max(0, Number(base) - (tier ? config(env).auctionFeeCut[tier] : 0));
}

// Supporters may wear and apply published premium skins while subscribed.
function premiumWearEnabled(env = process.env) {
  return env.PREMIUM_SKIN_MEMBER_WEAR_ENABLED === 'true';
}

function canWearPremium(supporterTier, env = process.env) {
  return premiumWearEnabled(env) && Boolean(normalizeTier(supporterTier));
}

// What a player of this tier gets, for the website's perks list.
function summary(supporterTier, env = process.env) {
  const cfg = config(env);
  const tier = normalizeTier(supporterTier);
  return {
    enabled: cfg.enabled,
    premiumWear: premiumWearEnabled(env),
    tier,
    discountPercent: tier && cfg.enabled ? cfg.discountPercent[tier] : 0,
    extraAuctionSlots: tier && cfg.enabled ? cfg.extraAuctionSlots[tier] : 0,
    auctionFeeCut: tier && cfg.enabled ? cfg.auctionFeeCut[tier] : 0,
    byTier: Object.fromEntries(TIERS.map((t) => [t, {
      discountPercent: cfg.discountPercent[t],
      extraAuctionSlots: cfg.extraAuctionSlots[t],
      auctionFeeCut: cfg.auctionFeeCut[t],
    }])),
  };
}

module.exports = {
  TIERS, enabled, normalizeTier, config, activeTier, price, auctionSlots, auctionFeePercent,
  premiumWearEnabled, canWearPremium, summary,
};

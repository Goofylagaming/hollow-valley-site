"use strict";
// The fight before a death, for the player who died: when they lost health, how
// much, and who was closest. Built from the damage log (DAMAGE_LOG_ENABLED).
//
// The Isle doesn't record single hits, so this is an estimate from health
// readings a few seconds apart. Only the closest player at each drop is named.
// Anyone else nearby is just counted, so a recap never gives away who was hiding.
const damageLog = require("./damageLog");

const WINDOW_MINUTES = 5;
const MAX_DROPS = 20;

const percent = (health) => Math.max(0, Math.min(100, Math.round(Number(health) * 100)));

// deaths: every recap for this player, so a fight never includes hits from the
// life before an earlier death in the same few minutes.
function forDeath(steamId, occurredAt, deaths = [], { before = damageLog.before } = {}) {
  const at = Date.parse(occurredAt);
  if (!Number.isFinite(at)) return null;
  const earlier = deaths.map((d) => Date.parse(d.occurredAt)).filter((t) => t < at);
  const from = Math.max(at - WINDOW_MINUTES * 60_000, ...earlier.map((t) => t + 1000));
  const hits = before(steamId, occurredAt, WINDOW_MINUTES).filter((h) => Date.parse(h.at) >= from);
  if (!hits.length) return null;
  return {
    minutes: WINDOW_MINUTES,
    drops: hits.slice(-MAX_DROPS).map((h) => ({
      secondsBefore: Math.max(0, Math.round((at - Date.parse(h.at)) / 1000)),
      from: percent(h.healthBefore),
      to: percent(h.healthAfter),
      closest: h.likelyAttacker
        ? { name: String(h.likelyAttacker.name || "Another player").slice(0, 40), species: h.likelyAttacker.species || null, distanceM: h.likelyAttacker.distanceM }
        : null,
      othersNearby: Math.max(0, h.nearby.length - 1),
    })),
  };
}

// Adds `fight` to each recap. A problem here never costs the player their recap.
function attach(steamId, recaps, options) {
  if (!Array.isArray(recaps)) return recaps;
  return recaps.map((recap) => {
    let fight = null;
    try { fight = forDeath(steamId, recap?.occurredAt, recaps, options); }
    catch (error) { console.warn("[fight-recap] skipped:", error.message); }
    return { ...recap, fight };
  });
}

module.exports = { forDeath, attach };

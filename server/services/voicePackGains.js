"use strict";
// Raise voice gains for pack mates (no database needed, so the voice route stays testable).
const PACK_GAIN = 0.8;
function applyPack(gains, packMates, packGain = PACK_GAIN) {
  if (!packMates || !packMates.size) return gains;
  return gains.map((g) => (packMates.has(g.identity) ? { ...g, gain: Math.max(g.gain, packGain), audible: true } : g));
}
module.exports = { applyPack, PACK_GAIN };

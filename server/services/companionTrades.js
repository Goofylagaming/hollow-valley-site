"use strict";
// Gifts, swaps and wishlist matches waiting for a player, for the companion's
// desktop alerts. The app asks every 20 seconds, so this answers from memory
// and refreshes in the background at most once a minute per player.
const REFRESH_MS = 60000;
const MAX_PLAYERS = 500;

// What still needs this player's answer. Names only, never Steam IDs.
function waiting(steamId, gifts, swaps, nameOf) {
  const out = [];
  for (const gift of gifts?.incoming || []) {
    if (gift.status === "pending") out.push({ id: `gift:${gift.id}`, kind: "gift", from: nameOf(gift.senderSteamId), species: gift.dino?.species || "dinosaur" });
  }
  for (const swap of swaps?.swaps || []) {
    if (swap.status === "open" && swap.partnerSteamId === steamId) {
      out.push({ id: `swap:${swap.id}:open`, kind: "swap-offer", from: nameOf(swap.starterSteamId), species: swap.starterDino?.species || "dinosaur" });
    } else if (swap.status === "proposed" && swap.starterSteamId === steamId) {
      out.push({ id: `swap:${swap.id}:${swap.partnerDino?.offerId}`, kind: "swap-agree", from: nameOf(swap.partnerSteamId), species: swap.partnerDino?.species || "dinosaur" });
    }
  }
  return out;
}

function createCompanionTrades({
  listGifts = (steamId) => require("./automationWebsiteClient").listDinoGifts(steamId),
  listSwaps = (steamId) => require("./automationWebsiteClient").listDinoSwaps(steamId),
  listMatches = (steamId) => require("../routes/marketplace").wishlistMatches(steamId),
  nameOf = (steamId) => require("../db").getFriendUser(steamId)?.username || "A player",
  now = Date.now,
} = {}) {
  const cache = new Map();

  async function refresh(steamId, entry) {
    // One source failing hides only its own part. Its last answer is kept, so
    // things don't look new again when it comes back.
    const [gifts, swaps, matches] = await Promise.allSettled([listGifts(steamId), listSwaps(steamId), listMatches(steamId)]);
    if (gifts.status === "fulfilled") entry.gifts = gifts.value;
    if (swaps.status === "fulfilled") entry.swaps = swaps.value;
    if (matches.status === "fulfilled") entry.matches = matches.value;
    if (entry.gifts || entry.swaps || entry.matches) {
      entry.value = {
        waiting: waiting(steamId, entry.gifts, entry.swaps, nameOf).slice(0, 20),
        matches: (entry.matches || []).slice(0, 20).map((m) => ({ id: String(m.id), species: String(m.species_id).slice(0, 40), price: m.price })),
      };
    }
  }

  // Null until the first answer arrives.
  return function read(steamId) {
    let entry = cache.get(steamId);
    if (!entry) {
      entry = { at: 0, value: null, running: false };
      cache.set(steamId, entry);
      if (cache.size > MAX_PLAYERS) cache.delete(cache.keys().next().value);
    }
    if (!entry.running && now() - entry.at >= REFRESH_MS) {
      entry.running = true;
      entry.at = now();
      refresh(steamId, entry).catch(() => {}).finally(() => { entry.running = false; });
    }
    return entry.value;
  };
}

module.exports = { createCompanionTrades };

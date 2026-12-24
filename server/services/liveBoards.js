"use strict";
// Live boards: one set of cards shown on the homepage and, word for word, in
// the #live-boards Discord channel. HerbyBot reads GET /api/live-boards and
// edits its messages to match, so change the wording here and both follow.
//
// Public data only: player names, never a SteamID or a map position.
const CACHE_MS = 60_000;
const KEEP_MS = 30 * 60_000;
const ROWS = 5;

const DEFINITIONS = Object.freeze([
  { id: "server", title: "Server", path: "/livemap", link: "Open the live map", empty: "Server status is not available right now." },
  { id: "events", title: "Coming up", path: "/events", link: "See events", empty: "No events are scheduled yet." },
  { id: "leaderboard", title: "Top hunters this week", path: "/leaderboard", link: "See all leaderboards", empty: "No kills recorded this week. First place is open." },
  { id: "bounties", title: "Most wanted", path: "/bounties", link: "Open the Bounty Board", empty: "No open bounties right now." },
  { id: "auctions", title: "Auctions ending soon", path: "/auctions", link: "Bid on the website", empty: "No auctions are running right now." },
  { id: "market", title: "New in the player market", path: "/marketplace-players.html", link: "Browse listings", empty: "No dinosaurs are for sale right now." },
]);

function clean(value, max = 60) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").replace(/\d{17}/g, "").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}
const number = (value) => Math.round(Number(value) || 0).toLocaleString("en-AU");
const coins = (value) => `${number(value)} coins`;
const plural = (n, word) => `${number(n)} ${word}${Number(n) === 1 ? "" : "s"}`;
function iso(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function percent(growth) {
  const value = Number(growth);
  if (!Number.isFinite(value) || value <= 0) return "";
  return `${Math.round(value <= 1.5 ? value * 100 : value)}%`;
}
// Shop records use Unreal class names such as BP_Tyrannosaurus_C.
function species(value) {
  return clean(String(value || "Dinosaur").replace(/^BP_/, "").replace(/_C$/, "").replace(/_/g, " "), 40) || "Dinosaur";
}
// A line is { text, detail, at, atLabel }. `at` is shown as a countdown.
const line = (text, detail = "", at = null, atLabel = "") => ({
  text, detail, at: iso(at), atLabel: iso(at) ? atLabel : "",
});

// Scheduled restarts: 12:01 AM and 12:01 PM Brisbane (UTC+10, no daylight
// saving). Matches automation-platform/src/services/restartTelemetryService.js.
function nextRestartAt(now) {
  const half = 12 * 3_600_000;
  const offset = 10 * 3_600_000 - 60_000;
  return new Date((Math.floor((now + offset) / half) + 1) * half - offset).toISOString();
}

const builders = {
  server(_client, { status, now }) {
    const state = status();
    if (!state?.configured) return [];
    if (state.stale) return [line("Checking the server…")];
    const restart = line("Next restart", "", nextRestartAt(now), "");
    if (!state.online) return [line("Offline", "The server is down or restarting"), restart];
    return [line("Online", `${number(state.playerCount)} of ${plural(state.maxPlayers, "player")}`), restart];
  },
  async events(client, { now }) {
    const data = await client.getDiscordScheduledEvents();
    return (data?.events || [])
      .filter((e) => !["completed", "cancelled"].includes(e.status))
      .filter((e) => e.status === "active" || Date.parse(e.startTime) > now)
      .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))
      .slice(0, 3)
      .map((e) => (e.status === "active" ? line(clean(e.title, 80), "On now") : line(clean(e.title, 80), "", e.startTime, "starts")));
  },
  async leaderboard(_client, { combat }) {
    const data = await combat.getLeaderboard("weekly");
    return (data?.mostKills || []).filter((r) => Number(r.kills) > 0).slice(0, ROWS)
      .map((r) => line(clean(r.username) || "Unknown player", plural(r.kills, "kill")));
  },
  async bounties(client) {
    const data = await client.listBounties(null);
    return (data?.open || []).slice(0, ROWS)
      .map((b) => line(clean(b.target?.name) || "Unknown player", coins(b.total), b.expiresAt, "expires"));
  },
  async auctions(client, { now }) {
    const data = await client.listAuctions(null);
    const list = Array.isArray(data) ? data : data?.auctions || [];
    return list.filter((a) => a.status === "active" && Date.parse(a.endsAt) > now).slice(0, ROWS).map((a) => {
      const item = a.item || {};
      const name = a.itemType === "skin"
        ? `${clean(item.name) || "Skin"} (${species(item.species)} skin)`
        : [species(item.species), percent(item.growth), item.isPrime ? "Prime" : ""].filter(Boolean).join(" ");
      const price = a.highBid == null ? `starts at ${coins(a.startPrice)}` : `${coins(a.highBid)}, ${plural(a.bidCount, "bid")}`;
      return line(name, price, a.endsAt, "ends");
    });
  },
  async market(client) {
    const data = await client.listDinoMarketplaceListings();
    return (data?.listings || [])
      .slice().sort((a, b) => String(b.createdAt || b.created_at || "").localeCompare(String(a.createdAt || a.created_at || "")))
      .slice(0, ROWS)
      .map((l) => line([species(l.snapshot?.species), percent(l.snapshot?.growth), l.snapshot?.isPrime ? "Prime" : ""].filter(Boolean).join(" "), coins(l.price)));
  },
};

function createService({
  client = require("./automationWebsiteClient"),
  combat = require("./combatControlClient"),
  status = () => require("./serverStatus").getDisplayState(),
  clock = Date.now,
  log = console,
} = {}) {
  const lastGood = new Map();
  let cached = null;
  let pending = null;

  async function build() {
    const now = clock();
    const boards = await Promise.all(DEFINITIONS.map(async (definition) => {
      const { empty, ...board } = definition;
      let lines;
      try {
        lines = await builders[definition.id](client, { combat, status, now });
        lastGood.set(definition.id, { lines, at: now });
      } catch (error) {
        log.warn?.(`[live-boards] ${definition.id} unavailable: ${error?.message || error}`);
        const previous = lastGood.get(definition.id);
        // Leave a board out rather than claim it is empty when it can't be read.
        if (!previous || now - previous.at > KEEP_MS) return null;
        lines = previous.lines.filter((l) => !l.at || Date.parse(l.at) > now);
      }
      return { ...board, lines, empty: lines.length ? null : empty };
    }));
    return { boards: boards.filter(Boolean), generatedAt: new Date(now).toISOString() };
  }

  async function get() {
    if (cached && clock() - cached.at < CACHE_MS) return cached.value;
    pending ||= build().then((value) => { cached = { at: clock(), value }; return value; })
      .finally(() => { pending = null; });
    return pending;
  }
  return { get };
}

module.exports = { createService, nextRestartAt, DEFINITIONS };

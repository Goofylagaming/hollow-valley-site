"use strict";
// One small read for the Hollow Valley Companion (#30): server status, the next
// events and, when signed in, which friends are online. Names only; no Steam IDs.
const UPCOMING_MS = 24 * 3600000;

function serverPart(state) {
  if (!state || state.configured === false) return { known: false };
  return {
    known: state.stale !== true,
    online: state.online === true,
    playerCount: Number.isSafeInteger(state.playerCount) ? state.playerCount : null,
    maxPlayers: Number.isSafeInteger(state.maxPlayers) ? state.maxPlayers : null,
    checkedAt: state.lastChecked || null,
  };
}

function eventsPart(events, now) {
  return (Array.isArray(events) ? events : [])
    .filter((e) => e && typeof e.title === "string" && !["completed", "cancelled"].includes(e.status))
    .map((e) => ({ id: String(e.id), title: e.title.slice(0, 120), startTime: e.startTime, endTime: e.endTime || null, url: e.url || null, at: Date.parse(e.startTime) }))
    .filter((e) => Number.isFinite(e.at) && (e.at >= now - 3 * 3600000) && e.at <= now + UPCOMING_MS)
    .filter((e) => !e.endTime || Date.parse(e.endTime) >= now)
    .sort((a, b) => a.at - b.at)
    .slice(0, 5)
    .map(({ at, ...e }) => ({ ...e, live: at <= now }));
}

function friendsPart(state) {
  if (!state) return null;
  const friends = Array.isArray(state.friends) ? state.friends : [];
  return {
    online: friends.filter((f) => f && f.online === true).map((f) => String(f.username || "Friend").slice(0, 64)).sort((a, b) => a.localeCompare(b)),
    total: friends.length,
    incomingRequests: Array.isArray(state.incoming) ? state.incoming.length : 0,
  };
}

// Active loot drops (#51): id, region and coins only, for a desktop alert.
function lootPart(loot) {
  if (!loot || loot.enabled === false || !Array.isArray(loot.active)) return [];
  return loot.active.slice(0, 10).map((d) => ({ id: String(d.id), region: d.region ? String(d.region).slice(0, 60) : null, coins: Number.isSafeInteger(d.coins) ? d.coins : null }));
}

// Unread friend messages (1.5.0): count plus up to five short previews for alerts.
function messagesPart(m) {
  if (!m || !Number.isSafeInteger(m.unread)) return null;
  return {
    unread: m.unread,
    latest: (Array.isArray(m.latest) ? m.latest : []).slice(0, 5).map((x) => ({ id: Number(x.id), from: String(x.from || "A friend").slice(0, 64), preview: String(x.preview || "").slice(0, 120) })),
  };
}

// Discord presence (app 1.6.0): the public Discord application id, and your own
// species and growth while the server sees you in game (never a position).
function playingPart(status, steamId) {
  const c = (Array.isArray(status?.characters) ? status.characters : []).find((x) => String(x?.steamId) === String(steamId));
  if (!c) return null;
  const g = Number(c.growth);
  return { species: c.species ? String(c.species).slice(0, 40) : null, growthPct: Number.isFinite(g) ? Math.round(g <= 1.5 ? g * 100 : g) : null };
}

// Territory Wars (app 1.7.0): zone holders and attacks, for desktop alerts.
function territoryPart(t) {
  if (!t || !Array.isArray(t.zones)) return null;
  const label = (v) => (v ? String(v).slice(0, 80) : null);
  return {
    windowOpen: t.windowOpen === true,
    nextStart: t.nextStart || null,
    inGroup: Boolean(t.group),
    zones: t.zones.slice(0, 12).map((z) => ({
      key: String(z.key), name: label(z.name), holder: label(z.holder), mine: z.mine === true,
      attack: z.attack ? { id: Number(z.attack.id), status: String(z.attack.status), attacker: label(z.attack.attacker), side: z.attack.side || null } : null,
    })),
  };
}

function buildSummary({ status, events, friends, loot, messages, signedIn, steamId = null, playingStatus = null, discordClientId = null, territory = null, trades = null, now = Date.now() }) {
  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    signedIn: signedIn === true,
    server: serverPart(status),
    events: eventsPart(events, now),
    friends: signedIn ? friendsPart(friends) : null,
    lootDrops: lootPart(loot),
    messages: signedIn ? messagesPart(messages) : null,
    playing: signedIn && steamId ? playingPart(playingStatus || status, steamId) : null,
    trades: signedIn ? trades : null,
    territory: signedIn ? territoryPart(territory) : null,
    discord: /^\d{17,20}$/.test(String(discordClientId || "")) ? { clientId: String(discordClientId) } : null,
  };
}

module.exports = { buildSummary };

"use strict";

// In-game overlay data (roadmap #34). One small, signed-in call that an overlay
// window (the Windows companion, or /overlay on a second screen) polls every few
// seconds: the player's own dinosaur and position for a minimap, group members
// who chose to share their position, and which quick actions are available.
//
// Other players' positions are never included unless they are in the same
// website group AND switched "share my position with my group" on themselves.
//
// Off unless OVERLAY_ENABLED=1.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const { db } = require("../db");
const serverStatus = require("../services/serverStatus");
const groupsStore = require("../groupsStore");
const { toDetailedEntry } = require("./map");
const positionFeed = require("../services/voicePositionFeed");

// The voice position feed is about once a second; the server snapshot about every
// 15-30 s. Use the fast position when it is fresh, keep species and growth from the
// snapshot. Fast positions follow the same rule as before: only your own dinosaur and
// group members who both share are ever returned.
function fastFeed() {
  return positionFeed.freshState({ maxAgeMs: positionFeed.feedMaxAgeMs() });
}

db.exec(`
  CREATE TABLE IF NOT EXISTS overlay_prefs (
    steam_id TEXT PRIMARY KEY,
    share_with_group INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  );
`);

const router = express.Router();

function enabled(env = process.env) {
  return env.OVERLAY_ENABLED === "1";
}

function sharing(steamId) {
  return db.prepare("SELECT share_with_group FROM overlay_prefs WHERE steam_id=?").get(String(steamId))?.share_with_group === 1;
}

function groupMates(steamId) {
  try {
    const g = groupsStore.getState(steamId).current;
    if (!g) return { group: null, members: [] };
    return { group: { id: g.id, name: g.name }, members: (g.members || []).map((m) => String(m.steamId || m.steam_id || "")).filter((id) => id && id !== steamId) };
  } catch { return { group: null, members: [] }; }
}

function overlayState(steamId, { status = serverStatus.getState(), feed = fastFeed() } = {}) {
  const characters = Array.isArray(status.characters) ? status.characters : [];
  const fast = new Map((feed && Array.isArray(feed.characters) ? feed.characters : []).map((c) => [String(c.steamId), c.location]));
  const withFast = (c) => (fast.has(String(c.steamId)) ? { ...c, location: fast.get(String(c.steamId)) } : c);
  const bySteam = new Map(characters.map((c) => [String(c.steamId), withFast(c)]));
  const mine = bySteam.get(String(steamId));
  const { group, members } = groupMates(steamId);
  const shareMine = sharing(steamId);
  // A member shows only if they share; you see them only while you share too, so it's mutual.
  const mates = shareMine ? members.filter((id) => sharing(id)).map((id) => bySteam.get(id)).filter(Boolean)
    .map((c) => { const d = toDetailedEntry(c); return { name: d.name, species: d.species, growth: d.growth, position: d.position, grid: d.grid, region: d.region }; }) : [];
  return {
    enabled: true,
    online: Boolean(mine),
    me: mine ? toDetailedEntry(mine) : null,
    group,
    shareWithGroup: shareMine,
    groupMembers: mates,
    // Quick actions the overlay can offer as hotkeys; each has its own page and checks.
    actions: [
      { id: "dino-care", label: "Heal or unstuck", api: "/api/dino-care" },
      { id: "body-drop", label: "Body drop", page: "/bodydrop" },
      { id: "dino-storage", label: "Park or redeem", page: "/mydinos" },
      ...(group ? [{ id: "teleport", label: "Teleport to group", api: "/api/teleport" }] : []),
    ],
    serverOnline: Boolean(status.online),
    playerCount: status.playerCount || 0,
    sampledAt: (mine && fast.has(String(steamId)) && feed.voiceSampledAt) || status.lastChecked || null,
    positionSource: mine && fast.has(String(steamId)) ? "live" : "snapshot",
  };
}

router.get("/state", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!enabled()) return res.json({ enabled: false });
  if (!req.user.steam_id) return res.status(400).json({ error: "Sign in with Steam to use the overlay." });
  res.json(overlayState(String(req.user.steam_id)));
});

router.post("/share", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!enabled()) return res.status(503).json({ error: "The overlay is not available yet." });
  if (!req.user.steam_id) return res.status(400).json({ error: "Sign in with Steam first." });
  if (typeof req.body?.share !== "boolean") return res.status(400).json({ error: "Choose on or off." });
  db.prepare(`INSERT INTO overlay_prefs (steam_id, share_with_group, updated_at_ms) VALUES (?,?,?)
    ON CONFLICT(steam_id) DO UPDATE SET share_with_group=excluded.share_with_group, updated_at_ms=excluded.updated_at_ms`)
    .run(String(req.user.steam_id), req.body.share ? 1 : 0, Date.now());
  res.json({ shareWithGroup: req.body.share });
});

module.exports = router;
module.exports.overlayState = overlayState;

"use strict";

// Live pack check (roadmap #56).
//
// For the signed-in player only: which members of their website group are on
// the server within PACK_CHECK_RADIUS (Lat/Long units, default 15) of their
// dinosaur, counted by species and checked against the staff-PUBLISHED pack
// limits on /packs. No positions or names of anyone outside the group are used
// or returned; group members come back as names and species only.
//
// Off unless PACK_CHECK_ENABLED=1.
const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const serverStatus = require("../services/serverStatus");
const guides = require("../services/communityGuides");
const groupsStore = require("../groupsStore");
const { fromRconLocation } = require("../evrimaMap");

const species = guides.speciesList();
const byName = new Map(species.flatMap((s) => [[s.id.toLowerCase(), s.id], [s.name.toLowerCase(), s.id]]));

function enabled(env = process.env) { return env.PACK_CHECK_ENABLED === "1"; }
function radius(env = process.env) {
  const n = Number(env.PACK_CHECK_RADIUS);
  return Number.isFinite(n) && n >= 2 && n <= 100 ? n : 15;
}
function speciesId(name) {
  const key = String(name || "").toLowerCase().replace(/\s+/g, "");
  return byName.get(key) || byName.get(String(name || "").toLowerCase()) || null;
}
function latLong(c) {
  const { x, y } = fromRconLocation(c?.location);
  return Number.isFinite(x) && Number.isFinite(y) ? { lat: x / 1000, long: y / 1000 } : null;
}

function groupOf(steamId) {
  try {
    const g = groupsStore.getState(steamId).current;
    if (!g) return null;
    return { name: g.name, members: (g.members || []).map((m) => String(m.steamId || m.steam_id || "")).filter(Boolean) };
  } catch { return null; }
}

function packCheck(steamId, { status = serverStatus.getState(), env = process.env, policy = guides.publicState() } = {}) {
  const characters = Array.isArray(status.characters) ? status.characters : [];
  const bySteam = new Map(characters.map((c) => [String(c.steamId), c]));
  const me = bySteam.get(String(steamId));
  if (!me) return { online: false };
  const here = latLong(me);
  const group = groupOf(steamId);
  const r = radius(env);
  const nearby = [me];
  if (here && group) {
    for (const id of group.members) {
      if (id === String(steamId)) continue;
      const c = bySteam.get(id);
      const at = c && latLong(c);
      if (at && Math.hypot(at.lat - here.lat, at.long - here.long) <= r) nearby.push(c);
    }
  }
  const counts = new Map();
  for (const c of nearby) {
    const id = speciesId(c.species);
    const key = id || `unknown:${c.species}`;
    counts.set(key, { speciesId: id, species: c.species, count: (counts.get(key)?.count || 0) + 1 });
  }
  const doc = { rules: policy.rules || [], packs: policy.packs || [], compatibility: policy.compatibility || [] };
  const known = [...counts.values()].filter((s) => s.speciesId);
  const checks = known.map((s) => ({ species: s.species, count: s.count, ...guides.assessGroup(doc, { speciesA: s.speciesId, count: s.count }) }));
  for (let i = 0; i < known.length; i++) {
    for (let j = i + 1; j < known.length; j++) {
      checks.push({ species: `${known[i].species} + ${known[j].species}`, count: known[i].count + known[j].count,
        ...guides.assessGroup(doc, { speciesA: known[i].speciesId, speciesB: known[j].speciesId, count: known[i].count + known[j].count }) });
    }
  }
  return {
    online: true,
    published: Boolean(policy.published),
    radiusMetres: Math.round(r * 10),
    group: group ? group.name : null,
    nearby: nearby.map((c) => ({ name: String(c.name || ""), species: String(c.species || ""), you: String(c.steamId) === String(steamId) })),
    counts: [...counts.values()].map(({ species: name, count }) => ({ species: name, count })),
    checks,
  };
}

const router = express.Router();
router.get("/", requireAuth, (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!enabled()) return res.json({ enabled: false });
  if (!req.user.steam_id) return res.status(400).json({ error: "Link your Steam account to check your pack." });
  res.json({ enabled: true, ...packCheck(String(req.user.steam_id)) });
});

module.exports = { router, packCheck, enabled };

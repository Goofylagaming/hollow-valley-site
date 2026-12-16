"use strict";
// Pack voice (companion "later" item): hear your website group anywhere on the map.
// Both players must switch it on and be in the same group; the server then raises
// their voice gain for each other to PACK_GAIN, however far apart they are.
const { db } = require("../db");
const groupsStore = require("../groupsStore");

const { applyPack, PACK_GAIN } = require("./voicePackGains");

db.exec(`
  CREATE TABLE IF NOT EXISTS voice_pack_prefs (
    steam_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  );
`);

function isOn(steamId) {
  return db.prepare("SELECT enabled FROM voice_pack_prefs WHERE steam_id = ?").get(String(steamId))?.enabled === 1;
}

function setOn(steamId, enabled, now = Date.now()) {
  db.prepare(`INSERT INTO voice_pack_prefs (steam_id, enabled, updated_at_ms) VALUES (?,?,?)
    ON CONFLICT(steam_id) DO UPDATE SET enabled = excluded.enabled, updated_at_ms = excluded.updated_at_ms`)
    .run(String(steamId), enabled ? 1 : 0, now);
}

function group(steamId) {
  try {
    const g = groupsStore.getState(steamId).current;
    if (!g) return null;
    const members = (g.members || []).map((m) => String(m.steamId || m.steam_id || "")).filter((id) => /^\d{17}$/.test(id));
    return { id: g.id, name: g.name, members };
  } catch { return null; }
}

// Group members who hear you anywhere: only when you and they both switched pack voice on.
function mates(steamId) {
  const me = String(steamId);
  if (!isOn(me)) return new Set();
  const g = group(me);
  if (!g) return new Set();
  return new Set(g.members.filter((id) => id !== me && isOn(id)));
}

function state(steamId) {
  const g = group(steamId);
  const on = isOn(steamId);
  return {
    enabled: on,
    group: g ? { name: g.name, size: g.members.length } : null,
    // How many group members have it on too (a count, no names).
    matesOn: g ? g.members.filter((id) => id !== String(steamId) && isOn(id)).length : 0,
  };
}

module.exports = { isOn, setOn, mates, state, applyPack, PACK_GAIN };

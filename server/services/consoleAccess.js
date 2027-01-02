"use strict";

// Console staff team (roadmap #37). The owner can let named helpers use parts
// of the owner console. Every grant is a fixed permission from PERMISSIONS, never
// a free-form string, and every staff action is written to the console audit log.
//
// Off unless CONSOLE_STAFF_ENABLED=1: while off, only OWNER_STEAM_ID can open
// the console, exactly as before. Finance and money pages stay owner-only either way.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const { isFinanceOwner } = require("../middleware/requireFinanceOwner");

const STEAM_ID = /^\d{17}$/;

// Every permission the console knows about. The owner has all of them.
const PERMISSIONS = Object.freeze({
  "players.view": "See the player list, bans and strikes",
  "players.message": "Send private messages and server messages",
  "players.kick": "Kick players",
  "help.respond": "Answer !helpme in game: teleport to and unstuck players who asked for help",
  "players.teleport": "Teleport to any player and unstuck anyone in game",
  "players.slay": "Slay a player's dinosaur in game",
  "strikes.manage": "Give and remove strikes",
  "bans.manage": "Ban and unban players",
  "server.save": "Save the world",
  "server.restart": "Restart the server and wipe corpses",
  "settings.edit": "Change growth, AI and other game settings",
  "ai.events": "Start and stop AI events and spawns",
  "backups.manage": "Run and restore game save backups",
  "streamers.manage": "Approve streamers for the streamer program",
  "audit.view": "Read the staff action log",
  "chat.moderate": "Hide messages in the website chat",
  "events.loot": "Place and cancel map loot drops",
  "contests.manage": "Run skin contests and review entries",
  "codes.manage": "Create and stop creator codes that give Valley Coin",
  "applications.review": "Read and decide staff applications",
  "guides.edit": "Write and publish dino guides",
  "world.rules": "Manage the dino ladder, zones, species caps, spawn and arena points, Arena Nights and seasons",
  "world.review": "Review AFK and cheat flags, zone flags and the damage log",
  "settings.all": "Edit every Game.ini setting in the full settings editor",
});

// Presets the owner picks from; a custom list is also allowed.
const ROLES = Object.freeze({
  mentor: ["players.view", "players.message", "help.respond"],
  helper: ["players.view", "players.message", "strikes.manage", "chat.moderate"],
  moderator: ["players.view", "players.message", "players.kick", "strikes.manage", "bans.manage", "server.save",
    "chat.moderate", "guides.edit", "help.respond", "players.teleport", "players.slay", "world.review"],
  admin: ["players.view", "players.message", "players.kick", "strikes.manage", "bans.manage", "server.save",
    "server.restart", "ai.events", "streamers.manage", "audit.view", "chat.moderate", "events.loot", "contests.manage", "codes.manage",
    "applications.review", "guides.edit", "help.respond", "players.teleport", "players.slay", "world.rules", "world.review"],
});

// Which permission each existing console job needs.
const ACTION_PERMISSIONS = Object.freeze({
  restart: "server.restart",
  restart_now: "server.restart",
  wipe_corpses: "server.restart",
  save: "server.save",
  announce: "players.message",
  direct_message: "players.message",
  kick: "players.kick",
  set_growth: "settings.edit",
  set_ai_density: "settings.edit",
  set_ai_spawning: "settings.edit",
  set_ai_spawn_interval: "settings.edit",
  disable_ai_classes: "settings.edit",
  set_game_ini: "settings.all",
  restore_game_ini: "settings.all",
  wild_ai: "ai.events",
  aievent_start: "ai.events",
  aievent_status: "ai.events",
  aievent_stop: "ai.events",
  aievent_killall: "ai.events",
  ai_spawn: "ai.events",
  ai_boss: "ai.events",
  deino_land: "ai.events",
  wild_groups: "ai.events",
  herd_event: "ai.events",
  ai_species: "ai.events",
  deino_water: "ai.events",
  spawn_point: "ai.events",
  ai_packs: "ai.events",
  ai_test: "ai.events",
  backup_saves: "backups.manage",
  restore_saves: "backups.manage",
  sync_vips: "settings.edit",
});

db.exec(`
  CREATE TABLE IF NOT EXISTS console_staff (
    steam_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL,
    permissions_json TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at_ms INTEGER NOT NULL,
    removed_at_ms INTEGER
  );
  CREATE TABLE IF NOT EXISTS console_duty (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    on_at_ms INTEGER NOT NULL,
    off_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_console_duty_open ON console_duty (steam_id, off_at_ms);
  CREATE TABLE IF NOT EXISTS console_audit (
    id TEXT PRIMARY KEY,
    at_ms INTEGER NOT NULL,
    actor_steam_id TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    target_steam_id TEXT,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_console_audit_time ON console_audit (at_ms DESC);
`);

function staffEnabled(env = process.env) {
  return env.CONSOLE_STAFF_ENABLED === "1";
}

function reject(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function cleanName(value) {
  const name = String(value == null ? "" : value).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 40);
  if (!name) reject("A display name is required.");
  return name;
}

function cleanPermissions(role, list) {
  if (Object.prototype.hasOwnProperty.call(ROLES, role)) return [...ROLES[role]];
  if (role !== "custom") reject("Choose mentor, helper, moderator, admin or custom.");
  const picked = [...new Set((Array.isArray(list) ? list : []).map(String))];
  if (!picked.length) reject("Choose at least one permission.");
  for (const p of picked) if (!Object.prototype.hasOwnProperty.call(PERMISSIONS, p)) reject(`Unknown permission: ${p}`);
  return picked;
}

function staffRow(steamId) {
  if (!STEAM_ID.test(String(steamId || ""))) return null;
  return db.prepare("SELECT * FROM console_staff WHERE steam_id=? AND removed_at_ms IS NULL").get(String(steamId)) || null;
}

function publicStaff(row) {
  const onDuty = db.prepare("SELECT on_at_ms FROM console_duty WHERE steam_id=? AND off_at_ms IS NULL ORDER BY on_at_ms DESC LIMIT 1").get(row.steam_id);
  return {
    steamId: row.steam_id,
    name: row.display_name,
    role: row.role,
    permissions: JSON.parse(row.permissions_json),
    addedAt: new Date(row.added_at_ms).toISOString(),
    onDutySince: onDuty ? new Date(onDuty.on_at_ms).toISOString() : null,
  };
}

// Who is asking, and what they may do. Returns null for anyone without access.
function accessFor(user, env = process.env) {
  if (isFinanceOwner(user, env)) {
    return { steamId: String(user.steam_id), owner: true, role: "owner", permissions: Object.keys(PERMISSIONS) };
  }
  if (!staffEnabled(env)) return null;
  const row = staffRow(user?.steam_id);
  if (!row) return null;
  return { steamId: row.steam_id, owner: false, role: row.role, permissions: JSON.parse(row.permissions_json) };
}

function can(access, permission) {
  return Boolean(access && (access.owner || access.permissions.includes(permission)));
}

// Express gate. Anyone without access sees a plain 404, like the finance gate,
// so the console's existence is never confirmed to them.
function requireConsole(permission = null) {
  return (req, res, next) => {
    res.set("Cache-Control", "private, no-store, max-age=0");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("Vary", "Cookie");
    const access = accessFor(req.user);
    if (!access) return res.status(404).json({ error: "Not found" });
    if (permission && !can(access, permission)) {
      return res.status(403).json({ error: "Your console role does not include this." });
    }
    req.consoleAccess = access;
    return next();
  };
}

function audit(access, action, { target = null, detail = null } = {}) {
  db.prepare(`INSERT INTO console_audit (id, at_ms, actor_steam_id, actor_role, action, target_steam_id, detail)
    VALUES (?,?,?,?,?,?,?)`).run(
    randomUUID(), Date.now(), String(access?.steamId || "system"), String(access?.role || "system"),
    String(action).slice(0, 60), STEAM_ID.test(String(target || "")) ? String(target) : null,
    detail == null ? null : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 500));
}

function auditLog({ limit = 100, actor = null } = {}) {
  const n = Math.max(1, Math.min(500, Number(limit) || 100));
  const rows = actor && STEAM_ID.test(String(actor))
    ? db.prepare("SELECT * FROM console_audit WHERE actor_steam_id=? ORDER BY at_ms DESC LIMIT ?").all(String(actor), n)
    : db.prepare("SELECT * FROM console_audit ORDER BY at_ms DESC LIMIT ?").all(n);
  return rows.map((r) => ({
    at: new Date(r.at_ms).toISOString(), actor: r.actor_steam_id, role: r.actor_role,
    action: r.action, target: r.target_steam_id, detail: r.detail,
  }));
}

function listStaff() {
  return db.prepare("SELECT * FROM console_staff WHERE removed_at_ms IS NULL ORDER BY added_at_ms ASC").all().map(publicStaff);
}

function addStaff(access, { steamId, name, role, permissions }) {
  if (!access?.owner) reject("Only the owner can change the staff team.", 403);
  const id = String(steamId || "").trim();
  if (!STEAM_ID.test(id)) reject("A valid 17-digit Steam ID is required.");
  if (id === access.steamId) reject("The owner already has every permission.");
  const perms = cleanPermissions(String(role || ""), permissions);
  const displayName = cleanName(name);
  db.prepare(`INSERT INTO console_staff (steam_id, display_name, role, permissions_json, added_by, added_at_ms, removed_at_ms)
    VALUES (?,?,?,?,?,?,NULL)
    ON CONFLICT(steam_id) DO UPDATE SET display_name=excluded.display_name, role=excluded.role,
      permissions_json=excluded.permissions_json, added_by=excluded.added_by, added_at_ms=excluded.added_at_ms, removed_at_ms=NULL`)
    .run(id, displayName, String(role), JSON.stringify(perms), access.steamId, Date.now());
  audit(access, "staff_set", { target: id, detail: { role, permissions: perms } });
  return publicStaff(staffRow(id));
}

function removeStaff(access, steamId) {
  if (!access?.owner) reject("Only the owner can change the staff team.", 403);
  const row = staffRow(steamId);
  if (!row) reject("That person is not on the staff team.", 404);
  const now = Date.now();
  db.prepare("UPDATE console_staff SET removed_at_ms=? WHERE steam_id=?").run(now, row.steam_id);
  db.prepare("UPDATE console_duty SET off_at_ms=? WHERE steam_id=? AND off_at_ms IS NULL").run(now, row.steam_id);
  audit(access, "staff_removed", { target: row.steam_id });
  return true;
}

function setDuty(access, on) {
  if (!access) reject("Not found", 404);
  const now = Date.now();
  const open = db.prepare("SELECT id FROM console_duty WHERE steam_id=? AND off_at_ms IS NULL").get(access.steamId);
  if (on && !open) {
    db.prepare("INSERT INTO console_duty (id, steam_id, on_at_ms) VALUES (?,?,?)").run(randomUUID(), access.steamId, now);
    audit(access, "duty_on");
  } else if (!on && open) {
    db.prepare("UPDATE console_duty SET off_at_ms=? WHERE id=?").run(now, open.id);
    audit(access, "duty_off");
  }
  return dutyBoard();
}

// Who is on duty now, and each person's hours over the last 7 days.
function dutyBoard({ now = Date.now() } = {}) {
  const since = now - 7 * 24 * 3600_000;
  const rows = db.prepare("SELECT steam_id, on_at_ms, off_at_ms FROM console_duty WHERE off_at_ms IS NULL OR off_at_ms >= ?").all(since);
  const hours = new Map();
  const onNow = [];
  for (const r of rows) {
    const start = Math.max(r.on_at_ms, since);
    const end = r.off_at_ms == null ? now : r.off_at_ms;
    hours.set(r.steam_id, (hours.get(r.steam_id) || 0) + Math.max(0, end - start) / 3600_000);
    if (r.off_at_ms == null) onNow.push({ steamId: r.steam_id, since: new Date(r.on_at_ms).toISOString() });
  }
  return {
    onDuty: onNow,
    weekHours: [...hours.entries()].map(([steamId, h]) => ({ steamId, hours: Math.round(h * 10) / 10 })),
  };
}

module.exports = {
  PERMISSIONS, ROLES, ACTION_PERMISSIONS,
  staffEnabled, accessFor, can, requireConsole,
  audit, auditLog, listStaff, addStaff, removeStaff, setDuty, dutyBoard,
};

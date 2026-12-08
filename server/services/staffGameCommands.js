"use strict";

// In-game staff commands (mentor and moderator roles).
//
// The Isle: Evrima only has one in-game role: Steam IDs in Game.ini's
// AdminsSteamIDs get the whole admin panel. Smaller roles are built here:
//   1. The VPS management agent (v0.8+) reads new "!" chat lines from the game
//      log and posts them to /api/binarylane-management/staff-chat.
//   2. This service checks the sender against the console staff team (#37,
//      consoleAccess) and its fixed permissions.
//   3. Allowed commands become ordinary management jobs (private message, kick,
//      announce) or the agent's staff_teleport / staff_unstuck / staff_slay jobs,
//      which it hands to the AdminActions mod.
// Every staff command is written to the console audit log.
//
// Off unless STAFF_GAME_COMMANDS_ENABLED=1. Staff other than the owner also
// need CONSOLE_STAFF_ENABLED=1 (the staff team switch).
const { db } = require("../db");
const consoleAccess = require("./consoleAccess");

const STEAM_ID = /^\d{17}$/;
const HELP_OPEN_MS = 15 * 60_000;
const HELPME_COOLDOWN_MS = 3 * 60_000;
const MAX_OPEN_HELP = 25;
const ACTOR_LIMIT = 8; // commands per minute per staff member
const NAME_MEMORY_MS = 12 * 3600_000;
const NON_OWNER_MAX_BAN_MIN = 30 * 24 * 60;

db.exec(`
  CREATE TABLE IF NOT EXISTS staff_chat_seen (
    id TEXT PRIMARY KEY,
    at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_help_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    steam_id TEXT NOT NULL,
    player_name TEXT,
    note TEXT,
    created_at_ms INTEGER NOT NULL,
    claimed_by TEXT,
    claimed_at_ms INTEGER,
    closed_at_ms INTEGER,
    closed_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_staff_help_open ON staff_help_requests (closed_at_ms, created_at_ms);
  CREATE TABLE IF NOT EXISTS staff_seen_names (
    steam_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    seen_at_ms INTEGER NOT NULL
  );
`);

function enabled(env = process.env) {
  return env.STAFF_GAME_COMMANDS_ENABLED === "1";
}

function clean(value, max) {
  return String(value == null ? "" : value).replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// RCON private messages and kicks use "steamId,text", so commas are swapped out.
function rconText(value, max = 200) {
  return clean(value, max).replace(/,/g, " -");
}

// What each command needs. "help" means: help.respond for a player with an open
// !helpme request, otherwise the permission named after it.
const COMMANDS = Object.freeze({
  helpme: { anyone: true, usage: "!helpme [what you need]" },
  staff: { anyone: true, usage: "!staff" },
  helps: { permission: "help.respond", usage: "!helps" },
  done: { permission: "help.respond", usage: "!done <#>" },
  goto: { permission: "players.teleport", help: true, usage: "!goto <# | name | Steam ID>" },
  tp: { alias: "goto" },
  unstuck: { permission: "players.teleport", help: true, usage: "!unstuck <# | name | Steam ID>" },
  pm: { permission: "players.message", usage: "!pm <name> <message>" },
  announce: { permission: "players.message", usage: "!announce <message>" },
  kick: { permission: "players.kick", usage: "!kick <name> [reason]" },
  slay: { permission: "players.slay", usage: "!slay <name> <reason>" },
  warn: { permission: "strikes.manage", usage: "!warn <name> <reason>" },
  ban: { permission: "bans.manage", usage: "!ban <name> <30m|2h|1d|7d|perm> <reason>" },
});

function commandSpec(name) {
  const spec = Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : null;
  return spec?.alias ? { ...COMMANDS[spec.alias], name: spec.alias } : spec ? { ...spec, name } : null;
}

function parseCommand(message) {
  const m = /^\s*!([a-z]{2,12})(?:\s+(.*))?$/i.exec(String(message || ""));
  if (!m) return null;
  const spec = commandSpec(m[1].toLowerCase());
  if (!spec) return null;
  return { name: spec.name, spec, rest: clean(m[2] || "", 200) };
}

function parseDuration(token) {
  const t = String(token || "").toLowerCase();
  if (t === "perm" || t === "permanent") return 0;
  const m = /^(\d{1,4})(m|h|d)$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]) * ({ m: 1, h: 60, d: 1440 })[m[2]];
  return n >= 1 ? n : null;
}

function rememberName(steamId, name, now) {
  if (!STEAM_ID.test(steamId) || !name) return;
  db.prepare(`INSERT INTO staff_seen_names (steam_id, name, seen_at_ms) VALUES (?,?,?)
    ON CONFLICT(steam_id) DO UPDATE SET name=excluded.name, seen_at_ms=excluded.seen_at_ms`).run(steamId, name, now);
}

function onlineList(getOnline) {
  let list = [];
  try { list = typeof getOnline === "function" ? getOnline() : []; } catch { list = []; }
  return (Array.isArray(list) ? list : []).map((p) => ({
    steamId: String(p?.steamId ?? p?.SteamId ?? p?.PlayerID ?? "").trim(),
    name: clean(p?.name ?? p?.Name ?? "", 60),
  })).filter((p) => STEAM_ID.test(p.steamId));
}

function openHelp(now) {
  return db.prepare("SELECT * FROM staff_help_requests WHERE closed_at_ms IS NULL AND created_at_ms >= ? ORDER BY id ASC")
    .all(now - HELP_OPEN_MS);
}

function openHelpFor(steamId, now) {
  return db.prepare(`SELECT * FROM staff_help_requests WHERE steam_id=? AND closed_at_ms IS NULL AND created_at_ms >= ?
    ORDER BY id DESC LIMIT 1`).get(steamId, now - HELP_OPEN_MS) || null;
}

function displayName(steamId, online) {
  const live = online.find((p) => p.steamId === steamId && p.name);
  if (live) return live.name;
  const row = db.prepare("SELECT name FROM staff_seen_names WHERE steam_id=?").get(steamId);
  return row?.name || steamId;
}

// "#12"/"12" -> open help request, 17 digits -> Steam ID, otherwise a name that
// matches exactly or uniquely among online players and recently seen names.
function resolveTarget(token, { online, now }) {
  const t = clean(token, 60);
  if (!t) return { error: "Say who: a help number, a name or a Steam ID." };
  const helpNo = /^#?(\d{1,6})$/.exec(t);
  if (helpNo && !STEAM_ID.test(t)) {
    const row = db.prepare("SELECT * FROM staff_help_requests WHERE id=?").get(Number(helpNo[1]));
    if (!row || row.closed_at_ms != null || row.created_at_ms < now - HELP_OPEN_MS) {
      return { error: `Help request #${helpNo[1]} is not open.` };
    }
    return { steamId: row.steam_id, name: row.player_name || row.steam_id, help: row };
  }
  if (STEAM_ID.test(t)) return { steamId: t, name: displayName(t, online) };
  const pool = new Map();
  for (const row of db.prepare("SELECT steam_id, name FROM staff_seen_names WHERE seen_at_ms >= ?").all(now - NAME_MEMORY_MS)) {
    pool.set(row.steam_id, row.name);
  }
  for (const p of online) if (p.name) pool.set(p.steamId, p.name);
  const needle = t.toLowerCase();
  const entries = [...pool.entries()];
  const exact = entries.filter(([, n]) => n.toLowerCase() === needle);
  const partial = exact.length ? exact : entries.filter(([, n]) => n.toLowerCase().includes(needle));
  if (partial.length === 1) return { steamId: partial[0][0], name: partial[0][1] };
  if (!partial.length) return { error: `No player found called "${t}". Try their Steam ID.` };
  return { error: `Several players match "${t}": ${partial.slice(0, 4).map(([, n]) => n).join(" / ")}. Type more of the name.` };
}

function splitFirst(rest) {
  const m = /^(\S+)(?:\s+(.*))?$/.exec(rest || "");
  return m ? [m[1], m[2] || ""] : ["", ""];
}

function recentCommandCount(actor, now) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM console_audit WHERE actor_steam_id=? AND action LIKE 'game_%' AND at_ms >= ?`)
    .get(actor, now - 60_000);
  return row?.n || 0;
}

function helpResponders(online) {
  const staff = consoleAccess.staffEnabled() ? consoleAccess.listStaff() : [];
  const ids = new Set(staff.filter((s) => s.permissions.includes("help.respond") || s.permissions.includes("players.teleport"))
    .map((s) => s.steamId));
  const owner = String(process.env.OWNER_STEAM_ID || "");
  if (STEAM_ID.test(owner)) ids.add(owner);
  return online.filter((p) => ids.has(p.steamId)).map((p) => p.steamId);
}

function commandsFor(access) {
  if (!access) return ["!helpme [what you need]"];
  const mentor = consoleAccess.can(access, "help.respond");
  return Object.values(COMMANDS)
    .filter((spec) => !spec.alias && !spec.anyone)
    .filter((spec) => consoleAccess.can(access, spec.permission) || (spec.help && mentor))
    .map((spec) => spec.usage);
}

// Handles one chat command. `queue(action, params)` creates a management job.
function runCommand({ actor, actorName, cmd, access, online, now, queue, bans }) {
  const reply = (text) => queue("direct_message", { steamId: actor, message: rconText(text) });
  const log = (action, target, detail) => consoleAccess.audit(
    access || { steamId: actor, role: "player" }, "game_" + action, { target, detail });

  if (cmd.name === "helpme") {
    const existing = openHelpFor(actor, now);
    if (existing) return reply(`Your help request #${existing.id} is still open. A mentor will reach you soon.`);
    const last = db.prepare("SELECT created_at_ms FROM staff_help_requests WHERE steam_id=? ORDER BY id DESC LIMIT 1").get(actor);
    if (last && now - last.created_at_ms < HELPME_COOLDOWN_MS) return reply("Please wait a few minutes before asking again.");
    if (openHelp(now).length >= MAX_OPEN_HELP) return reply("Staff are busy right now. Please ask in Discord.");
    const note = clean(cmd.rest, 120);
    const id = db.prepare(`INSERT INTO staff_help_requests (steam_id, player_name, note, created_at_ms) VALUES (?,?,?,?)`)
      .run(actor, actorName || null, note || null, now).lastInsertRowid;
    const responders = helpResponders(online).filter((s) => s !== actor);
    for (const staffId of responders) {
      queue("direct_message", { steamId: staffId,
        message: rconText(`Help #${id} from ${actorName || actor}${note ? ": " + note : ""}. Type !goto ${id}`) });
    }
    log("helpme", actor, { id: Number(id), note });
    return reply(responders.length
      ? `Help request #${id} sent to ${responders.length} staff online. Stay where you are.`
      : `Help request #${id} saved, but no mentors are online right now. You can also ask in Discord.`);
  }

  if (cmd.name === "staff") {
    if (!access) return reply("Need help? Type !helpme and a mentor will come to you.");
    // Private messages are cut at 200 characters, so the list goes out in parts.
    const parts = [];
    let current = `Your role: ${access.role}. Commands:`;
    for (const usage of commandsFor(access)) {
      if ((current + " " + usage).length > 190) { parts.push(current); current = usage; }
      else current += (current.endsWith(":") ? " " : " | ") + usage;
    }
    parts.push(current);
    for (const part of parts.slice(0, 4)) reply(part);
    return null;
  }

  if (!access) return reply("That command is for staff only.");
  const allowed = consoleAccess.can(access, cmd.spec.permission);
  const mayHelp = cmd.spec.help && consoleAccess.can(access, "help.respond");
  if (!allowed && !mayHelp) return reply(`Your role (${access.role}) can't use !${cmd.name}.`);
  if (!access.owner && recentCommandCount(actor, now) >= ACTOR_LIMIT) return reply("Slow down: too many staff commands this minute.");

  if (cmd.name === "helps") {
    const rows = openHelp(now);
    log("helps", null, { open: rows.length });
    if (!rows.length) return reply("No open help requests.");
    return reply(rows.slice(0, 6).map((r) => `#${r.id} ${r.player_name || r.steam_id} (${Math.max(0, Math.round((now - r.created_at_ms) / 60_000))}m${r.claimed_by ? ", taken" : ""})`).join(" | "));
  }

  if (cmd.name === "done") {
    const [token] = splitFirst(cmd.rest);
    const n = /^#?(\d{1,6})$/.exec(token);
    if (!n) return reply(`Usage: ${cmd.spec.usage}`);
    const row = db.prepare("SELECT * FROM staff_help_requests WHERE id=? AND closed_at_ms IS NULL").get(Number(n[1]));
    if (!row) return reply(`Help request #${n[1]} is not open.`);
    db.prepare("UPDATE staff_help_requests SET closed_at_ms=?, closed_by=? WHERE id=?").run(now, actor, row.id);
    log("help_done", row.steam_id, { id: row.id });
    return reply(`Closed help request #${row.id}.`);
  }

  if (cmd.name === "announce") {
    const text = rconText(cmd.rest, 200);
    if (!text) return reply(`Usage: ${cmd.spec.usage}`);
    queue("announce", { message: text });
    log("announce", null, { message: text });
    return reply("Announcement sent.");
  }

  const [targetToken, remainder] = splitFirst(cmd.rest);
  if (!targetToken) return reply(`Usage: ${cmd.spec.usage}`);
  const target = resolveTarget(targetToken, { online, now });
  if (target.error) return reply(target.error);
  if (target.steamId === actor && cmd.name !== "unstuck") return reply("You can't use that on yourself.");

  if (cmd.spec.help && !allowed) {
    // Mentor path: only players who asked for help in the last 15 minutes.
    const help = target.help || openHelpFor(target.steamId, now);
    if (!help) return reply(`${target.name} has no open help request. Mentors can only reach players who typed !helpme.`);
    if (!help.claimed_by) db.prepare("UPDATE staff_help_requests SET claimed_by=?, claimed_at_ms=? WHERE id=?").run(actor, now, help.id);
  } else if (target.help && !target.help.claimed_by) {
    db.prepare("UPDATE staff_help_requests SET claimed_by=?, claimed_at_ms=? WHERE id=?").run(actor, now, target.help.id);
  }

  if (cmd.name === "goto") {
    queue("staff_teleport", { steamId: actor, targetSteamId: target.steamId });
    try { require("./worldWatch").noteTeleport(actor, "staff-goto"); } catch { /* best effort */ }
    log("goto", target.steamId, { name: target.name });
    return reply(`Teleporting you to ${target.name}...`);
  }
  if (cmd.name === "unstuck") {
    queue("staff_unstuck", { steamId: target.steamId });
    log("unstuck", target.steamId, { name: target.name });
    if (target.steamId !== actor) queue("direct_message", { steamId: target.steamId, message: "A staff member is moving your dinosaur to a safe spot nearby." });
    return reply(`Unstuck sent for ${target.name}.`);
  }
  if (cmd.name === "pm") {
    const text = rconText(remainder, 180);
    if (!text) return reply(`Usage: ${cmd.spec.usage}`);
    queue("direct_message", { steamId: target.steamId, message: rconText(`[Staff ${actorName || "member"}] ${text}`) });
    log("pm", target.steamId, { message: text });
    return reply(`Message sent to ${target.name}.`);
  }
  if (cmd.name === "kick") {
    const reason = rconText(remainder || "Kicked by staff", 100);
    queue("kick", { steamId: target.steamId, reason });
    log("kick", target.steamId, { name: target.name, reason });
    return reply(`Kick sent for ${target.name}.`);
  }
  if (cmd.name === "slay") {
    const reason = clean(remainder, 120);
    if (!reason) return reply(`Give a reason: ${cmd.spec.usage}`);
    queue("staff_slay", { steamId: target.steamId });
    queue("direct_message", { steamId: target.steamId, message: rconText(`Your dinosaur was slain by staff: ${reason}`) });
    log("slay", target.steamId, { name: target.name, reason });
    return reply(`Slay sent for ${target.name}.`);
  }
  if (cmd.name === "warn") {
    const reason = clean(remainder, 200);
    if (!reason) return reply(`Give a reason: ${cmd.spec.usage}`);
    let result;
    try { result = bans.strike({ steamId: target.steamId, reason, by: actor }); }
    catch (e) { return reply(e?.status === 503 ? "Warnings are switched off on the website." : "Could not save the warning."); }
    queue("direct_message", { steamId: target.steamId,
      message: rconText(`Warning from staff: ${reason}. Active warnings: ${result.activeStrikes}.`) });
    if (result.autoBan) queue("kick", { steamId: target.steamId, reason: rconText(`Banned after ${result.activeStrikes} warnings`, 100) });
    log("warn", target.steamId, { name: target.name, reason, activeStrikes: result.activeStrikes, autoBan: Boolean(result.autoBan) });
    return reply(`Warning given to ${target.name} (${result.activeStrikes} active)${result.autoBan ? "; they reached a ban step and were banned" : ""}.`);
  }
  if (cmd.name === "ban") {
    const [lengthToken, reasonText] = splitFirst(remainder);
    const minutes = parseDuration(lengthToken);
    const reason = clean(reasonText, 200);
    if (minutes == null || !reason) return reply(`Usage: ${cmd.spec.usage}`);
    if (!access.owner && (minutes === 0 || minutes > NON_OWNER_MAX_BAN_MIN)) return reply("Staff bans can be up to 30 days. Ask the owner for longer or permanent bans.");
    try { bans.ban({ steamId: target.steamId, playerName: target.name !== target.steamId ? target.name : null, reason, minutes, by: actor }); }
    catch (e) { return reply(e?.status === 503 ? "Bans are switched off on the website." : "Could not save the ban."); }
    queue("kick", { steamId: target.steamId, reason: rconText(`Banned: ${reason}`, 100) });
    log("ban", target.steamId, { name: target.name, reason, minutes });
    return reply(`${target.name} banned for ${minutes === 0 ? "good" : lengthToken}.`);
  }
  return reply("Unknown command.");
}

// Entry point for the agent's chat lines. Returns how many lines were new.
function receiveChat(lines, { queue, getOnline, bans = require("./playerBans"), now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return { enabled: false, accepted: 0, commands: 0 };
  const list = Array.isArray(lines) ? lines.slice(0, 50) : [];
  const online = onlineList(getOnline);
  db.prepare("DELETE FROM staff_chat_seen WHERE at_ms < ?").run(now - 24 * 3600_000);
  let accepted = 0;
  let commands = 0;
  for (const raw of list) {
    const id = String(raw?.id || "");
    const actor = String(raw?.steamId || "");
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(id) || !STEAM_ID.test(actor)) continue;
    if (db.prepare("SELECT 1 FROM staff_chat_seen WHERE id=?").get(id)) continue;
    db.prepare("INSERT INTO staff_chat_seen (id, at_ms) VALUES (?,?)").run(id, now);
    accepted += 1;
    const actorName = clean(raw?.name, 60).replace(/^\[GROUP-[^\]]*\]\s*/, "");
    rememberName(actor, actorName, now);
    const cmd = parseCommand(raw?.message);
    if (!cmd) continue;
    commands += 1;
    const access = consoleAccess.accessFor({ steam_id: actor }, env);
    try {
      runCommand({ actor, actorName, cmd, access, online, now, queue: (a, p) => queue(a, p, actor), bans });
    } catch (error) {
      console.warn("[staff-game-commands] command failed:", cmd.name, error?.message);
    }
  }
  return { enabled: true, accepted, commands };
}

module.exports = { enabled, receiveChat, parseCommand, parseDuration, COMMANDS, HELP_OPEN_MS };

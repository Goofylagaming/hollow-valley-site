"use strict";

// Earned profile titles in Discord (roadmap #1). The title a player selects on
// the website is mirrored as a Discord role with the same name, so it shows in
// the member list and on their Discord profile. Only one title role at a time;
// choosing "no title" removes it.
//
// Setup: create one role per title in the Discord server, named exactly like
// the title (e.g. "Valley Veteran"), below the bot's own role. Roles are found
// by name; DISCORD_TITLE_ROLE_IDS (JSON {"valley-veteran":"<roleId>"}) can pin
// IDs instead. Off unless DISCORD_TITLE_ROLES_ENABLED=1. Uses the existing
// DISCORD_ROLE_BOT_TOKEN and DISCORD_GUILD_ID.

const { db } = require("../db");
const membership = require("./discordMembership");
const { TITLES } = require("./profileTitles");

function enabled(env = process.env) {
  return /^(1|true|yes)$/i.test(String(env.DISCORD_TITLE_ROLES_ENABLED || "").trim()) && Boolean(membership.configuration(env));
}

function pinnedRoleIds(env = process.env) {
  try {
    const parsed = JSON.parse(String(env.DISCORD_TITLE_ROLE_IDS || "{}"));
    return Object.fromEntries(Object.entries(parsed || {}).filter(([id, role]) =>
      TITLES.some((t) => t.id === id) && /^\d{15,22}$/.test(String(role))).map(([id, role]) => [id, String(role)]));
  } catch {
    return {};
  }
}

let cache = { at: 0, map: null };
async function titleRoleIds({ env = process.env, request = membership._test.discordRequest, now = Date.now() } = {}) {
  const pinned = pinnedRoleIds(env);
  if (TITLES.every((t) => pinned[t.id])) return pinned;
  if (!cache.map || now - cache.at > 10 * 60 * 1000) {
    const { guildId } = membership.configuration(env);
    const roles = await request(`/guilds/${guildId}/roles`, {}, env);
    const byName = new Map((Array.isArray(roles) ? roles : []).map((r) => [String(r.name).trim().toLowerCase(), String(r.id)]));
    cache = { at: now, map: Object.fromEntries(TITLES.map((t) => [t.id, byName.get(t.name.toLowerCase()) || null]).filter(([, id]) => id)) };
  }
  return { ...cache.map, ...pinned };
}

async function syncTitleRoleForSteam(steamId, { env = process.env, request = membership._test.discordRequest, now = Date.now() } = {}) {
  if (!enabled(env)) return { skipped: true, reason: "disabled" };
  if (!/^\d{17}$/.test(String(steamId || ""))) return { skipped: true, reason: "no-steam" };
  const user = db.prepare("SELECT discord_id FROM users WHERE steam_id = ?").get(String(steamId));
  const discordId = String(user?.discord_id || "");
  if (!/^\d{15,22}$/.test(discordId)) return { skipped: true, reason: "no-discord" };
  const selected = db.prepare("SELECT title_id FROM profile_title_choices WHERE steam_id = ?").get(String(steamId))?.title_id || null;
  const roleIds = await titleRoleIds({ env, request, now });
  const { guildId } = membership.configuration(env);
  let member;
  try {
    member = await request(`/guilds/${guildId}/members/${discordId}`, {}, env);
  } catch (error) {
    if (error.code === "DISCORD_MEMBER_UNAVAILABLE") return { skipped: true, reason: "not-in-guild" };
    throw error;
  }
  const current = new Set(Array.isArray(member?.roles) ? member.roles.map(String) : []);
  const target = selected ? roleIds[selected] || null : null;
  const changes = [];
  for (const [titleId, roleId] of Object.entries(roleIds)) {
    const want = roleId === target;
    if (want === current.has(roleId)) continue;
    await request(`/guilds/${guildId}/members/${discordId}/roles/${roleId}`, { method: want ? "PUT" : "DELETE" }, env);
    changes.push({ titleId, roleId, action: want ? "added" : "removed" });
  }
  return { skipped: false, selected, roleId: target, missingRole: Boolean(selected && !target), changes };
}

// Fire-and-forget after a title choice; never fails the website request.
function queueTitleSync(steamId, options) {
  Promise.resolve()
    .then(() => syncTitleRoleForSteam(steamId, options))
    .then((result) => { if (result?.missingRole) console.warn("[discord-titles] no Discord role named for title", result.selected); })
    .catch((error) => console.warn("[discord-titles]", error.message));
}

module.exports = { enabled, titleRoleIds, syncTitleRoleForSteam, queueTitleSync, _test: { resetCache: () => { cache = { at: 0, map: null }; } } };

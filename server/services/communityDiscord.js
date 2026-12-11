"use strict";
// Community sections that moved from the website to the Hollow Valley Discord
// (Dec 2026): Find a group, Events calendar, News and updates, Activity and
// results. The old public pages redirect to Discord unless
// COMMUNITY_ON_DISCORD=0, which restores them (APIs were never removed).
//
// Channel links come from the website's environment, as printed by HerbyBot's
// /community-setup command. Without one, the link falls back to the invite.
const crypto = require("node:crypto");

const INVITE_URL = "https://discord.gg/hollowvalley";
const LINKS = Object.freeze({
  "find-a-group": "DISCORD_LINK_FIND_GROUP",
  events: "DISCORD_LINK_EVENTS",
  news: "DISCORD_LINK_NEWS",
  results: "DISCORD_LINK_RESULTS",
});
// Old page -> Discord link name. /events stays on the website: it holds
// sign-ups, rewards and staff tools tied to Steam accounts.
const MOVED_PAGES = Object.freeze({
  community: "find-a-group",
  recruitment: "find-a-group",
  updates: "news",
  activity: "results",
});

function enabled(env = process.env) {
  return String(env.COMMUNITY_ON_DISCORD ?? "1").trim() !== "0";
}

function safeDiscordUrl(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:") return null;
    if (!["discord.com", "discord.gg", "www.discord.com"].includes(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function linkFor(name, env = process.env) {
  const key = LINKS[name];
  if (!key) return null;
  return safeDiscordUrl(env[key]) || INVITE_URL;
}

// Deterministic UUID-shaped request ID, so a retried post never doubles up.
function requestIdFor(kind, key) {
  const h = crypto.createHash("sha256").update(`hv-community-discord:${kind}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Console announcements refuse pings; break any mention syntax instead of
// failing the whole post.
function noPings(text) {
  return String(text || "")
    .replace(/@(everyone|here)/gi, "@​$1")
    .replace(/<@/g, "<​@")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

function clip(text, max) {
  const value = String(text || "").trim();
  return value.length > max ? value.slice(0, max - 1).trimEnd() + "…" : value;
}

function postsEnabled(env = process.env) {
  return enabled(env) && String(env.COMMUNITY_DISCORD_POSTS_ENABLED ?? "1").trim() !== "0";
}

function buildNewsPost(update) {
  const title = clip(noPings(update?.title || "Hollow Valley update"), 80).replace(/[\r\n]+/g, " ");
  const parts = [noPings(update?.summary || "")];
  if (update?.referenceUrl) parts.push(`More: ${noPings(update.referenceUrl)}`);
  return { title, message: clip(parts.filter(Boolean).join("\n\n"), 1800) || title };
}

function buildResultPost(result) {
  const title = clip(noPings(`Event results: ${result?.title || "Hollow Valley event"}`), 80).replace(/[\r\n]+/g, " ");
  const lines = [];
  if (result?.summary) lines.push(noPings(result.summary));
  const winners = Array.isArray(result?.winners) ? result.winners : [];
  if (winners.length) {
    lines.push("**Winners**");
    for (const w of winners.slice(0, 15)) {
      const label = typeof w === "string" ? w : [w?.place, w?.name || w?.label, w?.note].filter(Boolean).join(" · ");
      if (label) lines.push(`• ${noPings(label)}`);
    }
  }
  return { title, message: clip(lines.join("\n"), 1800) || title };
}

function queue(kind, key, post, target, actorSteamId, { automation, env = process.env, log = console } = {}) {
  if (!postsEnabled(env)) return Promise.resolve({ queued: false, reason: "disabled" });
  const client = automation || require("./automationWebsiteClient");
  return Promise.resolve()
    .then(() => client.queueAdminConsoleAnnouncement({
      ...post, targets: [target], requestId: requestIdFor(kind, key), actorSteamId,
    }))
    .then((result) => ({ queued: true, result }))
    .catch((error) => {
      // The website publish already succeeded; Discord is best-effort.
      log.warn?.(`[community-discord] could not queue ${kind} ${key}: ${error?.message || error}`);
      return { queued: false, reason: "error" };
    });
}

function postNews(update, actorSteamId, options) {
  if (!update?.id) return Promise.resolve({ queued: false, reason: "invalid" });
  return queue("news", update.id, buildNewsPost(update), "announcements", actorSteamId, options);
}

function postEventResult(result, actorSteamId, options) {
  const key = result?.key || result?.eventKey || result?.event_key || result?.title;
  if (!key) return Promise.resolve({ queued: false, reason: "invalid" });
  return queue("result", key, buildResultPost(result), "results", actorSteamId, options);
}

module.exports = {
  INVITE_URL, LINKS, MOVED_PAGES, enabled, safeDiscordUrl, linkFor, requestIdFor,
  noPings, buildNewsPost, buildResultPost, postsEnabled, postNews, postEventResult,
};

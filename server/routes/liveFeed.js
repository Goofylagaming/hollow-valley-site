"use strict";

// Live feed and website chat (roadmap #50).
//
// GET /api/live-feed is public: how many of each species are alive, recent
// kills (the automation service's public kill cards), in-game GLOBAL chat (by
// display name only) and the website chat. Nothing here has a map position or
// a SteamID: the live map stays the only place with positions, and only for
// your own dinosaur.
//
// Website chat stays on the website. It is never sent into the game.
// Signed-in, Steam-linked players can post; banned players can't; staff with
// chat.moderate can hide a message (recorded in the console audit log).
//
// Off unless LIVE_FEED_ENABLED=1. Website chat also needs WEB_CHAT_ENABLED=1.
const express = require("express");
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const { requireAuth } = require("../middleware/requireAuth");
const serverStatus = require("../services/serverStatus");

db.exec(`
  CREATE TABLE IF NOT EXISTS web_chat_messages (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    name TEXT NOT NULL,
    message TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    hidden_by TEXT,
    hidden_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_web_chat_at ON web_chat_messages (at_ms DESC);
`);

const MAX_MESSAGE = 300;
const MIN_GAP_MS = 5_000;
const PER_MINUTE = 8;
const CACHE_MS = 10_000;

function enabled(env = process.env) { return env.LIVE_FEED_ENABLED === "1"; }
function chatEnabled(env = process.env) { return enabled(env) && env.WEB_CHAT_ENABLED === "1"; }

function clean(text, max) {
  return String(text ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function speciesCounts(status = serverStatus.getState()) {
  const counts = new Map();
  for (const c of Array.isArray(status.characters) ? status.characters : []) {
    const name = clean(c?.species, 40) || "Unknown";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].map(([species, count]) => ({ species, count })).sort((a, b) => b.count - a.count || a.species.localeCompare(b.species));
}

function webChat({ limit = 60 } = {}) {
  return db.prepare(`SELECT id, name, message, at_ms FROM web_chat_messages WHERE hidden_at_ms IS NULL
    ORDER BY at_ms DESC LIMIT ?`).all(Math.max(1, Math.min(200, limit))).reverse()
    .map((r) => ({ id: r.id, name: r.name, message: r.message, at: new Date(r.at_ms).toISOString() }));
}

function isBanned(steamId) {
  try { return Boolean(require("../services/playerBans").activeBan?.(steamId)); } catch { return false; }
}

function post(user, text, { now = Date.now(), env = process.env } = {}) {
  if (!chatEnabled(env)) throw Object.assign(new Error("Website chat is not open yet."), { status: 404 });
  const steamId = String(user?.steam_id || "");
  if (!/^\d{17}$/.test(steamId)) throw Object.assign(new Error("Link your Steam account to chat."), { status: 400 });
  if (isBanned(steamId)) throw Object.assign(new Error("Banned players can't use the chat."), { status: 403 });
  const message = clean(text, MAX_MESSAGE + 1);
  if (!message) throw Object.assign(new Error("Write a message first."), { status: 400 });
  if (message.length > MAX_MESSAGE) throw Object.assign(new Error(`Keep messages under ${MAX_MESSAGE} characters.`), { status: 400 });
  const last = db.prepare("SELECT at_ms FROM web_chat_messages WHERE steam_id=? ORDER BY at_ms DESC LIMIT 1").get(steamId);
  const recent = db.prepare("SELECT COUNT(*) AS n FROM web_chat_messages WHERE steam_id=? AND at_ms>?").get(steamId, now - 60_000).n;
  if ((last && now - last.at_ms < MIN_GAP_MS) || recent >= PER_MINUTE) {
    throw Object.assign(new Error("You're sending messages too quickly."), { status: 429 });
  }
  const name = clean(user.display_name || user.username || user.name || "Player", 40) || "Player";
  const id = randomUUID();
  db.prepare("INSERT INTO web_chat_messages (id, steam_id, name, message, at_ms) VALUES (?,?,?,?,?)").run(id, steamId, name, message, now);
  // Keep the table small: two weeks of chat is plenty for a live page.
  db.prepare("DELETE FROM web_chat_messages WHERE at_ms < ?").run(now - 14 * 86_400_000);
  return { id, name, message, at: new Date(now).toISOString() };
}

function hide(id, by, { now = Date.now() } = {}) {
  const row = db.prepare("SELECT id, steam_id, message FROM web_chat_messages WHERE id=?").get(String(id));
  if (!row) throw Object.assign(new Error("Message not found."), { status: 404 });
  db.prepare("UPDATE web_chat_messages SET hidden_by=?, hidden_at_ms=? WHERE id=?").run(String(by), now, row.id);
  return row;
}

let cache = { at: 0, kills: [], chat: [], chatAt: null };
async function gameFeeds(client, now = Date.now()) {
  if (now - cache.at < CACHE_MS) return cache;
  const [kills, chat] = await Promise.allSettled([client.getPublicKillFeed({ limit: 15 }), client.getGlobalChat({ limit: 50 })]);
  cache = {
    at: now,
    kills: kills.status === "fulfilled" && Array.isArray(kills.value?.cards)
      ? kills.value.cards.map((c) => ({ summary: clean(c.summary, 200), at: c.occurredAt || null })).filter((c) => c.summary) : cache.kills,
    chat: chat.status === "fulfilled" && Array.isArray(chat.value?.messages)
      ? chat.value.messages.map((m) => ({ id: String(m.id), name: clean(m.name, 40), message: clean(m.message, 500), at: m.at })) : cache.chat,
    chatAt: chat.status === "fulfilled" ? chat.value?.lastReceivedAt || null : cache.chatAt,
  };
  return cache;
}

function createRouter({ client = require("../services/automationWebsiteClient") } = {}) {
  const router = express.Router();

  router.get("/", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (!enabled()) return res.json({ enabled: false });
    const status = serverStatus.getState();
    const feeds = await gameFeeds(client).catch(() => cache);
    res.json({
      enabled: true,
      online: Boolean(status.online),
      playerCount: status.playerCount || 0,
      species: speciesCounts(status),
      kills: feeds.kills,
      gameChat: feeds.chat,
      gameChatReceivedAt: feeds.chatAt,
      webChatEnabled: chatEnabled(),
      webChat: chatEnabled() ? webChat() : [],
    });
  });

  router.post("/chat", requireAuth, express.json({ limit: "4kb" }), (req, res) => {
    try { res.status(201).json(post(req.user, req.body?.message)); }
    catch (error) { res.status(error.status || 500).json({ error: error.status ? error.message : "Could not send that message." }); }
  });

  return router;
}

module.exports = { createRouter, enabled, chatEnabled, speciesCounts, webChat, post, hide, _resetCache: () => { cache = { at: 0, kills: [], chat: [], chatAt: null }; } };

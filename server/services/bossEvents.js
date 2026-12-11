"use strict";

// Boss Rex alerts and rewards (EventAI pack 9.4).
//
// EventAI writes one line when the boss Rex appears and one when it dies. The
// VPS agent announces each line in game (RCON) and posts it here. This service:
//  - posts "appeared" and "fallen" messages to BOSS_DISCORD_WEBHOOK_URL (off
//    unless that is a Discord webhook URL);
//  - on "died", pays BOSS_REWARD_COINS (default 1000) Valley Coin once to each
//    player EventAI saw within 60 m of the boss (at most 20), reward key
//    loot:boss-<event>-<steam>. Set BOSS_REWARDS_ENABLED=0 to stop paying.
// Every event is handled once (boss_events table), so agent retries are safe.
const { db } = require("../db");
const { toLatLong, nearestRegion } = require("../evrimaMap");

const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{15,22}\/[\w-]{20,100}$/;
const MAX_REWARDED = 20;

db.exec(`
  CREATE TABLE IF NOT EXISTS boss_events (
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    received_at_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (id, type)
  );
  CREATE TABLE IF NOT EXISTS boss_rewards (
    event_id TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
    error TEXT,
    PRIMARY KEY (event_id, steam_id)
  );
`);

function config(env = process.env) {
  const url = String(env.BOSS_DISCORD_WEBHOOK_URL || "").trim();
  const coins = Number(env.BOSS_REWARD_COINS || 1000);
  return {
    webhook: WEBHOOK.test(url) ? url : null,
    rewards: env.BOSS_REWARDS_ENABLED !== "0" && Number.isSafeInteger(coins) && coins > 0 && coins <= 100000,
    coins: Number.isSafeInteger(coins) && coins > 0 && coins <= 100000 ? coins : 1000,
  };
}

// Only these fields are kept; anything else from the agent is dropped.
function clean(e) {
  if (!e || typeof e !== "object") return null;
  const type = String(e.type || "");
  if (type !== "appeared" && type !== "died") return null;
  const id = String(e.id || "");
  if (!/^[\w-]{3,40}$/.test(id)) return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const nearby = [...new Set((Array.isArray(e.nearby) ? e.nearby : []).map(String))]
    .filter((s) => /^\d{17}$/.test(s)).slice(0, MAX_REWARDED);
  return { type, id, at: num(e.at), x: num(e.x), y: num(e.y), lived: num(e.lived), nearby };
}

function where(e) {
  const ll = toLatLong(e.x, e.y);
  if (!ll) return "";
  let region = null;
  try { region = nearestRegion(e.x, e.y) || null; } catch { region = null; }
  return ` near ${region ? region + " " : ""}(${ll.lat}, ${ll.long})`;
}

function message(e, cfg) {
  if (e.type === "appeared") return `🔥 **Boss Rex has appeared**${where(e)}! The Inferno Tyrant is hunting. Bring friends.`;
  const mins = e.lived != null ? Math.max(0, Math.round(e.lived / 6) / 10) : null;
  const who = e.nearby.length ? `${e.nearby.length} player${e.nearby.length === 1 ? "" : "s"} nearby` : "nobody nearby";
  const reward = cfg.rewards && e.nearby.length ? ` Each gets ${cfg.coins.toLocaleString("en-AU")} Valley Coin.` : "";
  return `⚔️ **Boss Rex has fallen**${where(e)}${mins != null ? ` after ${mins} min` : ""}, with ${who}.${reward}`;
}

async function postDiscord(url, content, fetchImpl) {
  const res = await fetchImpl(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) throw new Error("Discord webhook answered " + res.status);
}

async function payRewards(e, cfg, credit) {
  if (!cfg.rewards || typeof credit !== "function") return 0;
  let paid = 0;
  for (const steamId of e.nearby) {
    db.prepare("INSERT OR IGNORE INTO boss_rewards (event_id, steam_id, amount, status) VALUES (?,?,?,'pending')").run(e.id, steamId, cfg.coins);
    const row = db.prepare("SELECT * FROM boss_rewards WHERE event_id=? AND steam_id=?").get(e.id, steamId);
    if (row.status === "paid") continue;
    try {
      await credit({ steamId, amount: row.amount, rewardKey: `loot:boss-${e.id}-${steamId}` });
      db.prepare("UPDATE boss_rewards SET status='paid', error=NULL WHERE event_id=? AND steam_id=?").run(e.id, steamId);
      paid++;
    } catch (error) {
      db.prepare("UPDATE boss_rewards SET status='failed', error=? WHERE event_id=? AND steam_id=?").run(String(error?.message || error).slice(0, 200), e.id, steamId);
      console.warn("[boss] reward failed:", error?.message);
    }
  }
  return paid;
}

async function receive(events, { env = process.env, fetchImpl = globalThis.fetch, credit, now = Date.now() } = {}) {
  const cfg = config(env);
  const list = (Array.isArray(events) ? events : []).slice(0, 10).map(clean).filter(Boolean);
  let handled = 0, posted = 0, paid = 0;
  for (const e of list) {
    const fresh = db.prepare("INSERT OR IGNORE INTO boss_events (id, type, received_at_ms, payload_json) VALUES (?,?,?,?)")
      .run(e.id, e.type, now, JSON.stringify(e)).changes === 1;
    if (fresh) {
      handled++;
      if (cfg.webhook) {
        try { await postDiscord(cfg.webhook, message(e, cfg), fetchImpl); posted++; }
        catch (error) { console.warn("[boss] discord:", error?.message); }
      }
    }
    if (e.type === "died") paid += await payRewards(e, cfg, credit);
  }
  return { handled, posted, paid };
}

module.exports = { config, clean, message, receive };

"use strict";

// Herd migration rewards and #valley-feed notices (EventAI pack 9.6).
//
// The VPS agent posts these to /boss-events with the boss Rex lines:
//   herd_start / herd_arrived / herd_gone -> one notice card in #valley-feed
//   herd_escort -> plant eaters who walked with the herd to the end
//   herd_kill   -> hunters who brought a herd member down
// A player is paid at most once per migration, whatever they did in it.
//   HERD_REWARD_COINS     coins per player (default 500)
//   HERD_REWARDS_ENABLED  0 stops paying
//   HERD_FEED_ENABLED     0 stops the #valley-feed notices
// Lines are handled once each, and a payout that failed is tried again with
// the next herd line (for a day).
const { createHash } = require("node:crypto");
const { db } = require("../db");

const NOTICES = new Set(["herd_start", "herd_arrived", "herd_gone"]);
const PAID = new Set(["herd_escort", "herd_kill"]);
const RETRY_MS = 24 * 3600 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS herd_events (
    id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    received_at_ms INTEGER NOT NULL,
    PRIMARY KEY (id, seq)
  );
  CREATE TABLE IF NOT EXISTS herd_rewards (
    event_id TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
    created_at_ms INTEGER NOT NULL,
    error TEXT,
    PRIMARY KEY (event_id, steam_id)
  );
`);

function config(env = process.env) {
  const coins = Number(env.HERD_REWARD_COINS || 500);
  const valid = Number.isSafeInteger(coins) && coins > 0 && coins <= 100000;
  return { rewards: env.HERD_REWARDS_ENABLED !== "0" && valid, coins: valid ? coins : 500, feed: env.HERD_FEED_ENABLED !== "0" };
}

function clean(e) {
  if (!e || typeof e !== "object") return null;
  const type = String(e.type || "");
  if (!NOTICES.has(type) && !PAID.has(type)) return null;
  const id = String(e.id || ""), seq = Number(e.seq);
  if (!/^herd-\d{6,14}$/.test(id) || !Number.isSafeInteger(seq) || seq < 1) return null;
  const names = [e.species, e.from, e.to].map((v) => String(v || ""));
  if (names.some((v) => !/^[A-Za-z ]{2,30}$/.test(v))) return null;
  const players = [...new Set((Array.isArray(e.players) ? e.players : []).map(String))].filter((s) => /^\d{17}$/.test(s)).slice(0, 20);
  const left = Math.max(0, Math.min(20, Math.trunc(Number(e.left) || 0)));
  return { type, id, seq, species: names[0], from: names[1], to: names[2], left, players };
}

function notice(e, cfg) {
  const coins = cfg.coins.toLocaleString("en-AU");
  if (e.type === "herd_start") {
    return {
      title: "🦕 Herd on the move",
      message: `A ${e.species} herd is leaving ${e.from} for ${e.to}.` + (cfg.rewards
        ? ` Herbivores who walk with it to the end, and carnivores who bring one down, earn ${coins} Valley Coin.` : ""),
    };
  }
  if (e.type === "herd_arrived") {
    return { title: "🦕 Herd arrived", message: `The ${e.species} herd reached ${e.to} with ${e.left} still standing.` };
  }
  return { title: "🦴 Herd lost", message: `The ${e.species} herd never made it to ${e.to}.` };
}

// A fixed UUID per line, so a repeat can never post twice.
function requestId(e) {
  const h = createHash("sha256").update(`${e.id}:${e.type}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

async function payDue(credit, now) {
  let paid = 0;
  const due = db.prepare("SELECT * FROM herd_rewards WHERE status<>'paid' AND created_at_ms>? ORDER BY created_at_ms LIMIT 40").all(now - RETRY_MS);
  for (const row of due) {
    try {
      await credit({ steamId: row.steam_id, amount: row.amount, rewardKey: `loot:${row.event_id}-${row.steam_id}` });
      db.prepare("UPDATE herd_rewards SET status='paid', error=NULL WHERE event_id=? AND steam_id=?").run(row.event_id, row.steam_id);
      paid++;
    } catch (error) {
      db.prepare("UPDATE herd_rewards SET status='failed', error=? WHERE event_id=? AND steam_id=?")
        .run(String(error?.message || error).slice(0, 200), row.event_id, row.steam_id);
      console.warn("[herd] reward failed:", error?.message);
    }
  }
  return paid;
}

async function receive(events, { env = process.env, feed, credit, now = Date.now() } = {}) {
  const cfg = config(env);
  const list = (Array.isArray(events) ? events : []).slice(0, 10).map(clean).filter(Boolean);
  let handled = 0, posted = 0;
  if (!list.length) return { handled, posted, paid: 0 };
  for (const e of list) {
    const fresh = db.prepare("INSERT OR IGNORE INTO herd_events (id, seq, type, received_at_ms) VALUES (?,?,?,?)")
      .run(e.id, e.seq, e.type, now).changes === 1;
    if (!fresh) continue;
    handled++;
    if (PAID.has(e.type) && cfg.rewards) {
      for (const steamId of e.players) {
        db.prepare("INSERT OR IGNORE INTO herd_rewards (event_id, steam_id, reason, amount, status, created_at_ms) VALUES (?,?,?,?,'pending',?)")
          .run(e.id, steamId, e.type === "herd_kill" ? "hunt" : "escort", cfg.coins, now);
      }
    }
    if (NOTICES.has(e.type) && cfg.feed && typeof feed === "function") {
      try { await feed({ ...notice(e, cfg), targets: ["kill-feed"], requestId: requestId(e) }); posted++; }
      catch (error) { console.warn("[herd] valley-feed:", error?.message); }
    }
  }
  const paid = cfg.rewards && typeof credit === "function" ? await payDue(credit, now) : 0;
  return { handled, posted, paid };
}

module.exports = { config, clean, notice, requestId, receive };

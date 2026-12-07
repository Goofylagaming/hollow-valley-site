"use strict";

// Staff alerts and a Discord status card (roadmap #41).
//
// Every minute the website looks at the VPS agent's heartbeat and posts to a
// staff Discord webhook when something changes: the agent goes quiet, the game
// server stops or comes back, RCON stops answering, a restart countdown starts,
// or the last game save backup failed or is too old. A problem must show on two
// checks in a row before it is reported, and game-down alerts are held back
// while a restart is in progress, so normal restarts don't page anyone.
//
// The status card is one webhook message that is edited every 5 minutes with
// players online, server state and the last backup.
//
// Off unless SERVER_ALERTS_ENABLED=1 and SERVER_ALERTS_WEBHOOK_URL is a Discord
// webhook. The status card also needs SERVER_STATUS_CARD_ENABLED=1.
const { db } = require("../db");

const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{15,22}\/[\w-]{20,100}$/;
const BACKUP_MAX_AGE_MS = 6 * 3600_000;
const RESTART_GRACE_MS = 15 * 60_000;
const CARD_EVERY_MS = 5 * 60_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS server_alert_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    pending TEXT,
    changed_at_ms INTEGER NOT NULL
  );
`);

function config(env = process.env) {
  const url = String(env.SERVER_ALERTS_WEBHOOK_URL || "").trim();
  const enabled = env.SERVER_ALERTS_ENABLED === "1" && WEBHOOK.test(url);
  return { enabled, url: enabled ? url : null, statusCard: enabled && env.SERVER_STATUS_CARD_ENABLED === "1" };
}

// What each check says right now: "ok", "bad", or null when it can't be known.
function readings(health, { now = Date.now() } = {}) {
  const snap = health?.snapshot || null;
  const agentOk = Boolean(health?.connected);
  const out = { agent: agentOk ? "ok" : "bad", game: null, rcon: null, restart: null, backup: null };
  if (!agentOk || !snap) return out;
  const count = snap.server?.processCount;
  out.game = count === 1 ? "ok" : (Number.isInteger(count) ? "bad" : null);
  out.rcon = out.game === "ok" ? (snap.server?.rconOwnedByGame ? "ok" : "bad") : null;
  out.restart = snap.tasks?.scheduled_restart === "Running" ? "running" : "idle";
  const b = snap.backups;
  if (b && b.task !== "Missing") {
    const at = Date.parse(b.at || "");
    out.backup = b.ok === false ? "bad" : (Number.isFinite(at) && now - at <= BACKUP_MAX_AGE_MS ? "ok" : "bad");
  }
  return out;
}

const MESSAGES = {
  agent: { bad: "The VPS agent has stopped reporting. The console can't reach the server.", ok: "The VPS agent is reporting again." },
  game: { bad: "The game server is not running.", ok: "The game server is running again." },
  rcon: { bad: "RCON is not answering, so kicks, messages and saves will fail.", ok: "RCON is answering again." },
  restart: { running: "A server restart countdown has started.", idle: null },
  backup: { bad: "Game save backups are failing or more than 6 hours old.", ok: "Game save backups are working again." },
};
// Checks that need two readings in a row before they count.
const CONFIRM = new Set(["agent", "game", "rcon", "backup"]);

function loadState() {
  const map = new Map();
  for (const r of db.prepare("SELECT * FROM server_alert_state").all()) map.set(r.key, r);
  return map;
}

// Compares readings with what was last reported and returns the lines to post.
function evaluate(health, { now = Date.now() } = {}) {
  const current = readings(health, { now });
  const saved = loadState();
  const lines = [];
  const restartStarted = saved.get("restart")?.value === "running" ? saved.get("restart").changed_at_ms : null;
  const restarting = current.restart === "running" || (restartStarted != null && now - restartStarted < RESTART_GRACE_MS);
  for (const [key, value] of Object.entries(current)) {
    if (value == null) continue;
    const prev = saved.get(key);
    if (!prev) {
      // First reading: remember it quietly.
      db.prepare("INSERT INTO server_alert_state (key, value, pending, changed_at_ms) VALUES (?,?,NULL,?)").run(key, value, now);
      continue;
    }
    if (prev.value === value) {
      if (prev.pending) db.prepare("UPDATE server_alert_state SET pending=NULL WHERE key=?").run(key);
      continue;
    }
    if (CONFIRM.has(key) && prev.pending !== value) {
      db.prepare("UPDATE server_alert_state SET pending=? WHERE key=?").run(value, key);
      continue;
    }
    db.prepare("UPDATE server_alert_state SET value=?, pending=NULL, changed_at_ms=? WHERE key=?").run(value, now, key);
    const quiet = restarting && (key === "game" || key === "rcon") && value === "bad";
    const text = MESSAGES[key]?.[value];
    if (text && !quiet) lines.push(text);
  }
  return lines;
}

function statusCard(health, status, { now = Date.now() } = {}) {
  const r = readings(health, { now });
  const b = health?.snapshot?.backups;
  const word = (v) => (v === "ok" ? "OK" : v === "bad" ? "DOWN" : "unknown");
  const online = r.game === "ok";
  const fields = [
    { name: "Server", value: online ? "Online" : (r.game === "bad" ? "Offline" : "Unknown"), inline: true },
    { name: "Players", value: online ? `${status?.playerCount ?? 0} / ${status?.maxPlayers ?? "?"}` : "–", inline: true },
    { name: "RCON", value: word(r.rcon), inline: true },
    { name: "Last backup", value: b?.at ? `<t:${Math.floor(Date.parse(b.at) / 1000)}:R>${b.ok === false ? " (failed)" : ""}` : "none yet", inline: true },
    { name: "Restart", value: r.restart === "running" ? "Counting down" : "None scheduled now", inline: true },
  ];
  return {
    embeds: [{
      title: "Hollow Valley server status",
      color: online ? 0x4ade80 : 0xf87171,
      fields,
      footer: { text: "Updates every 5 minutes" },
      timestamp: new Date(now).toISOString(),
    }],
    allowed_mentions: { parse: [] },
  };
}

async function post(url, body, fetchImpl) {
  const res = await fetchImpl(url + "?wait=true", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("Discord webhook answered " + res.status);
  return res.json().catch(() => ({}));
}

async function tick({ health, status, now = Date.now(), env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return { posted: 0, card: false };
  const lines = evaluate(health, { now });
  if (lines.length) {
    await post(cfg.url, { content: lines.map((l) => "• " + l).join("\n"), allowed_mentions: { parse: [] } }, fetchImpl);
  }
  let card = false;
  if (cfg.statusCard) {
    const saved = db.prepare("SELECT value, changed_at_ms FROM server_alert_state WHERE key='status_card'").get();
    if (!saved || now - saved.changed_at_ms >= CARD_EVERY_MS) {
      const body = statusCard(health, status, { now });
      let id = saved?.value || null;
      if (id) {
        const res = await fetchImpl(`${cfg.url}/messages/${id}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        if (res.status === 404) id = null;
        else if (!res.ok) throw new Error("Discord webhook answered " + res.status);
      }
      if (!id) id = String((await post(cfg.url, body, fetchImpl)).id || "");
      if (/^\d{15,22}$/.test(id)) {
        db.prepare(`INSERT INTO server_alert_state (key, value, pending, changed_at_ms) VALUES ('status_card', ?, NULL, ?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value, changed_at_ms=excluded.changed_at_ms`).run(id, now);
        card = true;
      }
    }
  }
  return { posted: lines.length, card };
}

function start({ getHealth, getStatus, intervalMs = 60_000, env = process.env } = {}) {
  if (!config(env).enabled) return null;
  const timer = setInterval(() => {
    tick({ health: getHealth(), status: getStatus(), env })
      .catch((error) => console.warn("[server-alerts]", error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, readings, evaluate, statusCard, tick, start };

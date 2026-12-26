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
// With agent v0.9.5 it also reports low PC memory (less than
// SERVER_ALERTS_FREE_MEMORY_PERCENT free, default 10), low server frame rate
// (average under SERVER_ALERTS_MIN_FPS, default 15, needs the ServerFps mod)
// and save files that look damaged in the latest backup.
//
// The status card is one webhook message that is edited every 5 minutes with
// players online, server state and the last backup.
//
// Off unless SERVER_ALERTS_ENABLED=1 and SERVER_ALERTS_WEBHOOK_URL is a Discord
// webhook. The status card also needs SERVER_STATUS_CARD_ENABLED=1.
const { db } = require("../db");

const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{15,22}\/[\w-]{20,100}$/;
const BACKUP_MAX_AGE_MS = 6 * 3600_000;
const FPS_MAX_AGE_MS = 2 * 60_000;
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
function limit(value, fallback, lo, hi) {
  const n = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
}
function readings(health, { now = Date.now(), env = process.env } = {}) {
  const snap = health?.snapshot || null;
  const agentOk = Boolean(health?.connected);
  const out = { agent: agentOk ? "ok" : "bad", game: null, rcon: null, restart: null, backup: null, memory: null, fps: null, saves: null };
  if (!agentOk || !snap) return out;
  const count = snap.server?.processCount;
  out.game = count === 1 ? "ok" : (Number.isInteger(count) ? "bad" : null);
  out.rcon = out.game === "ok" ? (snap.server?.rconOwnedByGame ? "ok" : "bad") : null;
  out.restart = snap.tasks?.scheduled_restart === "Running" ? "running" : "idle";
  const b = snap.backups;
  if (b && b.task !== "Missing") {
    const at = Date.parse(b.at || "");
    if (b.ok === true && Number.isInteger(b.damaged)) out.saves = b.damaged > 0 ? "bad" : "ok";
    out.backup = b.ok === false ? "bad" : (Number.isFinite(at) && now - at <= BACKUP_MAX_AGE_MS ? "ok" : "bad");
  }
  const p = snap.performance;
  if (p && p.totalMemoryMb && p.freeMemoryMb !== null) {
    out.memory = p.freeMemoryMb / p.totalMemoryMb * 100 < limit(env.SERVER_ALERTS_FREE_MEMORY_PERCENT, 10, 1, 90) ? "bad" : "ok";
  }
  const fpsAge = now - Date.parse(p?.fpsAt || "");
  if (out.game === "ok" && p && p.avgFps !== null && fpsAge <= FPS_MAX_AGE_MS) {
    out.fps = p.avgFps < limit(env.SERVER_ALERTS_MIN_FPS, 15, 1, 120) ? "bad" : "ok";
  }
  return out;
}

const MESSAGES = {
  agent: { bad: "The VPS agent has stopped reporting. The console can't reach the server.", ok: "The VPS agent is reporting again." },
  game: { bad: "The game server is not running.", ok: "The game server is running again." },
  rcon: { bad: "RCON is not answering, so kicks, messages and saves will fail.", ok: "RCON is answering again." },
  restart: { running: "A server restart countdown has started.", idle: null },
  backup: { bad: "Game save backups are failing or more than 6 hours old.", ok: "Game save backups are working again." },
  memory: { bad: "The server PC is running low on memory. A restart may be needed soon.", ok: "Memory on the server PC is back to normal." },
  fps: { bad: "The game server is lagging: its frame rate is low.", ok: "The game server's frame rate is back to normal." },
  // No recovery line: a later backup is only compared with the damaged one, so it proves nothing.
  saves: { bad: "The latest save backup has player or world files that are now blank. Check them before the older backups are cleaned up.", ok: null },
};
// Checks that need two readings in a row before they count.
const CONFIRM = new Set(["agent", "game", "rcon", "backup", "memory", "fps"]);

function loadState() {
  const map = new Map();
  for (const r of db.prepare("SELECT * FROM server_alert_state").all()) map.set(r.key, r);
  return map;
}

// Compares readings with what was last reported and returns the lines to post.
function evaluate(health, { now = Date.now(), env = process.env } = {}) {
  const current = readings(health, { now, env });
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
    const quiet = restarting && (key === "game" || key === "rcon" || key === "fps") && value === "bad";
    let text = MESSAGES[key]?.[value];
    const lastGood = health?.snapshot?.backups?.lastGood;
    if (key === "saves" && value === "bad" && lastGood) text += ` Last good backup: ${lastGood}.`;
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
  const lines = evaluate(health, { now, env });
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

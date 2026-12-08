"use strict";

// Supporter queue skip (roadmap #52).
//
// The Isle: Evrima lets players listed as VIPs= in Game.ini
// ([/Script/TheIsle.TIGameStateBase]) skip the join queue when the server is
// full (bQueueEnabled=true). This service works out which Steam accounts have
// an active, paid supporter membership and, when that list changes, queues a
// "sync_vips" job for the VPS agent (v0.7). The agent only adds and removes the
// VIPs= lines it manages itself and never touches VIPs added by hand. The game
// reads the list at its next restart.
//
// Off unless SUPPORTER_QUEUE_SKIP_ENABLED=1. SUPPORTER_QUEUE_MIN_TIER picks
// the lowest tier that gets it (supporter, guardian or legend; default supporter).
const { createHash } = require("node:crypto");
const { db } = require("../db");
const { activeSupporterTier } = require("./supporterPerkTier");
const { normalizeTier } = require("./supporterTiers");

const ORDER = ["supporter", "guardian", "legend"];
const MAX_VIPS = 500;

db.exec(`
  CREATE TABLE IF NOT EXISTS supporter_vip_sync (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    list_hash TEXT NOT NULL,
    count INTEGER NOT NULL,
    job_id TEXT,
    queued_at_ms INTEGER NOT NULL
  );
`);

function config(env = process.env) {
  return {
    enabled: env.SUPPORTER_QUEUE_SKIP_ENABLED === "1",
    minTier: normalizeTier(env.SUPPORTER_QUEUE_MIN_TIER) || "supporter",
  };
}

function eligibleSteamIds({ now = Date.now(), env = process.env } = {}) {
  const { minTier } = config(env);
  const floor = ORDER.indexOf(minTier);
  const rows = db.prepare(`SELECT u.id, u.steam_id FROM users u JOIN supporter_subscriptions s ON s.user_id = u.id
    WHERE u.steam_id IS NOT NULL`).all();
  const ids = new Set();
  for (const row of rows) {
    if (!/^\d{17}$/.test(String(row.steam_id))) continue;
    const tier = activeSupporterTier({ id: row.id }, now);
    if (tier && ORDER.indexOf(tier) >= floor) ids.add(String(row.steam_id));
  }
  return [...ids].sort().slice(0, MAX_VIPS);
}

function hashList(ids) {
  return createHash("sha256").update(ids.join(",")).digest("hex");
}

function lastSync() {
  return db.prepare("SELECT * FROM supporter_vip_sync WHERE id=1").get() || null;
}

// Queue a sync when the list changed since the last queued job (or force=true).
function sync({ queue, force = false, now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return { queued: false, reason: "off" };
  const ids = eligibleSteamIds({ now, env });
  const hash = hashList(ids);
  const last = lastSync();
  // Re-send once a day even if unchanged, in case an earlier job failed on the VPS.
  if (!force && last && last.list_hash === hash && now - last.queued_at_ms < 86_400_000) return { queued: false, reason: "unchanged", count: ids.length };
  const job = queue({ action: "sync_vips", params: { steamIds: ids }, system: true });
  db.prepare(`INSERT INTO supporter_vip_sync (id, list_hash, count, job_id, queued_at_ms) VALUES (1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET list_hash=excluded.list_hash, count=excluded.count, job_id=excluded.job_id, queued_at_ms=excluded.queued_at_ms`)
    .run(hash, ids.length, job?.id || null, now);
  return { queued: true, count: ids.length, jobId: job?.id || null };
}

function status({ env = process.env } = {}) {
  const cfg = config(env);
  const last = lastSync();
  return {
    enabled: cfg.enabled,
    minTier: cfg.minTier,
    eligible: cfg.enabled ? eligibleSteamIds({ env }).length : 0,
    lastQueuedAt: last ? new Date(last.queued_at_ms).toISOString() : null,
    lastCount: last?.count ?? null,
    lastJobId: last?.job_id || null,
  };
}

function start({ queue, intervalMs = 30 * 60_000, env = process.env } = {}) {
  if (!config(env).enabled) return null;
  const run = () => {
    try { sync({ queue, env }); } catch (error) { console.warn("[queue-skip]", error.message); }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, eligibleSteamIds, hashList, sync, status, start };

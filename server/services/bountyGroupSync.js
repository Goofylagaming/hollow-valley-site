"use strict";

// Sends website group membership to the automation service so a bounty is
// never paid for killing a group-mate. Full list every few minutes; groups are
// small, so this is cheap. Opt-in with BOUNTY_GROUP_SYNC_ENABLED=1.
const { db } = require("../db");
const automation = require("./automationWebsiteClient");

function members() {
  try {
    return db.prepare("SELECT steam_id AS steamId, group_id AS groupId FROM hv_group_members").all()
      .map((row) => ({ steamId: String(row.steamId), groupId: String(row.groupId) }));
  } catch {
    return [];
  }
}

async function syncOnce() {
  return automation.syncBountyGroups(members());
}

function start({ env = process.env } = {}) {
  if (env.BOUNTY_GROUP_SYNC_ENABLED !== "1") return null;
  const intervalMs = Math.max(60_000, Number(env.BOUNTY_GROUP_SYNC_INTERVAL_MS || 300_000));
  const run = () => syncOnce().catch((error) => console.warn("[bounty-groups]", error.message));
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { start, syncOnce, members };

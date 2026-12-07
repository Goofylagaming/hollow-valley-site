"use strict";

// Nesting leaderboard (roadmap #54).
//
// Counts hatchlings raised each Brisbane week (Monday 00:00 to Monday 00:00):
// a new dinosaur with a recorded parent in Valley Legacy counts for the
// parent's player. Hatching your own next dinosaur doesn't count. When a week
// ends, the top places get NESTING_PRIZES Valley Coin (default "3000,2000,1000"),
// paid once each (reward key nesting:<weekStart>:<rank>).
//
// Off unless NESTING_LEADERBOARD_ENABLED=1 (needs Valley Legacy on the
// automation service).
const { db } = require("../db");

const BRISBANE_OFFSET_MS = 10 * 3_600_000; // Queensland has no daylight saving.
const WEEK_MS = 7 * 86_400_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS nesting_prizes (
    reward_key TEXT PRIMARY KEY,
    week_start_ms INTEGER NOT NULL,
    rank INTEGER NOT NULL,
    steam_id TEXT NOT NULL,
    name TEXT NOT NULL,
    hatchlings INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
    error TEXT,
    created_at_ms INTEGER NOT NULL
  );
`);

function config(env = process.env) {
  const prizes = String(env.NESTING_PRIZES || "3000,2000,1000").split(",").map((v) => Number(v.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0 && n <= 100000).slice(0, 10);
  const minHatchlings = Number(env.NESTING_MIN_HATCHLINGS);
  return {
    enabled: env.NESTING_LEADERBOARD_ENABLED === "1",
    prizes,
    minHatchlings: Number.isSafeInteger(minHatchlings) && minHatchlings > 0 ? minHatchlings : 2,
  };
}

// Start of the Brisbane week (Monday 00:00 AEST) containing `ms`, as UTC ms.
function weekStart(ms) {
  const local = ms + BRISBANE_OFFSET_MS;
  const day = Math.floor(local / 86_400_000);
  const weekday = (new Date(day * 86_400_000).getUTCDay() + 6) % 7; // Monday = 0
  return (day - weekday) * 86_400_000 - BRISBANE_OFFSET_MS;
}

const publicRow = (r, i) => ({ rank: i + 1, name: r.name, hatchlings: r.hatchlings });

async function board(client, { now = Date.now() } = {}) {
  const from = weekStart(now);
  const lastFrom = from - WEEK_MS;
  const [current, last] = await Promise.all([
    client.getNestingLeaderboard({ from, to: from + WEEK_MS, limit: 20 }),
    client.getNestingLeaderboard({ from: lastFrom, to: from, limit: 10 }),
  ]);
  const winners = db.prepare("SELECT rank, name, hatchlings, amount FROM nesting_prizes WHERE week_start_ms=? ORDER BY rank").all(lastFrom);
  return {
    week: { from: new Date(from).toISOString(), to: new Date(from + WEEK_MS).toISOString() },
    rows: (current?.rows || []).map(publicRow),
    lastWeek: (last?.rows || []).map(publicRow),
    lastWeekPrizes: winners,
  };
}

// Pay last week's prizes once the week is over. Safe to run any number of times.
async function settle({ client, credit, now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !cfg.prizes.length) return 0;
  const from = weekStart(now) - WEEK_MS;
  const already = db.prepare("SELECT COUNT(*) AS n FROM nesting_prizes WHERE week_start_ms=?").get(from).n;
  if (!already) {
    const result = await client.getNestingLeaderboard({ from, to: from + WEEK_MS, limit: cfg.prizes.length });
    const rows = (result?.rows || []).filter((r) => /^\d{17}$/.test(String(r.steamId)) && r.hatchlings >= cfg.minHatchlings);
    const insert = db.prepare(`INSERT OR IGNORE INTO nesting_prizes (reward_key, week_start_ms, rank, steam_id, name, hatchlings, amount, status, created_at_ms)
      VALUES (?,?,?,?,?,?,?,'pending',?)`);
    rows.slice(0, cfg.prizes.length).forEach((r, i) => insert.run(`nesting:${from}:r${i + 1}`, from, i + 1, String(r.steamId),
      String(r.name || "A nester").slice(0, 40), Number(r.hatchlings) || 0, cfg.prizes[i], now));
  }
  let paid = 0;
  for (const row of db.prepare("SELECT * FROM nesting_prizes WHERE status IN ('pending','failed') ORDER BY week_start_ms, rank LIMIT 20").all()) {
    try {
      await credit({ steamId: row.steam_id, amount: row.amount, rewardKey: row.reward_key });
      db.prepare("UPDATE nesting_prizes SET status='paid', error=NULL WHERE reward_key=?").run(row.reward_key);
      paid += 1;
    } catch (error) {
      db.prepare("UPDATE nesting_prizes SET status='failed', error=? WHERE reward_key=?").run(String(error.message).slice(0, 200), row.reward_key);
    }
  }
  return paid;
}

function start({ client, credit, intervalMs = 30 * 60_000, env = process.env } = {}) {
  if (!config(env).enabled) return null;
  const timer = setInterval(() => {
    settle({ client, credit, env }).catch((error) => console.warn("[nesting]", error.message));
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, weekStart, board, settle, start, WEEK_MS };

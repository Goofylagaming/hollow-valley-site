'use strict';

// Quests v2: fewer, clearer quests, bigger rewards, a daily streak and private
// in-game messages. Off unless QUESTS_V2_ENABLED=true; while off the quest
// board, rewards and tracking are exactly as before.
//
// When on:
// - Only the featured quests below are shown, tracked and paid.
// - Coin-boost quests use the v2 boost values; VC challenges pay
//   QUEST_REWARD_MULTIPLIER times their listed reward (default 2x).
// - Completing any daily quest or challenge keeps a streak going. One missed
//   day pauses the streak instead of resetting it; two missed days reset it.
//   Each streak day pays a bonus, and every 7th day also grants a crate.
// - Completions, streak bonuses and a once-a-day "today's quests" reminder are
//   sent as private in-game messages (see privateMessageService).

const { randomUUID } = require('node:crypto');

const FEATURED_QUESTS = Object.freeze({
  'daily-consecutive-1h': { title: 'Play an hour', description: 'Play for 1 hour in a row today.', boostPercent: 10 },
  'daily-total-3h': { title: 'Three hours today', description: 'Play 3 hours in total today.', boostPercent: 20 },
  'weekly-total-12h': { title: 'Twelve hours this week', description: 'Play 12 hours in total this week.', boostPercent: 20 },
  'weekly-total-36h': { title: 'Thirty-six hours this week', description: 'Play 36 hours in total this week.', boostPercent: 40 },
});

const FEATURED_CHALLENGES = Object.freeze({
  'growth-50': { title: 'Grow to 50%', description: 'Get a dinosaur to 50% growth today.' },
  'combat-two-kills': { title: 'Two kills', description: 'Get 2 confirmed player kills today.' },
  'growth-adult': { title: 'Raise an adult', description: 'Get a dinosaur to full adult growth this week.' },
  'combat-revenge': { title: 'Five kills', description: 'Get 5 confirmed player kills this week.' },
});

const prepared = new WeakSet();

function conn() {
  const handle = require('./economyStore').db;
  if (!prepared.has(handle)) {
    handle.exec(`
      CREATE TABLE IF NOT EXISTS economy_quest_streaks (
        steam_id TEXT PRIMARY KEY,
        current_days INTEGER NOT NULL DEFAULT 0,
        best_days INTEGER NOT NULL DEFAULT 0,
        last_day TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS economy_quest_crates_due (
        request_key TEXT PRIMARY KEY,
        steam_id TEXT NOT NULL,
        family TEXT NOT NULL,
        granted INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS economy_quest_reminders (
        steam_id TEXT NOT NULL,
        day_key TEXT NOT NULL,
        PRIMARY KEY (steam_id, day_key)
      );
    `);
    prepared.add(handle);
  }
  return handle;
}

function enabled(env = process.env) {
  return env.QUESTS_V2_ENABLED === 'true';
}

function config(env = process.env) {
  const num = (key, fallback, min, max) => {
    const raw = env[key];
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  };
  return {
    rewardMultiplier: num('QUEST_REWARD_MULTIPLIER', 2, 1, 10),
    streakBonusPerDay: Math.round(num('QUEST_STREAK_BONUS_PER_DAY', 250, 0, 10000)),
    streakBonusCapDays: Math.round(num('QUEST_STREAK_BONUS_CAP_DAYS', 7, 1, 60)),
    streakCrateEvery: Math.round(num('QUEST_STREAK_CRATE_EVERY', 7, 0, 60)),
    streakCrateFamily: String(env.QUEST_STREAK_CRATE_FAMILY || 'common').trim() || 'common',
    messages: env.QUEST_INGAME_MESSAGES_ENABLED === 'true',
  };
}

function isActiveQuest(id, env = process.env) {
  return !enabled(env) || Object.hasOwn(FEATURED_QUESTS, id);
}

function isActiveChallenge(id, env = process.env) {
  return !enabled(env) || Object.hasOwn(FEATURED_CHALLENGES, id);
}

function questBoost(id, fallback, env = process.env) {
  if (!enabled(env) || !FEATURED_QUESTS[id]) return fallback;
  const override = env[`QUEST_V2_BOOST_${id.replace(/-/g, '_').toUpperCase()}`];
  const value = override === undefined || override === '' ? FEATURED_QUESTS[id].boostPercent : Number(override);
  return Number.isSafeInteger(value) ? Math.max(0, Math.min(500, value)) : FEATURED_QUESTS[id].boostPercent;
}

function challengeReward(id, base, env = process.env) {
  if (!enabled(env) || !FEATURED_CHALLENGES[id]) return base;
  return Math.round(Number(base || 0) * config(env).rewardMultiplier);
}

function presentQuest(quest, env = process.env) {
  if (!enabled(env) || !FEATURED_QUESTS[quest.id]) return quest;
  const meta = FEATURED_QUESTS[quest.id];
  return { ...quest, title: meta.title, description: meta.description };
}

function presentChallenge(challenge, env = process.env) {
  if (!enabled(env) || !FEATURED_CHALLENGES[challenge.id]) return challenge;
  const meta = FEATURED_CHALLENGES[challenge.id];
  return { ...challenge, title: meta.title, description: meta.description };
}

function dayNumber(dayKey) {
  const ms = Date.parse(`${dayKey}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : null;
}

function readStreak(steamId) {
  return conn().prepare('SELECT * FROM economy_quest_streaks WHERE steam_id = ?').get(steamId) || null;
}

// The streak as a player sees it on a given day: still alive if the last
// completed day was today, yesterday or the day before (one missed day).
function streakStatus(steamId, dayKey, env = process.env) {
  const row = readStreak(steamId);
  const cfg = config(env);
  const today = dayNumber(dayKey);
  const last = row?.last_day ? dayNumber(row.last_day) : null;
  const gap = last === null || today === null ? null : today - last;
  const alive = gap !== null && gap >= 0 && gap <= 2;
  const current = alive ? Number(row.current_days) : 0;
  const doneToday = gap === 0;
  const nextDays = doneToday ? current : current + 1;
  return {
    currentDays: current,
    bestDays: Number(row?.best_days || 0),
    doneToday,
    atRisk: alive && gap === 2,
    nextBonusCoins: cfg.streakBonusPerDay * Math.min(nextDays, cfg.streakBonusCapDays),
    nextCrateInDays: cfg.streakCrateEvery > 0 ? (cfg.streakCrateEvery - (nextDays % cfg.streakCrateEvery)) % cfg.streakCrateEvery : null,
    bonusPerDay: cfg.streakBonusPerDay,
    bonusCapDays: cfg.streakBonusCapDays,
  };
}

function creditStreakBonus(db, steamId, dayKey, days, amount) {
  if (amount <= 0) return false;
  const key = `quest-streak:${steamId}:${dayKey}`;
  if (db.prepare('SELECT id FROM economy_wallet_ledger WHERE idempotency_key = ?').get(key)) return false;
  const store = require('./economyStore');
  store.ensureWallet(steamId);
  const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
  db.prepare(`UPDATE economy_wallets SET balance = ?, updated_at = datetime('now') WHERE steam_id = ?`)
    .run(Number(wallet?.balance || 0) + amount, steamId);
  db.prepare(`
    INSERT INTO economy_wallet_ledger
      (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
    VALUES (?, ?, ?, 'quest_streak_bonus', ?, ?, 'quest_streak', ?, ?)
  `).run(randomUUID(), steamId, amount, `Quest streak bonus: day ${days}`, key, `${steamId}:${dayKey}`,
    JSON.stringify({ days, dayKey }));
  return true;
}

// Records that the player finished a daily quest or challenge on dayKey.
// Runs inside the caller's transaction when there is one. Safe to call many
// times a day: only the first call on a day moves the streak and pays.
function recordDailyCompletion(steamId, dayKey, { env = process.env } = {}) {
  if (!enabled(env)) return null;
  const db = conn();
  const cfg = config(env);
  const row = readStreak(steamId);
  const today = dayNumber(dayKey);
  if (today === null) return null;
  const last = row?.last_day ? dayNumber(row.last_day) : null;
  if (last !== null && last >= today) return null;
  const gap = last === null ? null : today - last;
  const days = gap !== null && gap <= 2 ? Number(row.current_days) + 1 : 1;
  const best = Math.max(days, Number(row?.best_days || 0));
  db.prepare(`
    INSERT INTO economy_quest_streaks (steam_id, current_days, best_days, last_day, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(steam_id) DO UPDATE SET current_days = excluded.current_days, best_days = excluded.best_days,
      last_day = excluded.last_day, updated_at = excluded.updated_at
  `).run(steamId, days, best, dayKey);

  const bonus = cfg.streakBonusPerDay * Math.min(days, cfg.streakBonusCapDays);
  const paid = creditStreakBonus(db, steamId, dayKey, days, bonus);

  // A streak crate is recorded as due here and granted after the caller's
  // transaction commits (grantDueCrates), because the Arcade opens its own.
  let crateDue = false;
  if (cfg.streakCrateEvery > 0 && days % cfg.streakCrateEvery === 0) {
    const result = db.prepare(`
      INSERT OR IGNORE INTO economy_quest_crates_due (request_key, steam_id, family) VALUES (?, ?, ?)
    `).run(`quest-streak:${steamId}:${dayKey}`, steamId, cfg.streakCrateFamily);
    crateDue = result.changes > 0;
  }

  const parts = [`Quest streak: day ${days}`];
  if (paid) parts.push(`+${bonus.toLocaleString('en-AU')} VC bonus`);
  if (crateDue) parts.push('and a crate');
  if (cfg.messages) {
    require('./privateMessageService').enqueue({
      steamId, kind: 'quest_streak', text: `${parts.join(', ')}. Keep it going tomorrow!`,
      dedupeKey: `quest-streak:${steamId}:${dayKey}`, env,
    });
  }
  return { days, bestDays: best, bonusCoins: paid ? bonus : 0, crateDue };
}

// Grants streak crates that are due. Call outside any open transaction. A
// crate the Arcade refuses (for example while crates are switched off) stays
// due and is retried, up to 20 times.
function grantDueCrates(steamId, {
  env = process.env,
  earn = (steam, key, family) => require('./arcadeRewards').earn(steam, key, family, 'quest'),
} = {}) {
  if (!enabled(env)) return [];
  const db = conn();
  const rows = db.prepare(`
    SELECT * FROM economy_quest_crates_due WHERE steam_id = ? AND granted = 0 AND attempts < 20 ORDER BY created_at
  `).all(steamId);
  const granted = [];
  for (const row of rows) {
    try {
      earn(steamId, row.request_key, row.family);
      db.prepare('UPDATE economy_quest_crates_due SET granted = 1, attempts = attempts + 1 WHERE request_key = ?').run(row.request_key);
      granted.push(row.request_key);
    } catch (error) {
      db.prepare('UPDATE economy_quest_crates_due SET attempts = attempts + 1 WHERE request_key = ?').run(row.request_key);
      console.warn('[quest-streak-crate]', error.message);
    }
  }
  return granted;
}

function announceCompletion(steamId, { kind, id, title, rewardText, periodKey }, env = process.env) {
  if (!enabled(env) || !config(env).messages) return;
  require('./privateMessageService').enqueue({
    steamId, kind: `quest_${kind}`, text: `Quest done: ${title}. ${rewardText}`,
    dedupeKey: `quest-done:${steamId}:${id}:${periodKey}`, env,
  });
}

// Once a day, when a player is first seen online, remind them what is left.
function remindIfDue(steamId, status, { env = process.env } = {}) {
  if (!enabled(env) || !config(env).messages || !status) return false;
  const dayKey = status.dailyPeriodKey;
  const result = conn().prepare('INSERT OR IGNORE INTO economy_quest_reminders (steam_id, day_key) VALUES (?, ?)').run(steamId, dayKey);
  if (result.changes === 0) return false;
  const open = [...(status.quests || []), ...(status.challenges || [])]
    .filter((item) => item.cadence === 'daily' && !item.completed)
    .map((item) => item.title);
  if (!open.length) return false;
  const streak = status.streak;
  let text = `Today's quests: ${open.join(', ')}.`;
  if (streak?.currentDays) text += ` Your streak is ${streak.currentDays} day${streak.currentDays === 1 ? '' : 's'}.`;
  if (streak?.atRisk) text += ' Finish one today to keep it.';
  require('./privateMessageService').enqueue({
    steamId, kind: 'quest_reminder', text, dedupeKey: `quest-reminder:${steamId}:${dayKey}`, env,
  });
  return true;
}

module.exports = {
  FEATURED_QUESTS,
  FEATURED_CHALLENGES,
  enabled,
  config,
  isActiveQuest,
  isActiveChallenge,
  questBoost,
  challengeReward,
  presentQuest,
  presentChallenge,
  streakStatus,
  recordDailyCompletion,
  grantDueCrates,
  announceCompletion,
  remindIfDue,
};

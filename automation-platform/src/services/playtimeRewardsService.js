const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const quests = require('./questBoostService');
const supporterBonuses = require('./supporterBonusService');

const db = store.db;

function enabled() {
  return String(process.env.WALLET_PLAYTIME_REWARDS_ENABLED || '').toLowerCase() === 'true';
}

function coinsPerInterval() {
  const value = Number(process.env.WALLET_PLAYTIME_COINS_PER_5_MINUTES || 0);
  return Number.isSafeInteger(value) ? Math.max(0, Math.min(100000, value)) : 0;
}

function intervalSeconds() {
  return 300;
}

function maxSampleGapSeconds() {
  const value = Number(process.env.WALLET_PLAYTIME_MAX_SAMPLE_GAP_SECONDS || 90);
  return Math.max(30, Math.min(600, Number.isFinite(value) ? value : 90));
}

function state() {
  return {
    enabled: enabled(),
    coinsPer5Minutes: coinsPerInterval(),
    intervalSeconds: intervalSeconds(),
    maxSampleGapSeconds: maxSampleGapSeconds(),
    configured: coinsPerInterval() > 0,
  };
}

function questMaxSampleGapSeconds(expectedIntervalMs = 0) {
  // Keep the wallet's payout policy separate from quest tracking. Direct RCON
  // samples arrive every 5–10 minutes; allow one interval plus scheduling jitter.
  const fallback = Math.max(maxSampleGapSeconds(), Number(expectedIntervalMs) / 1000 + 30);
  const configured = Number(process.env.QUEST_MAX_SAMPLE_GAP_SECONDS || fallback);
  return Math.max(30, Math.min(630, Number.isFinite(configured) ? configured : fallback));
}

function rewardOnlinePlayers(players, { nowMs = Date.now(), expectedIntervalMs = 0 } = {}) {
  const rewardEnabled = enabled();
  const coins = coinsPerInterval();
  const payoutsEnabled = rewardEnabled && coins > 0;

  const playersBySteam = new Map();
  for (const player of players || []) {
    const steamId = String(player?.steamId || '').trim();
    if (!/^\d{17}$/.test(steamId)) continue;
    playersBySteam.set(steamId, player);
  }
  const ids = [...playersBySteam.keys()];

  let rewardedPlayers = 0;
  let coinsAwarded = 0;
  let intervalsAwarded = 0;
  const intervalMs = intervalSeconds() * 1000;
  const maxGapMs = maxSampleGapSeconds() * 1000;
  const questMaxGapMs = questMaxSampleGapSeconds(expectedIntervalMs) * 1000;

  for (const steamId of ids) {
    db.exec('BEGIN IMMEDIATE');
    try {
      store.ensureWallet(steamId);
      const prior = db.prepare('SELECT * FROM economy_playtime_progress WHERE steam_id = ?').get(steamId);
      // A cached/replayed snapshot is not a new observation and must not reset
      // a streak or move the checkpoint backwards.
      if (prior && Number(nowMs) <= Number(prior.last_seen_ms)) {
        db.exec('COMMIT');
        continue;
      }
      const elapsedMs = prior ? Math.max(0, Number(nowMs) - Number(prior.last_seen_ms)) : 0;
      const continuous = Boolean(prior && elapsedMs > 0 && elapsedMs <= maxGapMs);
      const countElapsed = continuous ? elapsedMs : 0;
      const questContinuous = Boolean(prior && elapsedMs > 0 && elapsedMs <= questMaxGapMs);
      const questProgress = quests.updateQuestProgress(steamId, {
        elapsedSeconds: questContinuous ? Math.floor(elapsedMs / 1000) : 0,
        continuous: questContinuous,
        nowMs,
        player: playersBySteam.get(steamId) || null,
      });
      const activeBoostPercent = Number(questProgress.quests.activeBoostPercent || 0);
      const accruedMs = payoutsEnabled
        ? Math.max(0, Number(prior?.accrued_ms || 0)) + countElapsed
        : 0;
      const due = payoutsEnabled ? Math.floor(accruedMs / intervalMs) : 0;
      const remainder = payoutsEnabled ? accruedMs % intervalMs : 0;
      let rewardedIntervals = Number(prior?.rewarded_intervals || 0);

      if (payoutsEnabled && due > 0) {
        for (let index = 0; index < due; index += 1) {
          const sequence = rewardedIntervals + 1;
          const key = `playtime:${steamId}:${sequence}`;
          const existing = db.prepare('SELECT id FROM economy_wallet_ledger WHERE idempotency_key = ?').get(key);
          if (!existing) {
            const bonusCoins = Math.floor((coins * activeBoostPercent) / 100);
            const questBoostedCoins = coins + bonusCoins;
            const supporter = supporterBonuses.applyBonus(questBoostedCoins, steamId);
            const payoutCoins = supporter.payoutCoins;
            const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
            const nextBalance = Number(wallet.balance) + payoutCoins;
            db.prepare('UPDATE economy_wallets SET balance = ?, updated_at = datetime(\'now\') WHERE steam_id = ?')
              .run(nextBalance, steamId);
            db.prepare(`
              INSERT INTO economy_wallet_ledger
                (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
              VALUES (?, ?, ?, 'playtime_reward', ?, ?, 'playtime_interval', ?, ?)
            `).run(
              randomUUID(),
              steamId,
              payoutCoins,
              [
                `Online playtime reward: ${coins} base`,
                activeBoostPercent > 0 ? `+${activeBoostPercent}% quest boost` : null,
                supporter.multiplier > 1
                  ? `×${supporter.multiplier} ${supporter.tier} supporter multiplier`
                  : null,
              ].filter(Boolean).join(' '),
              key,
              String(sequence),
              JSON.stringify({
                intervalSeconds: 300,
                sequence,
                baseCoins: coins,
                boostPercent: activeBoostPercent,
                bonusCoins,
                questBoostPercent: activeBoostPercent,
                questBonusCoins: bonusCoins,
                questBoostedCoins,
                supporterTier: supporter.tier,
                supporterMultiplier: supporter.multiplier,
                supporterBonusCoins: supporter.supporterBonusCoins,
                payoutCoins,
              })
            );
            coinsAwarded += payoutCoins;
            intervalsAwarded += 1;
          }
          rewardedIntervals = sequence;
        }
        rewardedPlayers += 1;
      }

      db.prepare(`
        INSERT INTO economy_playtime_progress
          (steam_id, last_seen_ms, accrued_ms, rewarded_intervals, updated_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(steam_id) DO UPDATE SET
          last_seen_ms = excluded.last_seen_ms,
          accrued_ms = excluded.accrued_ms,
          rewarded_intervals = excluded.rewarded_intervals,
          updated_at = datetime('now')
      `).run(steamId, Number(nowMs), remainder, rewardedIntervals);
      db.exec('COMMIT');
      // Earned Arcade crates count the same continuous online time.
      try {
        require('./crateExtrasService').recordPlaytime(steamId, countElapsed, { now: Number(nowMs) });
      } catch (error) {
        console.warn('[crate-earn]', error.message);
      }
      try {
        require('./valleyPointsService').recordPlaytime(steamId, countElapsed);
      } catch (error) {
        console.warn('[valley-points]', error.message);
      }
      try {
        require('./questsV2Service').grantDueCrates(steamId);
      } catch (error) {
        console.warn('[quest-streak-crate]', error.message);
      }
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  return {
    skipped: !payoutsEnabled,
    reason: payoutsEnabled ? null : rewardEnabled ? 'coins-not-configured' : 'disabled',
    onlinePlayers: ids.length,
    trackedPlayers: ids.length,
    rewardedPlayers,
    intervalsAwarded,
    coinsAwarded,
    coinsPer5Minutes: coins,
  };
}

module.exports = {
  enabled,
  coinsPerInterval,
  intervalSeconds,
  maxSampleGapSeconds,
  questMaxSampleGapSeconds,
  state,
  rewardOnlinePlayers,
};

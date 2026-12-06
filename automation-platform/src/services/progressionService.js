const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const evidenceReview = require('./achievementEvidenceReview').createAchievementEvidenceReview(store.db);
const sourceTimeEvidence = require('./progressionSourceTime');

const { PLAYTIME_XP_PER_5_MINUTES, MAX_LEVEL, xpToReachLevel, levelFromXp } = require('./progressionRules');
const LEVEL_REWARD_VC = 100;

const QUEST_XP = Object.freeze({
  'daily-consecutive-1h': 250,
  'daily-total-3h': 400,
  'daily-total-6h': 600,
  'weekly-total-12h': 750,
  'weekly-total-24h': 1200,
});

const RANKS = Object.freeze([
  { level: 1, name: 'Hypsilophodon' },
  { level: 5, name: 'Dryosaurus' },
  { level: 10, name: 'Beipiaosaurus' },
  { level: 15, name: 'Troodon' },
  { level: 20, name: 'Gallimimus' },
  { level: 25, name: 'Pachycephalosaurus' },
  { level: 30, name: 'Dilophosaurus' },
  { level: 35, name: 'Omniraptor' },
  { level: 40, name: 'Ceratosaurus' },
  { level: 45, name: 'Maiasaura' },
  { level: 50, name: 'Stegosaurus' },
  { level: 60, name: 'Deinosuchus' },
  { level: 70, name: 'Carnotaurus' },
  { level: 80, name: 'Triceratops' },
  { level: 90, name: 'Tyrannosaurus' },
  { level: 100, name: 'Hollow Valley Apex' },
]);

const ACHIEVEMENTS = Object.freeze([
  { id: 'territory-victory', title: 'Territory Victor', description: 'Participate in a verified Territory War capture.', type: 'territory_victories', threshold: 1 },
  { id: 'life-survival-10h', title: 'Enduring Survivor', description: 'Survive 10 recorded hours on one dinosaur life.', type: 'life_survival_seconds', threshold: 36000 },
  { id: 'nested-adult', title: 'Valley Born', description: 'Grow a verified nested dinosaur from juvenile to adult in one observed life.', type: 'nested_adult', threshold: 1 },
  { id: 'prime-observed', title: 'Prime Survivor', description: 'Have a dinosaur observed as Prime by the server.', type: 'prime_observed', threshold: 1 },
  { id: 'combat-species-5', title: 'Versatile Hunter', description: 'Kill players of five different recorded dinosaur species.', type: 'combat_species', threshold: 5 },
  { id: 'skins-10', title: 'Valley Collector', description: 'Own 10 distinct active skins through creation, purchase or a personal grant.', type: 'owned_skins', threshold: 10 },
  { id: 'first-level', title: 'Moving Up', description: 'Reach level 2.', type: 'level', threshold: 2 },
  { id: 'level-10', title: 'Valley Regular', description: 'Reach level 10.', type: 'level', threshold: 10 },
  { id: 'level-25', title: 'Valley Tracker', description: 'Reach level 25.', type: 'level', threshold: 25 },
  { id: 'level-50', title: 'Valley Veteran', description: 'Reach level 50.', type: 'level', threshold: 50 },
  { id: 'level-100', title: 'Hollow Valley Apex', description: 'Reach level 100.', type: 'level', threshold: 100 },
  { id: 'playtime-1h', title: 'First Hour', description: 'Log 1 verified hour in Hollow Valley.', type: 'playtime_minutes', threshold: 60 },
  { id: 'playtime-25h', title: 'Settling In', description: 'Log 25 verified hours in Hollow Valley.', type: 'playtime_minutes', threshold: 1500 },
  { id: 'playtime-100h', title: 'Valley Veteran', description: 'Log 100 verified hours in Hollow Valley.', type: 'playtime_minutes', threshold: 6000 },
  { id: 'playtime-250h', title: 'Ancient One', description: 'Log 250 verified hours in Hollow Valley.', type: 'playtime_minutes', threshold: 15000 },
  { id: 'playtime-500h', title: 'Living Fossil', description: 'Log 500 verified hours in Hollow Valley.', type: 'playtime_minutes', threshold: 30000 },
  { id: 'quest-1', title: 'Quest Started', description: 'Complete your first quest.', type: 'quests', threshold: 1 },
  { id: 'quest-25', title: 'Dedicated', description: 'Complete 25 quests.', type: 'quests', threshold: 25 },
  { id: 'quest-100', title: 'Quest Master', description: 'Complete 100 quests.', type: 'quests', threshold: 100 },
  { id: 'event-1', title: 'Event Goer', description: 'Attend your first confirmed event.', type: 'events', threshold: 1 },
  { id: 'event-10', title: 'Party Animal', description: 'Attend 10 confirmed events.', type: 'events', threshold: 10 },
  { id: 'event-25', title: 'Valley Socialite', description: 'Attend 25 confirmed events.', type: 'events', threshold: 25 },
]);

store.db.exec(`
  CREATE TABLE IF NOT EXISTS progression_players (
    steam_id TEXT PRIMARY KEY,
    xp INTEGER NOT NULL DEFAULT 0 CHECK(xp >= 0),
    level INTEGER NOT NULL DEFAULT 1 CHECK(level >= 1),
    playtime_last_seen_ms INTEGER,
    playtime_accrued_ms INTEGER NOT NULL DEFAULT 0 CHECK(playtime_accrued_ms >= 0),
    playtime_intervals INTEGER NOT NULL DEFAULT 0 CHECK(playtime_intervals >= 0),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS progression_xp_ledger (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount > 0),
    source TEXT NOT NULL,
    reason TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    reference_type TEXT,
    reference_id TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_progression_xp_steam_created
    ON progression_xp_ledger(steam_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS progression_achievements (
    steam_id TEXT NOT NULL,
    achievement_id TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    unlocked_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (steam_id, achievement_id)
  );
  CREATE INDEX IF NOT EXISTS idx_progression_achievements_steam
    ON progression_achievements(steam_id, unlocked_at DESC);

  CREATE TABLE IF NOT EXISTS progression_discord_links (
    discord_id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL UNIQUE,
    linked_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const sourceTimes=sourceTimeEvidence.createProgressionSourceTimeStore(store.db);
const achievementSourceTimes=require('./achievementSourceTime').createAchievementSourceTimeStore(store.db);
const levelSources=require('./achievementProgressionSource').createLevelSourceStore(store.db);
if (!store.db.prepare('PRAGMA table_info(progression_discord_links)').all().some((column) => column.name === 'discord_name')) {
  store.db.exec('ALTER TABLE progression_discord_links ADD COLUMN discord_name TEXT');
}

function parseJson(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function validateDiscordId(value) {
  const id = String(value || '').trim();
  if (!/^\d{15,22}$/.test(id)) throw new Error('Invalid Discord ID');
  return id;
}

function rankForLevel(level) {
  const current = Math.max(1, Number(level) || 1);
  let rank = RANKS[0];
  for (const candidate of RANKS) {
    if (candidate.level > current) break;
    rank = candidate;
  }
  return { ...rank };
}

function nextRankForLevel(level) {
  const current = Math.max(1, Number(level) || 1);
  const next = RANKS.find((candidate) => candidate.level > current);
  return next ? { ...next } : null;
}

function ensurePlayer(steamId) {
  const steam = store.validateSteamId(steamId);
  store.ensureWallet(steam);
  store.db.prepare(`
    INSERT INTO progression_players (steam_id, xp, level)
    VALUES (?, 0, 1)
    ON CONFLICT(steam_id) DO NOTHING
  `).run(steam);
  return store.db.prepare('SELECT * FROM progression_players WHERE steam_id = ?').get(steam);
}

function latestPlayerName(steamId) {
  const exists = store.db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'player_presence_sessions'"
  ).get();
  if (!exists) return null;
  return store.db.prepare(`
    SELECT player_name
    FROM player_presence_sessions
    WHERE steam_id = ? AND player_name IS NOT NULL AND trim(player_name) <> ''
    ORDER BY last_seen_at DESC
    LIMIT 1
  `).get(String(steamId))?.player_name || null;
}

function readAchievements(steamId) {
  const pending = evidenceReview.inspect(steamId);
  const withdrawn = evidenceReview.withdrawn(steamId);
  return store.db.prepare(`
    SELECT achievement_id, metadata_json, unlocked_at
    FROM progression_achievements
    WHERE steam_id = ?
    ORDER BY unlocked_at DESC, achievement_id ASC
  `).all(steamId).map((row) => {
    const definition = ACHIEVEMENTS.find((item) => item.id === row.achievement_id);
    return {
      id: row.achievement_id,
      title: definition?.title || row.achievement_id,
      description: definition?.description || '',
      unlockedAt: row.unlocked_at,
      ...(withdrawn.has(row.achievement_id) ? {verificationStatus:'withdrawn'} : pending.has(row.achievement_id) ? {verificationStatus:'under-review'} : {}),
      metadata: parseJson(row.metadata_json),
    };
  });
}

function countQuestCompletions(steamId) {
  const exists = store.db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'economy_quest_achievements'"
  ).get();
  if (!exists) return 0;
  return Number(store.db.prepare(
    'SELECT COUNT(*) AS count FROM economy_quest_achievements WHERE steam_id = ?'
  ).get(steamId)?.count || 0);
}

function countConfirmedEvents(steamId) {
  const exists = store.db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_attendance'"
  ).get();
  if (!exists) return 0;
  return Number(store.db.prepare(
    "SELECT COUNT(*) AS count FROM event_attendance WHERE steam_id = ? AND status = 'paid'"
  ).get(steamId)?.count || 0);
}

function countersFor(steamId) {
  const player = ensurePlayer(steamId);
  const survival = survivalEvidence(steamId);
  const nested = nestedAdultEvidence(steamId);
  return {
    level: Number(player.level) || 1,
    playtime_minutes: Number(player.playtime_intervals || 0) * 5,
    quests: countQuestCompletions(steamId),
    events: countConfirmedEvents(steamId),
    combat_species: countCombatSpecies(steamId),
    prime_observed: hasObservedPrime(steamId),
    nested_adult: nested ? 1 : 0,
    territory_victories: countTerritoryVictories(steamId),
    life_survival_seconds: Number(survival?.value || 0),
    evidence: {
      life_survival_seconds: survival ? { lifeId:survival.id, observedThrough:survival.achieved_at } : null,
      nested_adult: nested ? { lifeId:nested.id, juvenileAt:nested.juvenile_at, adultAt:nested.adult_at } : null,
    },
    // Catalog availability (including shared premium presets) is not ownership.
    // EXISTS prevents multiple entitlement paths from counting a preset twice.
    owned_skins: Number(store.db.prepare(`
      SELECT COUNT(*) AS count FROM economy_skin_presets p
      WHERE p.active = 1 AND (
        p.owner_steam_id = ? OR
        EXISTS (SELECT 1 FROM economy_skin_unlocks u WHERE u.preset_id = p.id AND u.steam_id = ?) OR
        EXISTS (SELECT 1 FROM economy_skin_grants g WHERE g.preset_id = p.id AND g.steam_id = ? AND g.revoked_at IS NULL)
      )
    `).get(steamId, steamId, steamId).count),
  };
}

function countCombatSpecies(steamId) {
  // Progression may start before the optional combat service migrates its table.
  if (!store.db.prepare('PRAGMA table_info(combat_events)').all().some(c => c.name === 'victim_species')) return 0;
  return Number(store.db.prepare(`SELECT COUNT(DISTINCT victim_species) AS count
    FROM combat_events WHERE killer_steam_id = ? AND killer_steam_id <> victim_steam_id
    AND victim_species IS NOT NULL`).get(steamId).count);
}

function countTerritoryVictories(steamId) {
  if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='progression_territory_winners'").get()) return 0;
  return Number(store.db.prepare('SELECT COUNT(*) AS n FROM progression_territory_winners WHERE steam_id=?').get(steamId).n);
}

function survivalEvidence(steamId) {
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('vl_lives','vl_records','vl_events')").all();
  if (tables.length !== 3) return null;
  const combatAvailable = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='combat_events'").get();
  const noUnimportedDeath = combatAvailable ? `AND NOT EXISTS (
    SELECT 1 FROM combat_events c WHERE c.victim_steam_id=l.steam_id
    AND (CAST(strftime('%s',c.occurred_at) AS INTEGER)*1000 + CAST(substr(strftime('%f',c.occurred_at),4,3) AS INTEGER))
      BETWEEN l.started_at AND r.achieved_at)` : '';
  return store.db.prepare(`SELECT l.id,r.value,r.achieved_at FROM vl_lives l
    JOIN vl_records r ON r.subject=l.id AND r.scope='all' AND r.metric='survival_seconds'
    WHERE l.steam_id=? AND r.value>=36000
    AND r.achieved_at<=l.last_at AND r.value*1000<=r.achieved_at-l.started_at
    AND (l.ended_at IS NULL OR l.ended_at>=r.achieved_at)
    AND NOT EXISTS (SELECT 1 FROM vl_events d WHERE json_extract(d.payload,'$.type')='combat_death'
      AND json_extract(d.payload,'$.steamId')=l.steam_id
      AND d.occurred_at BETWEEN l.started_at AND r.achieved_at)
    ${noUnimportedDeath} ORDER BY r.achieved_at,l.id LIMIT 1`).get(steamId) || null;
}

function hasObservedPrime(steamId) {
  const columns = new Set(store.db.prepare('PRAGMA table_info(prime_tracker_lives)').all().map(c => c.name));
  if (!['steam_id', 'is_prime', 'prime_started_at', 'prime_preexisting'].every(c => columns.has(c))) return 0;
  // Recognize observed status, including preexisting Prime. This does not infer
  // natural attainment, original attainment time, or Prime from growth alone.
  return store.db.prepare(`SELECT 1 FROM prime_tracker_lives WHERE steam_id = ?
    AND (is_prime = 1 OR prime_started_at IS NOT NULL OR prime_preexisting = 1) LIMIT 1`).get(steamId) ? 1 : 0;
}

function nestedAdultEvidence(steamId) {
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('vl_lives','vl_parents','vl_growth_milestones','vl_events')").all();
  if (tables.length !== 4) return null;
  // Do not wait for the periodic Legacy importer to notice a known death.
  const combatAvailable = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='combat_events'").get();
  const noUnimportedDeath = combatAvailable ? `AND NOT EXISTS (
    SELECT 1 FROM combat_events c WHERE c.victim_steam_id=l.steam_id
    AND (CAST(strftime('%s',c.occurred_at) AS INTEGER)*1000 + CAST(substr(strftime('%f',c.occurred_at),4,3) AS INTEGER))
      BETWEEN g.juvenile_at AND g.adult_at)` : '';
  return store.db.prepare(`SELECT l.id,g.juvenile_at,g.adult_at FROM vl_lives l
    JOIN vl_growth_milestones g ON g.life_id=l.id
    WHERE l.steam_id=? AND g.adult_at>g.juvenile_at
    AND (l.ended_at IS NULL OR l.ended_at>=g.adult_at)
    AND EXISTS (SELECT 1 FROM vl_parents p WHERE p.child=l.id)
    AND EXISTS (SELECT 1 FROM vl_events h WHERE h.id='hatch:'||l.id
      AND json_extract(h.payload,'$.type')='hatch'
      AND length(trim(json_extract(h.payload,'$.evidence')))>0)
    AND NOT EXISTS (SELECT 1 FROM vl_events d WHERE json_extract(d.payload,'$.type')='combat_death'
      AND json_extract(d.payload,'$.steamId')=l.steam_id
      AND d.occurred_at BETWEEN g.juvenile_at AND g.adult_at)
    ${noUnimportedDeath} ORDER BY g.adult_at,l.id LIMIT 1`).get(steamId) || null;
}

function unlockEligibleAchievements(steamId) {
  const steam = store.validateSteamId(steamId);
  const counters = countersFor(steam);
  const unlocked = [];

  store.db.exec('SAVEPOINT progression_achievement_unlock');
  try {
  for (const definition of ACHIEVEMENTS) {
    if (Number(counters[definition.type] || 0) < Number(definition.threshold || 0)) continue;
    const result = store.db.prepare(`
      INSERT INTO progression_achievements (steam_id, achievement_id, metadata_json)
      VALUES (?, ?, ?)
      ON CONFLICT(steam_id, achievement_id) DO NOTHING
    `).run(steam, definition.id, JSON.stringify({
      type: definition.type,
      threshold: definition.threshold,
      value: Number(counters[definition.type] || 0),
      ...(counters.evidence?.[definition.type] ? { evidence:counters.evidence[definition.type] } : {}),
    }));
    if (Number(result.changes || 0) > 0) {
      achievementSourceTimes.recordNewAward(steam,definition.id);
      unlocked.push({ ...definition });
    }
  }
  store.db.exec('RELEASE progression_achievement_unlock');
  } catch(error) { store.db.exec('ROLLBACK TO progression_achievement_unlock; RELEASE progression_achievement_unlock'); throw error; }
  return unlocked;
}

function creditLevelRewardsInTransaction(steamId, oldLevel, newLevel) {
  const rewardedLevels = [];
  for (let level = Math.max(2, Number(oldLevel) + 1); level <= Number(newLevel); level += 1) {
    const key = `progression-level:${steamId}:${level}`;
    const existing = store.db.prepare(
      'SELECT id FROM economy_wallet_ledger WHERE idempotency_key = ?'
    ).get(key);
    if (existing) continue;

    const wallet = store.db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
    const nextBalance = Number(wallet?.balance || 0) + LEVEL_REWARD_VC;
    const rank = rankForLevel(level);
    store.db.prepare(`
      UPDATE economy_wallets
      SET balance = ?, updated_at = datetime('now')
      WHERE steam_id = ?
    `).run(nextBalance, steamId);
    store.db.prepare(`
      INSERT INTO economy_wallet_ledger
        (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
      VALUES (?, ?, ?, 'progression_level_reward', ?, ?, 'progression_level', ?, ?)
    `).run(
      randomUUID(),
      steamId,
      LEVEL_REWARD_VC,
      `Level ${level} reward (+${LEVEL_REWARD_VC} VC)`,
      key,
      String(level),
      JSON.stringify({ level, rank: rank.name, rewardVc: LEVEL_REWARD_VC })
    );
    rewardedLevels.push(level);
  }
  return rewardedLevels;
}

function awardXp({
  steamId,
  amount,
  source,
  reason,
  idempotencyKey,
  referenceType = null,
  referenceId = null,
  metadata = {},
  sourceTime = null,
}) {
  const steam = store.validateSteamId(steamId);
  const xpAmount = Number(amount);
  const xpSource = String(source || '').trim();
  const xpReason = String(reason || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!Number.isSafeInteger(xpAmount) || xpAmount <= 0 || xpAmount > 1000000) {
    throw new Error('XP amount must be a positive whole number');
  }
  if (!xpSource || !xpReason || !key) throw new Error('XP source, reason and idempotency key are required');
  if (key.length > 160) throw new Error('XP idempotency key is too long');

  ensurePlayer(steam);
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const existing = store.db.prepare(
      'SELECT * FROM progression_xp_ledger WHERE idempotency_key = ?'
    ).get(key);
    if (existing) {
      if (existing.steam_id !== steam || Number(existing.amount) !== xpAmount || existing.source !== xpSource) {
        throw new Error('XP idempotency key already exists with different data');
      }
      store.db.exec('COMMIT');
      return { duplicate: true, rewardedLevels: [], profile: readProfile(steam) };
    }

    const before = store.db.prepare('SELECT * FROM progression_players WHERE steam_id = ?').get(steam);
    const oldLevel = Number(before.level) || 1;
    const nextXp = Number(before.xp || 0) + xpAmount;
    const newLevel = levelFromXp(nextXp);

    const ledgerId=randomUUID();
    store.db.prepare(`
      INSERT INTO progression_xp_ledger
        (id, steam_id, amount, source, reason, idempotency_key, reference_type, reference_id, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ledgerId,
      steam,
      xpAmount,
      xpSource,
      xpReason,
      key,
      referenceType ? String(referenceType) : null,
      referenceId ? String(referenceId) : null,
      JSON.stringify(metadata || {})
    );
    sourceTimes.recordNewGrant(ledgerId,{source:xpSource,referenceType,sourceTime});
    levelSources.record(ledgerId,{steamId:steam,oldXp:Number(before.xp || 0),newXp:nextXp,oldLevel,newLevel});

    store.db.prepare(`
      UPDATE progression_players
      SET xp = ?, level = ?, updated_at = datetime('now')
      WHERE steam_id = ?
    `).run(nextXp, newLevel, steam);

    const rewardedLevels = creditLevelRewardsInTransaction(steam, oldLevel, newLevel);
    store.db.exec('COMMIT');

    const unlockedAchievements = unlockEligibleAchievements(steam);
    return {
      duplicate: false,
      xpAwarded: xpAmount,
      oldLevel,
      newLevel,
      levelsGained: Math.max(0, newLevel - oldLevel),
      rewardedLevels,
      vcAwarded: rewardedLevels.length * LEVEL_REWARD_VC,
      unlockedAchievements,
      profile: readProfile(steam),
    };
  } catch (error) {
    try { store.db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function maxSampleGapSeconds() {
  const value = Number(process.env.PROGRESSION_MAX_SAMPLE_GAP_SECONDS || process.env.WALLET_PLAYTIME_MAX_SAMPLE_GAP_SECONDS || 90);
  return Math.max(30, Math.min(600, Number.isFinite(value) ? value : 90));
}

function trackOnlinePlayers(players, { nowMs = Date.now() } = {}) {
  const ids = [...new Set((players || [])
    .map((player) => String(player?.steamId || '').trim())
    .filter((steamId) => /^\d{17}$/.test(steamId)))];
  const intervalMs = 5 * 60 * 1000;
  const maxGapMs = maxSampleGapSeconds() * 1000;
  const summary = {
    trackedPlayers: ids.length,
    intervalsAwarded: 0,
    xpAwarded: 0,
    levelsGained: 0,
    vcAwarded: 0,
  };

  for (const steam of ids) {
    const prior = ensurePlayer(steam);
    const elapsedMs = prior.playtime_last_seen_ms === null
      ? 0
      : Math.max(0, Number(nowMs) - Number(prior.playtime_last_seen_ms));
    const continuous = prior.playtime_last_seen_ms !== null && elapsedMs > 0 && elapsedMs <= maxGapMs;
    const accrued = Number(prior.playtime_accrued_ms || 0) + (continuous ? elapsedMs : 0);
    const due = Math.floor(accrued / intervalMs);
    const remainder = accrued % intervalMs;
    let sequence = Number(prior.playtime_intervals || 0);

    for (let index = 0; index < due; index += 1) {
      sequence += 1;
      const result = awardXp({
        steamId: steam,
        amount: PLAYTIME_XP_PER_5_MINUTES,
        source: 'playtime',
        reason: 'Verified Hollow Valley playtime',
        idempotencyKey: `progression-playtime:${steam}:${sequence}`,
        referenceType: 'playtime_interval',
        referenceId: String(sequence),
        metadata: { intervalMinutes: 5, sequence },
        sourceTime: {at:Number(nowMs),basis:'playtime-observation'},
      });
      if (!result.duplicate) {
        summary.intervalsAwarded += 1;
        summary.xpAwarded += PLAYTIME_XP_PER_5_MINUTES;
        summary.levelsGained += Number(result.levelsGained || 0);
        summary.vcAwarded += Number(result.vcAwarded || 0);
      }
    }

    store.db.prepare(`
      UPDATE progression_players
      SET playtime_last_seen_ms = ?,
          playtime_accrued_ms = ?,
          playtime_intervals = ?,
          updated_at = datetime('now')
      WHERE steam_id = ?
    `).run(Number(nowMs), remainder, sequence, steam);

    syncQuestXp(steam);
    syncEventXp(steam);
    unlockEligibleAchievements(steam);
  }

  return summary;
}

function syncQuestXp(steamId) {
  const steam = store.validateSteamId(steamId);
  const exists = store.db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'economy_quest_achievements'"
  ).get();
  if (!exists) return { checked: 0, awarded: 0 };

  const rows = store.db.prepare(`
    SELECT quest_id, period_key, achieved_at
    FROM economy_quest_achievements
    WHERE steam_id = ?
    ORDER BY achieved_at ASC
  `).all(steam);
  let awarded = 0;
  for (const row of rows) {
    const amount = Number(QUEST_XP[row.quest_id] || 250);
    const result = awardXp({
      steamId: steam,
      amount,
      source: 'quest',
      reason: `Quest completed: ${row.quest_id}`,
      idempotencyKey: `progression-quest:${steam}:${row.quest_id}:${row.period_key}`,
      referenceType: 'quest',
      referenceId: `${row.quest_id}:${row.period_key}`,
      metadata: { questId: row.quest_id, periodKey: row.period_key, achievedAt: row.achieved_at },
      sourceTime: {at:sourceTimeEvidence.parseSourceTimestamp(row.achieved_at),basis:'quest-achievement'},
    });
    if (!result.duplicate) awarded += amount;
  }
  return { checked: rows.length, awarded };
}

function syncEventXp(steamId) {
  const steam = store.validateSteamId(steamId);
  const exists = store.db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_attendance'"
  ).get();
  if (!exists) return { checked: 0, awarded: 0 };

  const rows = store.db.prepare(`
    SELECT event_id, event_title, confirmed_at
    FROM event_attendance
    WHERE steam_id = ? AND status = 'paid'
    ORDER BY confirmed_at ASC
  `).all(steam);
  let awarded = 0;
  for (const row of rows) {
    const result = awardXp({
      steamId: steam,
      amount: 1000,
      source: 'event',
      reason: `Confirmed event attendance: ${row.event_title}`,
      idempotencyKey: `progression-event:${row.event_id}:${steam}`,
      referenceType: 'event',
      referenceId: row.event_id,
      metadata: { eventId: row.event_id, eventTitle: row.event_title, confirmedAt: row.confirmed_at },
      sourceTime: {at:sourceTimeEvidence.parseSourceTimestamp(row.confirmed_at),basis:'event-confirmation'},
    });
    if (!result.duplicate) awarded += 1000;
  }
  return { checked: rows.length, awarded };
}

function readProfile(steamId) {
  const steam = store.validateSteamId(steamId);
  const player = ensurePlayer(steam);
  const level = Number(player.level) || 1;
  const xp = Number(player.xp) || 0;
  const currentLevelXp = xpToReachLevel(level);
  const nextLevelXp = xpToReachLevel(Math.min(MAX_LEVEL, level + 1));
  const denominator = Math.max(1, nextLevelXp - currentLevelXp);
  const progressPercent = level >= MAX_LEVEL
    ? 100
    : Math.max(0, Math.min(100, Math.floor(((xp - currentLevelXp) / denominator) * 100)));

  return {
    steamId: steam,
    username: latestPlayerName(steam),
    xp,
    level,
    maxLevel: MAX_LEVEL,
    rank: rankForLevel(level),
    nextRank: nextRankForLevel(level),
    levelRewardVc: LEVEL_REWARD_VC,
    xpPer5Minutes: PLAYTIME_XP_PER_5_MINUTES,
    xpForCurrentLevel: currentLevelXp,
    xpForNextLevel: level >= MAX_LEVEL ? null : nextLevelXp,
    xpIntoLevel: Math.max(0, xp - currentLevelXp),
    xpNeededForNextLevel: level >= MAX_LEVEL ? 0 : Math.max(0, nextLevelXp - xp),
    progressPercent,
    verifiedPlaytimeMinutes: Number(player.playtime_intervals || 0) * 5,
    questsCompleted: countQuestCompletions(steam),
    eventsAttended: countConfirmedEvents(steam),
    achievements: readAchievements(steam),
    achievementCount: readAchievements(steam).filter(a=>a.verificationStatus!=='withdrawn').length,
  };
}

function getProfile(steamId, { sync = true } = {}) {
  const steam = store.validateSteamId(steamId);
  ensurePlayer(steam);
  if (sync) {
    syncQuestXp(steam);
    syncEventXp(steam);
    unlockEligibleAchievements(steam);
  }
  return readProfile(steam);
}

function cleanDiscordName(value) {
  const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 32 || /\d{15,}/.test(name) || /[<>@#]/.test(name)) return null;
  return name;
}

function linkDiscordIdentity({ steamId, discordId, discordName = null }) {
  const steam = store.validateSteamId(steamId);
  const discord = validateDiscordId(discordId);
  const name = cleanDiscordName(discordName);
  ensurePlayer(steam);
  store.db.exec('BEGIN IMMEDIATE');
  try {
    store.db.prepare('DELETE FROM progression_discord_links WHERE steam_id = ? AND discord_id <> ?')
      .run(steam, discord);
    store.db.prepare(`
      INSERT INTO progression_discord_links (discord_id, steam_id, discord_name)
      VALUES (?, ?, ?)
      ON CONFLICT(discord_id) DO UPDATE SET
        steam_id = excluded.steam_id,
        discord_name = COALESCE(excluded.discord_name, progression_discord_links.discord_name),
        updated_at = datetime('now')
    `).run(discord, steam, name);
    store.db.exec('COMMIT');
  } catch (error) {
    try { store.db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return { steamId: steam, discordId: discord, discordName: discordNameForSteam(steam) };
}

function discordNameForSteam(steamId) {
  try {
    const steam = store.validateSteamId(steamId);
    return cleanDiscordName(store.db.prepare(
      'SELECT discord_name FROM progression_discord_links WHERE steam_id = ?'
    ).get(steam)?.discord_name);
  } catch {
    return null;
  }
}

function steamIdForDiscord(discordId) {
  const discord = validateDiscordId(discordId);
  return store.db.prepare(
    'SELECT steam_id FROM progression_discord_links WHERE discord_id = ?'
  ).get(discord)?.steam_id || null;
}

function getProfileByDiscord(discordId) {
  const steamId = steamIdForDiscord(discordId);
  if (!steamId) return null;
  return getProfile(steamId);
}

function getLeaderboard({ limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(250, Number(limit) || 100));
  const rows = store.db.prepare(`
    SELECT steam_id, xp, level, playtime_intervals
    FROM progression_players
    ORDER BY level DESC, xp DESC, updated_at ASC
    LIMIT ?
  `).all(safeLimit);

  return rows.map((row, index) => ({
    position: index + 1,
    steamId: row.steam_id,
    username: latestPlayerName(row.steam_id),
    level: Number(row.level) || 1,
    xp: Number(row.xp) || 0,
    rank: rankForLevel(row.level),
    verifiedPlaytimeMinutes: Number(row.playtime_intervals || 0) * 5,
    achievementCount: Number(store.db.prepare(
      `SELECT COUNT(*) AS count FROM progression_achievements a WHERE steam_id = ?
       AND NOT EXISTS (SELECT 1 FROM progression_achievement_review_state s
         WHERE s.steam_id=a.steam_id AND s.achievement_id=a.achievement_id AND s.status='withdrawn')`
    ).get(row.steam_id)?.count || 0),
  }));
}

function achievementDefinitions() {
  return ACHIEVEMENTS.map((item) => ({ ...item }));
}

// Public title decoration needs saved evidence, not profile synchronization or rewards.
function getTitleEvidence(steamIds) {
  if(!Array.isArray(steamIds)||steamIds.length>800||steamIds.some(id=>typeof id!=='string'||!/^\d{17}$/.test(id))) {
    throw Object.assign(new Error('Up to 800 valid Steam identities are required'),{status:400});
  }
  const ids=[...new Set(steamIds)];
  const query=store.db.prepare(`SELECT a.achievement_id FROM progression_achievements a WHERE a.steam_id=?
    AND NOT EXISTS (SELECT 1 FROM progression_achievement_review_state s WHERE s.steam_id=a.steam_id AND s.achievement_id=a.achievement_id AND s.status='withdrawn')
    AND NOT EXISTS (SELECT 1 FROM progression_achievement_evidence_reviews r WHERE r.steam_id=a.steam_id AND r.achievement_id=a.achievement_id AND r.status='pending')`);
  return ids.map(steamId=>({steamId,achievementIds:query.all(steamId).map(a=>a.achievement_id)}));
}

module.exports = {
  PLAYTIME_XP_PER_5_MINUTES,
  LEVEL_REWARD_VC,
  QUEST_XP,
  RANKS,
  ACHIEVEMENTS,
  xpToReachLevel,
  levelFromXp,
  rankForLevel,
  nextRankForLevel,
  ensurePlayer,
  awardXp,
  trackOnlinePlayers,
  syncQuestXp,
  syncEventXp,
  unlockEligibleAchievements,
  getProfile,
  getProfileByDiscord,
  linkDiscordIdentity,
  discordNameForSteam,
  steamIdForDiscord,
  getLeaderboard,
  achievementDefinitions,
  getTitleEvidence,
};

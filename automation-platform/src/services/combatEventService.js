const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const questChallenges = require('./questBoostService');
const { canonicalCombatSpecies } = require('../config/combatSpecies');

const dbPath = process.env.AUTOMATION_DB_PATH || path.join(__dirname, '..', '..', 'data', 'automation.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS combat_events (
    id TEXT PRIMARY KEY,
    occurred_at TEXT NOT NULL,
    killer_steam_id TEXT,
    killer_name TEXT,
    victim_steam_id TEXT NOT NULL,
    victim_name TEXT,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_combat_events_occurred
    ON combat_events(occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_combat_events_killer
    ON combat_events(killer_steam_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_combat_events_victim
    ON combat_events(victim_steam_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_combat_events_semantic
    ON combat_events(occurred_at, victim_steam_id, killer_steam_id, source);
  CREATE INDEX IF NOT EXISTS idx_combat_events_spectator_window
    ON combat_events(source, julianday(occurred_at), killer_steam_id, victim_steam_id);

  CREATE TABLE IF NOT EXISTS combat_players (
    steam_id TEXT PRIMARY KEY,
    display_name TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS combat_stat_resets (
    steam_id TEXT PRIMARY KEY,
    reset_at TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const HOUR_MS = 60 * 60 * 1000;
// Additive upgrade: historical events retain unknown species, never inferred
// from a player's current dinosaur or another occurrence.
if (!db.prepare('PRAGMA table_info(combat_events)').all().some(c => c.name === 'victim_species')) {
  db.exec('ALTER TABLE combat_events ADD COLUMN victim_species TEXT');
}
for (const [column, type] of [
  ['killer_species_label', 'TEXT'],
  ['killer_growth', 'REAL'],
  ['killer_gender', 'TEXT'],
  ['victim_species_label', 'TEXT'],
  ['victim_growth', 'REAL'],
  ['victim_gender', 'TEXT'],
]) {
  if (!db.prepare('PRAGMA table_info(combat_events)').all().some(c => c.name === column)) {
    db.exec(`ALTER TABLE combat_events ADD COLUMN ${column} ${type}`);
  }
}
for (const column of ['killer_x', 'killer_y', 'killer_z', 'victim_x', 'victim_y', 'victim_z']) {
  if (!db.prepare('PRAGMA table_info(combat_events)').all().some(c => c.name === column)) {
    db.exec(`ALTER TABLE combat_events ADD COLUMN ${column} REAL`);
  }
}
const DAY_MS = 24 * HOUR_MS;
for (const [name, type] of [['killer_species', 'TEXT'], ['victim_growth', 'REAL'], ['event_location', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(combat_events)').all().some(column => column.name === name)) db.exec(`ALTER TABLE combat_events ADD COLUMN ${name} ${type}`);
}
const BRISBANE_OFFSET_MS = 10 * HOUR_MS;

function enabled(env = process.env) {
  return String(env.COMBAT_FEED_ENABLED || '').toLowerCase() === 'true';
}

function configured(env = process.env) {
  return Boolean(String(env.COMBAT_FEED_TOKEN || '').trim());
}

function sourceName(env = process.env) {
  const value = String(env.COMBAT_FEED_SOURCE || 'hollow-valley-game').trim();
  return /^[A-Za-z0-9_.:-]{2,80}$/.test(value) ? value : 'hollow-valley-game';
}

function state(env = process.env) {
  return { enabled: enabled(env), configured: configured(env), source: sourceName(env) };
}

function feedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateSteamId(value, { optional = false } = {}) {
  const steamId = String(value || '').trim();
  if (optional && !steamId) return null;
  if (!/^\d{17}$/.test(steamId)) throw feedError('COMBAT_EVENT_INVALID', 'Combat event Steam IDs must be 17 digits.');
  return steamId;
}

function validateEventId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(id)) {
    throw feedError('COMBAT_EVENT_INVALID', 'Combat event ID is missing or invalid.');
  }
  return id;
}

function cleanName(value) {
  const name = String(value || '').replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/\s+/g, ' ');
  return name ? name.slice(0, 80) : null;
}

function cleanSpeciesLabel(value) {
  const name = String(value || '').replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z][A-Za-z0-9' _-]{0,39}$/.test(name)) return null;
  return name;
}

function cleanGender(value) {
  const gender = String(value || '').trim();
  return /^[A-Za-z]{3,16}$/.test(gender) ? gender : null;
}

function cleanGrowth(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1.5) return null;
  return Math.round(number * 1e6) / 1e6;
}

function validateOccurredAt(value) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) {
    throw feedError('COMBAT_EVENT_INVALID', 'Combat event occurredAt must be a valid timestamp.');
  }
  if (time.getTime() > Date.now() + 5 * 60 * 1000) {
    throw feedError('COMBAT_EVENT_INVALID', 'Combat event occurredAt is too far in the future.');
  }
  return time.toISOString();
}

function finiteCoord(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function readLocation(value) {
  if (!value || typeof value !== 'object') return { x: null, y: null, z: null };
  return { x: finiteCoord(value.x), y: finiteCoord(value.y), z: finiteCoord(value.z) };
}

function normalizeEvent(input = {}, env = process.env) {
  let eventLocation = null;
  if (input.eventLocation != null) {
    const { x, y } = input.eventLocation;
    if (![x, y].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7)) throw feedError('COMBAT_EVENT_INVALID', 'Combat event location requires finite world coordinates.');
    eventLocation = JSON.stringify({ x, y });
  }
  if (input.victimGrowth != null && (typeof input.victimGrowth !== 'number' || !Number.isFinite(input.victimGrowth) || input.victimGrowth < 0 || input.victimGrowth > 1)) {
    throw feedError('COMBAT_EVENT_INVALID', 'Victim growth must be a number from zero to one.');
  }
  const victimSteamId = validateSteamId(input.victimSteamId);
  const killerSteamId = validateSteamId(input.killerSteamId, { optional: true });
  const killerLocation = readLocation(input.killerLocation);
  const victimLocation = readLocation(input.victimLocation);
  return {
    id: validateEventId(input.eventId || input.id),
    occurredAt: validateOccurredAt(input.occurredAt),
    killerSteamId,
    killerName: killerSteamId ? cleanName(input.killerName) : null,
    victimSteamId,
    victimName: cleanName(input.victimName),
    victimSpecies: canonicalCombatSpecies(input.victimSpecies),
    killerSpecies: killerSteamId ? canonicalCombatSpecies(input.killerSpecies) : null,
    eventLocation,
    victimSpeciesLabel: cleanSpeciesLabel(input.victimSpecies),
    victimGrowth: cleanGrowth(input.victimGrowth),
    victimGender: cleanGender(input.victimGender),
    killerSpeciesLabel: cleanSpeciesLabel(input.killerSpecies),
    killerGrowth: cleanGrowth(input.killerGrowth),
    killerGender: cleanGender(input.killerGender),
    source: sourceName(env),
    killerLocation,
    victimLocation,
  };
}

function getEvent(id) {
  return db.prepare('SELECT * FROM combat_events WHERE id = ?').get(String(id)) || null;
}

function getSemanticEvent(event) {
  return db.prepare(`
    SELECT *
    FROM combat_events
    WHERE occurred_at = ?
      AND victim_steam_id = ?
      AND source = ?
      AND (
        (killer_steam_id IS NULL AND ? IS NULL)
        OR killer_steam_id = ?
      )
    LIMIT 1
  `).get(
    event.occurredAt,
    event.victimSteamId,
    event.source,
    event.killerSteamId,
    event.killerSteamId
  ) || null;
}

function sameEvent(row, event) {
  return Boolean(row) &&
    row.occurred_at === event.occurredAt &&
    (row.killer_steam_id || null) === event.killerSteamId &&
    (row.killer_name || null) === event.killerName &&
    row.victim_steam_id === event.victimSteamId &&
    (row.victim_name || null) === event.victimName &&
    compatibleSpecies(row, event) &&
    compatibleDetails(row, event) &&
    row.source === event.source;
}

function compatibleSpecies(row, event) {
  // Mixed-version replay stays idempotent without enriching or erasing the
  // original evidence. Two contradictory known species still fail closed.
  return (!row.victim_species || !event.victimSpecies || row.victim_species === event.victimSpecies) &&
    (!row.killer_species || !event.killerSpecies || row.killer_species === event.killerSpecies) &&
    (!row.event_location || !event.eventLocation || row.event_location === event.eventLocation);
}

function blankDetail(value) {
  return value === null || value === undefined || value === '';
}

function compatibleDetail(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  return stored === incoming;
}

function compatibleGrowth(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  const left = Number(stored);
  const right = Number(incoming);
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) < 0.00001;
}

function speciesKey(value) {
  if (blankDetail(value)) return null;
  return canonicalCombatSpecies(value) || value;
}

function compatibleSpeciesLabel(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  return speciesKey(stored) === speciesKey(incoming);
}

function compatibleDetails(row, event) {
  // A later replay may omit growth or species. That does not fill the gap
  // and does not count as a different kill. Two known values that disagree do.
  // Labels that canonicalize to the same species are the same evidence.
  return compatibleSpeciesLabel(row.killer_species_label, event.killerSpeciesLabel)
    && compatibleSpeciesLabel(row.victim_species_label, event.victimSpeciesLabel)
    && compatibleDetail(row.killer_gender, event.killerGender)
    && compatibleDetail(row.victim_gender, event.victimGender)
    && compatibleGrowth(row.killer_growth, event.killerGrowth)
    && compatibleGrowth(row.victim_growth, event.victimGrowth);
}

function blankDetail(value) {
  return value === null || value === undefined || value === '';
}

function compatibleDetail(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  return stored === incoming;
}

function compatibleGrowth(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  const left = Number(stored);
  const right = Number(incoming);
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) < 0.00001;
}

function speciesKey(value) {
  if (blankDetail(value)) return null;
  return canonicalCombatSpecies(value) || value;
}

function compatibleSpeciesLabel(stored, incoming) {
  if (blankDetail(stored) || blankDetail(incoming)) return true;
  return speciesKey(stored) === speciesKey(incoming);
}

function compatibleDetails(row, event) {
  // A later replay may omit growth or species. That does not fill the gap
  // and does not count as a different kill. Two known values that disagree do.
  // Labels that canonicalize to the same species are the same evidence.
  return compatibleSpeciesLabel(row.killer_species_label, event.killerSpeciesLabel)
    && compatibleSpeciesLabel(row.victim_species_label, event.victimSpeciesLabel)
    && compatibleDetail(row.killer_gender, event.killerGender)
    && compatibleDetail(row.victim_gender, event.victimGender)
    && compatibleGrowth(row.killer_growth, event.killerGrowth)
    && compatibleGrowth(row.victim_growth, event.victimGrowth);
}

function upsertPlayer(steamId, displayName) {
  if (!steamId || !displayName) return;
  db.prepare(`
    INSERT INTO combat_players (steam_id, display_name, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(steam_id) DO UPDATE SET
      display_name = excluded.display_name,
      updated_at = datetime('now')
  `).run(steamId, displayName);
}

function trackQuestChallenges(row) {
  if (!row) return { skipped: true, duplicate: false, completed: [] };
  try {
    const result = questChallenges.recordCombatEvent({
      id: row.id,
      occurredAt: row.occurred_at,
      killerSteamId: row.killer_steam_id,
      victimSteamId: row.victim_steam_id,
    });
    if (result?.completed?.length) {
      try { require('./questsV2Service').grantDueCrates(row.killer_steam_id); }
      catch (error) { console.warn('[quest-streak-crate]', error.message); }
    }
    return result;
  } catch (error) {
    console.warn('[quest-combat]', error.message);
    return { skipped: true, duplicate: false, completed: [], error: error.message };
  }
}

function ingestEvent(input, { env = process.env } = {}) {
  if (!enabled(env)) throw feedError('COMBAT_FEED_DISABLED', 'Authoritative combat ingestion is disabled.');

  const event = normalizeEvent(input, env);
  const existing = getEvent(event.id);
  if (existing) {
    if (!sameEvent(existing, event)) {
      throw feedError('COMBAT_EVENT_CONFLICT', 'Combat event ID already exists with different event data.');
    }
    return { duplicate: true, event: existing, questChallenges: trackQuestChallenges(existing) };
  }

  const semanticExisting = getSemanticEvent(event);
  if (semanticExisting) {
    if (!compatibleSpecies(semanticExisting, event)) {
      throw feedError('COMBAT_EVENT_CONFLICT', 'Combat occurrence already exists with different species evidence.');
    }
    if (!compatibleDetails(semanticExisting, event)) {
      throw feedError('COMBAT_EVENT_CONFLICT', 'Combat occurrence already exists with different combat evidence.');
    }
    return { duplicate: true, event: semanticExisting, questChallenges: trackQuestChallenges(semanticExisting) };
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const raced = getEvent(event.id);
    if (raced) {
      if (!sameEvent(raced, event)) throw feedError('COMBAT_EVENT_CONFLICT', 'Combat event ID already exists with different event data.');
      db.exec('COMMIT');
      return { duplicate: true, event: raced, questChallenges: trackQuestChallenges(raced) };
    }

    const semanticRaced = getSemanticEvent(event);
    if (semanticRaced) {
      if (!compatibleSpecies(semanticRaced, event)) {
        throw feedError('COMBAT_EVENT_CONFLICT', 'Combat occurrence already exists with different species evidence.');
      }
      if (!compatibleDetails(semanticRaced, event)) {
        throw feedError('COMBAT_EVENT_CONFLICT', 'Combat occurrence already exists with different combat evidence.');
      }
      db.exec('COMMIT');
      return { duplicate: true, event: semanticRaced, questChallenges: trackQuestChallenges(semanticRaced) };
    }

    db.prepare(`
      INSERT INTO combat_events
        (id, occurred_at, killer_steam_id, killer_name, victim_steam_id, victim_name, source, victim_species, killer_species, event_location,
         killer_x, killer_y, killer_z, victim_x, victim_y, victim_z,
         killer_species_label, killer_growth, killer_gender, victim_species_label, victim_growth, victim_gender)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id,
      event.occurredAt,
      event.killerSteamId,
      event.killerName,
      event.victimSteamId,
      event.victimName,
      event.source,
      event.victimSpecies,
      event.killerSpecies,
      event.eventLocation,
      event.killerLocation?.x ?? null,
      event.killerLocation?.y ?? null,
      event.killerLocation?.z ?? null,
      event.victimLocation?.x ?? null,
      event.victimLocation?.y ?? null,
      event.victimLocation?.z ?? null,
      event.killerSpeciesLabel,
      event.killerGrowth,
      event.killerGender,
      event.victimSpeciesLabel,
      event.victimGrowth,
      event.victimGender
    );

    upsertPlayer(event.victimSteamId, event.victimName);
    if (event.killerSteamId && event.killerSteamId !== event.victimSteamId) {
      upsertPlayer(event.killerSteamId, event.killerName);
    }

    db.exec('COMMIT');
    const saved = getEvent(event.id);
    try {
      require('./killFeedService').recordCombatRow(saved);
    } catch (error) {
      console.warn('[kill-feed]', error.message);
    }
    try {
      require('./bountyService').recordKill(saved);
    } catch (error) {
      console.warn('[bounty]', error.message);
    }
    try {
      require('./heatService').recordKill(saved);
    } catch (error) {
      console.warn('[heat]', error.message);
    }
    try {
      require('./crateExtrasService').recordKill(saved);
    } catch (error) {
      console.warn('[crate-earn]', error.message);
    }
    try {
      require('./valleyPointsService').recordKill(saved);
    } catch (error) {
      console.warn('[valley-points]', error.message);
    }
    return { duplicate: false, event: saved, questChallenges: trackQuestChallenges(saved) };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function getPlayerReset(steamId) {
  const id = validateSteamId(steamId);
  return db.prepare(`
    SELECT r.steam_id, r.reset_at, r.reason, r.updated_at, p.display_name
    FROM combat_stat_resets r
    LEFT JOIN combat_players p ON p.steam_id = r.steam_id
    WHERE r.steam_id = ?
  `).get(id) || null;
}

function resetPlayerStats(steamId, { reason = 'Admin reset', resetAt = new Date().toISOString() } = {}) {
  const id = validateSteamId(steamId);
  const parsed = new Date(resetAt);
  if (!Number.isFinite(parsed.getTime())) throw feedError('COMBAT_RESET_INVALID', 'Combat reset timestamp is invalid.');
  if (parsed.getTime() > Date.now() + 5 * 60 * 1000) throw feedError('COMBAT_RESET_INVALID', 'Combat reset timestamp is too far in the future.');
  const timestamp = parsed.toISOString();
  const cleanReason = String(reason || 'Admin reset').trim().slice(0, 240) || 'Admin reset';
  const previous = getPlayerReset(id);

  db.prepare(`
    INSERT INTO combat_stat_resets (steam_id, reset_at, reason, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(steam_id) DO UPDATE SET
      reset_at = excluded.reset_at,
      reason = excluded.reason,
      updated_at = datetime('now')
  `).run(id, timestamp, cleanReason);

  const current = getPlayerReset(id);
  return {
    steamId: id,
    displayName: current?.display_name || null,
    resetAt: current?.reset_at || timestamp,
    reason: current?.reason || cleanReason,
    previousResetAt: previous?.reset_at || null,
  };
}

function brisbaneCalendarWindow(period, nowMs = Date.now()) {
  const safeNow = Number(nowMs);
  if (!Number.isFinite(safeNow)) throw new Error('Invalid leaderboard clock');
  if (!['daily', 'weekly'].includes(period)) return null;

  const local = new Date(safeNow + BRISBANE_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  let localStartMs = Date.UTC(year, month, day);

  if (period === 'weekly') {
    const daysSinceMonday = (local.getUTCDay() + 6) % 7;
    localStartMs -= daysSinceMonday * DAY_MS;
  }

  return {
    period,
    start: new Date(localStartMs - BRISBANE_OFFSET_MS).toISOString(),
    end: new Date(safeNow).toISOString(),
  };
}

function resolveLeaderboardWindow({ hours = 24 * 31, period = null, nowMs = Date.now() } = {}) {
  const calendar = brisbaneCalendarWindow(period, nowMs);
  if (calendar) {
    return {
      period: calendar.period,
      start: calendar.start,
      end: calendar.end,
      hours: Math.max(0, (Date.parse(calendar.end) - Date.parse(calendar.start)) / HOUR_MS),
    };
  }

  const safeHours = Math.max(1, Math.min(24 * 31, Number(hours) || 24 * 31));
  return {
    period: null,
    start: new Date(nowMs - safeHours * HOUR_MS).toISOString(),
    end: new Date(nowMs).toISOString(),
    hours: safeHours,
  };
}

function leaderboard({ hours = 24 * 31, period = null, limit = 100, nowMs = Date.now() } = {}) {
  const safeLimit = Math.max(1, Math.min(250, Number(limit) || 100));
  const window = resolveLeaderboardWindow({ hours, period, nowMs });
  const since = window.start;
  const until = window.end;

  const rows = db.prepare(`
    WITH
      kills AS (
        SELECT e.killer_steam_id AS steam_id, COUNT(*) AS kills
        FROM combat_events e
        LEFT JOIN combat_stat_resets r ON r.steam_id = e.killer_steam_id
        WHERE e.occurred_at >= ?
          AND e.occurred_at <= ?
          AND e.killer_steam_id IS NOT NULL
          AND e.killer_steam_id <> e.victim_steam_id
          AND (r.reset_at IS NULL OR e.occurred_at > r.reset_at)
        GROUP BY e.killer_steam_id
      ),
      deaths AS (
        SELECT e.victim_steam_id AS steam_id, COUNT(*) AS deaths
        FROM combat_events e
        LEFT JOIN combat_stat_resets r ON r.steam_id = e.victim_steam_id
        WHERE e.occurred_at >= ?
          AND e.occurred_at <= ?
          AND (r.reset_at IS NULL OR e.occurred_at > r.reset_at)
        GROUP BY e.victim_steam_id
      ),
      ids AS (
        SELECT steam_id FROM kills
        UNION
        SELECT steam_id FROM deaths
      )
    SELECT
      ids.steam_id,
      COALESCE(combat_players.display_name, 'Unknown') AS username,
      COALESCE(kills.kills, 0) AS kills,
      COALESCE(deaths.deaths, 0) AS deaths
    FROM ids
    LEFT JOIN kills ON kills.steam_id = ids.steam_id
    LEFT JOIN deaths ON deaths.steam_id = ids.steam_id
    LEFT JOIN combat_players ON combat_players.steam_id = ids.steam_id
  `).all(since, until, since, until).map((row) => {
    const kills = Number(row.kills) || 0;
    const deaths = Number(row.deaths) || 0;
    return {
      steamId: row.steam_id,
      username: row.username || 'Unknown',
      kills,
      deaths,
      kd: deaths > 0 ? Math.round((kills / deaths) * 100) / 100 : kills,
    };
  });

  const mostKills = rows
    .filter((row) => row.kills > 0)
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.username.localeCompare(b.username))
    .slice(0, safeLimit);

  const bestKd = rows
    .filter((row) => row.kills > 0)
    .sort((a, b) => b.kd - a.kd || b.kills - a.kills || a.deaths - b.deaths || a.username.localeCompare(b.username))
    .slice(0, safeLimit);

  const mostDeaths = rows
    .filter((row) => row.deaths > 0)
    .sort((a, b) => b.deaths - a.deaths || b.kills - a.kills || a.username.localeCompare(b.username))
    .slice(0, safeLimit);

  const summary = db.prepare(`
    SELECT COUNT(*) AS event_count, MAX(occurred_at) AS latest_event_at
    FROM combat_events
    WHERE occurred_at >= ? AND occurred_at <= ?
  `).get(since, until);

  return {
    ...state(),
    period: window.period,
    windowHours: window.hours,
    windowStart: since,
    windowEnd: until,
    eventCount: Number(summary?.event_count) || 0,
    latestEventAt: summary?.latest_event_at || null,
    mostKills,
    bestKd,
    mostDeaths,
  };
}

function locationFrom(row, prefix) {
  const x = row[`${prefix}_x`];
  const y = row[`${prefix}_y`];
  const z = row[`${prefix}_z`];
  if (![x, y].every((value) => value === null || value === undefined || Number.isFinite(Number(value)))) return null;
  if (x === null || x === undefined || y === null || y === undefined) return null;
  return { x: Number(x), y: Number(y), z: z === null || z === undefined ? null : Number(z) };
}

function listForTerritory({ since, limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(250, Number(limit) || 100));
  const after = since ? validateOccurredAt(since) : null;
  const rows = after
    ? db.prepare(`
        SELECT * FROM combat_events
        WHERE datetime(occurred_at) > datetime(?)
        ORDER BY occurred_at ASC, id ASC
        LIMIT ?
      `).all(after, safeLimit)
    : db.prepare(`
        SELECT * FROM combat_events
        ORDER BY occurred_at ASC, id ASC
        LIMIT ?
      `).all(safeLimit);
  return {
    events: rows.map((row) => ({
      id: row.id,
      eventId: row.id,
      occurredAt: row.occurred_at,
      killerSteamId: row.killer_steam_id,
      killerName: row.killer_name,
      victimSteamId: row.victim_steam_id,
      victimName: row.victim_name,
      victimSpecies: row.victim_species,
      killerLocation: locationFrom(row, 'killer'),
      victimLocation: locationFrom(row, 'victim'),
    })),
  };
}

// Most recent recorded kill the player took part in, as killer or victim.
// The game log records deaths, not hits, so this cannot see a fight that has
// not produced a kill yet.
function lastInvolvementAt(steamId) {
  const steam = String(steamId || '');
  if (!/^\d{17}$/.test(steam)) return null;
  const row = db.prepare(`
    SELECT MAX(occurred_at) AS last
    FROM combat_events
    WHERE killer_steam_id = ? OR victim_steam_id = ?
  `).get(steam, steam);
  const ms = Date.parse(row?.last || '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function reportContext(input){
  return require('./reportContextService').createReportContextSource({combatDb:db,readChat:()=>require('./chatFeedService').list({limit:500})}).read(input);
}

module.exports = {
  reportContext,
  enabled,
  lastInvolvementAt,
  configured,
  sourceName,
  state,
  normalizeEvent,
  ingestEvent,
  listForTerritory,
  getPlayerReset,
  resetPlayerStats,
  brisbaneCalendarWindow,
  leaderboard,
  _test: { db, getEvent, getSemanticEvent, resolveLeaderboardWindow },
};

'use strict';

// Automatic Compensation: after a verified server failure kills or corrupts a
// dinosaur, staff restore it with one action from the most recent valid
// snapshot taken before the failure.
//
// How it works:
// - While COMPENSATION_ENABLED is on, every live presence sample keeps a short
//   history per player (species, growth, sex, Prime, mutations), at most one
//   row per player every COMPENSATION_SNAPSHOT_MINUTES (default 5), kept for
//   COMPENSATION_RETENTION_HOURS (default 72).
// - Staff enter the player and the time of the failure. The service offers the
//   latest valid snapshots before that time.
// - Granting one writes a new DinoStorage slot (comp_...) through the existing
//   Admin Restore upload, which never overwrites an existing slot. The player
//   claims it in-game like any stored dinosaur. Nutrients are restored full.
// - Each snapshot can be granted once; a second grant for the same player and
//   incident is refused.
//
// Writing needs ADMIN_RESTORE_WRITE_ENABLED as well. Health and stamina come
// back at the game's defaults; only active mutation slots are known from the
// presence feed, so parent/elder mutation slots are not restored.

const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const auditService = require('./auditService');
const { classPathForSpecies } = require('./officialMarketplaceCatalogService');

const db = store.db;
const MINUTE = 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS compensation_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    steam_id TEXT NOT NULL,
    player_name TEXT,
    sampled_at TEXT NOT NULL,
    species TEXT,
    class_path TEXT,
    is_female INTEGER,
    growth REAL,
    is_prime INTEGER NOT NULL DEFAULT 0,
    mutations_json TEXT NOT NULL DEFAULT '[]',
    health REAL
  );
  CREATE INDEX IF NOT EXISTS idx_comp_snap_player ON compensation_snapshots(steam_id, sampled_at DESC);

  CREATE TABLE IF NOT EXISTS compensation_grants (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    source_snapshot_id INTEGER NOT NULL,
    snapshot_id INTEGER UNIQUE,
    incident_key TEXT,
    incident_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    staff_steam_id TEXT NOT NULL,
    slot TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'delivered', 'failed')),
    error TEXT,
    restore_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(steam_id, incident_key)
  );
  CREATE INDEX IF NOT EXISTS idx_comp_grants_created ON compensation_grants(created_at DESC);
`);

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function number(value, fallback, min, max) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function config(env = process.env) {
  return {
    enabled: flag(env.COMPENSATION_ENABLED),
    writeEnabled: env.ADMIN_RESTORE_WRITE_ENABLED === 'true',
    snapshotMinutes: number(env.COMPENSATION_SNAPSHOT_MINUTES, 5, 1, 60),
    retentionHours: number(env.COMPENSATION_RETENTION_HOURS, 72, 6, 24 * 30),
  };
}

function fail(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code };
  return error;
}

function steamId(value) {
  const id = String(value || '').trim();
  if (!/^\d{17}$/.test(id)) throw fail(400, 'INVALID_STEAM_ID', 'A valid 17-digit Steam ID is required.');
  return id;
}

function growthFraction(value) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return null;
  const fraction = n > 1.5 ? n / 100 : n;
  return Math.max(0, Math.min(1, fraction));
}

function speciesKey(value) {
  return String(value || '').trim().toLowerCase().replace(/^bp_/, '').replace(/_c$/, '').replace(/[^a-z]/g, '');
}

function femaleFrom(gender) {
  const g = String(gender ?? '').trim().toLowerCase();
  if (g === 'female' || g === 'f' || g === 'true') return 1;
  if (g === 'male' || g === 'm' || g === 'false') return 0;
  return null;
}

// Called with each accepted presence sample. Never throws into the feed.
function recordSnapshot(players, sampledAt, { env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !Array.isArray(players)) return { skipped: true };
  const at = Date.parse(sampledAt);
  if (!Number.isFinite(at)) return { skipped: true };
  const atIso = new Date(at).toISOString();
  const last = db.prepare('SELECT sampled_at FROM compensation_snapshots WHERE steam_id = ? ORDER BY sampled_at DESC LIMIT 1');
  const insert = db.prepare(`
    INSERT INTO compensation_snapshots
      (steam_id, player_name, sampled_at, species, class_path, is_female, growth, is_prime, mutations_json, health)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let recorded = 0;
  for (const player of players) {
    const id = String(player?.steamId || '');
    if (!/^\d{17}$/.test(id)) continue;
    const previous = last.get(id);
    if (previous && at - Date.parse(previous.sampled_at) < cfg.snapshotMinutes * MINUTE) continue;
    const species = speciesKey(player.species);
    const mutations = Array.isArray(player.mutations) ? player.mutations.map(String).filter(Boolean).slice(0, 16) : [];
    insert.run(
      id, player.name || null, atIso, species || null, classPathForSpecies(species),
      femaleFrom(player.gender), growthFraction(player.growth), player.isPrime === true ? 1 : 0,
      JSON.stringify(mutations), Number.isFinite(Number(player.health)) && player.health !== null ? Number(player.health) : null,
    );
    recorded += 1;
  }
  db.prepare('DELETE FROM compensation_snapshots WHERE sampled_at < ?').run(new Date(at - cfg.retentionHours * 3600 * 1000).toISOString());
  return { skipped: false, recorded };
}

function invalidReason(row) {
  if (!row.class_path) return 'Species is not one the restore system can create.';
  if (row.growth === null || row.growth <= 0) return 'Growth was not recorded.';
  if (row.health !== null && row.health <= 0) return 'The dinosaur was already dead in this sample.';
  return null;
}

function snapshotView(row) {
  const reason = invalidReason(row);
  return {
    id: row.id,
    sampledAt: row.sampled_at,
    name: row.player_name,
    species: row.species,
    growthPercent: row.growth === null ? null : Math.round(row.growth * 1000) / 10,
    sex: row.is_female === 1 ? 'Female' : row.is_female === 0 ? 'Male' : 'Unknown',
    isPrime: row.is_prime === 1,
    mutations: JSON.parse(row.mutations_json || '[]'),
    valid: !reason,
    invalidReason: reason,
    granted: Boolean(db.prepare('SELECT 1 FROM compensation_grants WHERE snapshot_id = ?').get(row.id)),
  };
}

function incidentTime(value) {
  const at = Date.parse(String(value || ''));
  if (!Number.isFinite(at)) throw fail(400, 'INVALID_TIME', 'Enter the time the failure happened.');
  return at;
}

// Snapshots before the failure, newest first. The first valid one is the default.
function candidates({ steamId: rawSteam, before, env = process.env, limit = 12 } = {}) {
  const cfg = config(env);
  const id = steamId(rawSteam);
  const at = incidentTime(before);
  const rows = db.prepare(`
    SELECT * FROM compensation_snapshots WHERE steam_id = ? AND sampled_at <= ? ORDER BY sampled_at DESC LIMIT ?
  `).all(id, new Date(at).toISOString(), Math.max(1, Math.min(50, Number(limit) || 12)));
  const snapshots = rows.map(snapshotView);
  return {
    state: state(env),
    steamId: id,
    before: new Date(at).toISOString(),
    recommendedId: snapshots.find((s) => s.valid && !s.granted)?.id ?? null,
    snapshots,
    enabled: cfg.enabled,
  };
}

function buildRestore(row, slot) {
  const mutations = JSON.parse(row.mutations_json || '[]');
  const restore = {
    classPath: row.class_path,
    slot,
    growth: Math.round(row.growth * 1e6) / 1e6,
    isPrime: row.is_prime === 1,
    fullNutrients: true,
  };
  if (row.is_female !== null) restore.isFemale = row.is_female === 1;
  if (mutations.length) {
    restore.mutations = Object.fromEntries(mutations.slice(0, 4).map((name, i) => [`Slot${i + 1}`, name]));
  }
  return restore;
}

async function grant({ steamId: rawSteam, snapshotId, incidentAt, reason, staffSteamId, env = process.env, upload } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) throw fail(403, 'COMPENSATION_DISABLED', 'Compensation is switched off.');
  if (!cfg.writeEnabled) throw fail(403, 'ADMIN_RESTORE_WRITE_DISABLED', 'Admin Restore uploads are switched off (ADMIN_RESTORE_WRITE_ENABLED).');
  const id = steamId(rawSteam);
  const staff = steamId(staffSteamId);
  const at = incidentTime(incidentAt);
  const why = String(reason || '').trim().slice(0, 300);
  if (why.length < 8) throw fail(400, 'REASON_REQUIRED', 'Describe the verified server failure (at least 8 characters).');
  const row = db.prepare('SELECT * FROM compensation_snapshots WHERE id = ? AND steam_id = ?').get(Number(snapshotId), id);
  if (!row) throw fail(404, 'SNAPSHOT_NOT_FOUND', 'That snapshot does not belong to this player.');
  if (Date.parse(row.sampled_at) > at) throw fail(400, 'SNAPSHOT_AFTER_FAILURE', 'Choose a snapshot from before the failure.');
  const invalid = invalidReason(row);
  if (invalid) throw fail(400, 'SNAPSHOT_INVALID', invalid);

  // One compensation per player per incident (failure time to the minute).
  const incidentKey = new Date(Math.floor(at / MINUTE) * MINUTE).toISOString();
  const grantId = randomUUID();
  const slot = `comp_${grantId.replace(/-/g, '').slice(0, 12)}`;
  const restore = buildRestore(row, slot);
  const now = new Date().toISOString();
  try {
    db.prepare(`
      INSERT INTO compensation_grants
        (id, steam_id, source_snapshot_id, snapshot_id, incident_key, incident_at, reason, staff_steam_id, slot, status, restore_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(grantId, id, row.id, row.id, incidentKey, new Date(at).toISOString(), why, staff, slot, JSON.stringify(restore), now, now);
  } catch (error) {
    if (/UNIQUE/i.test(error.message)) {
      throw fail(409, 'ALREADY_COMPENSATED', 'This player has already been compensated for this snapshot or incident.');
    }
    throw error;
  }

  const send = upload || ((args) => require('./adminRestoreService').uploadAdminRestore(args));
  try {
    const result = await send({ steamId: id, slot, restore });
    db.prepare("UPDATE compensation_grants SET status = 'delivered', updated_at = ? WHERE id = ?").run(new Date().toISOString(), grantId);
    record('compensation_grant', { grantId, steamId: id, snapshotId: row.id, slot, staff, reason: why });
    return { ok: true, grant: grantView(db.prepare('SELECT * FROM compensation_grants WHERE id = ?').get(grantId)), upload: result };
  } catch (error) {
    // Free the incident so staff can retry after fixing the cause.
    db.prepare("UPDATE compensation_grants SET status = 'failed', error = ?, incident_key = NULL, snapshot_id = NULL, updated_at = ? WHERE id = ?")
      .run(String(error.message || error).slice(0, 300), new Date().toISOString(), grantId);
    record('compensation_failed', { grantId, steamId: id, snapshotId: row.id, error: error.message });
    throw fail(502, 'COMPENSATION_UPLOAD_FAILED', `The restore could not be written: ${error.message}`);
  }
}

function record(action, details) {
  try { auditService.succeed(auditService.begin('admin_action', action, details)); } catch {}
}

function grantView(row) {
  return {
    id: row.id,
    steamId: row.steam_id,
    snapshotId: row.source_snapshot_id,
    incidentAt: row.incident_at,
    reason: row.reason,
    staffSteamId: row.staff_steam_id,
    slot: row.slot,
    status: row.status,
    error: row.error,
    restore: JSON.parse(row.restore_json),
    createdAt: row.created_at,
  };
}

function recentGrants({ limit = 30 } = {}) {
  return db.prepare('SELECT * FROM compensation_grants ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, Number(limit) || 30))).map(grantView);
}

function state(env = process.env) {
  const cfg = config(env);
  const latest = db.prepare('SELECT MAX(sampled_at) AS at, COUNT(*) AS n FROM compensation_snapshots').get();
  return {
    enabled: cfg.enabled,
    writeEnabled: cfg.writeEnabled,
    snapshotMinutes: cfg.snapshotMinutes,
    retentionHours: cfg.retentionHours,
    latestSnapshotAt: latest?.at || null,
    snapshotCount: Number(latest?.n || 0),
  };
}

module.exports = { config, state, recordSnapshot, candidates, grant, recentGrants, _test: { db, buildRestore, speciesKey } };

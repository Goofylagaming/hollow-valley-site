"use strict";
const { createSeasonTrackStore } = require('./seasonTrackStore');
const enabled = () => process.env.SEASON_TRACK_ENABLED === '1';
const available = () => enabled() || process.env.SEASON_TRACK_MANAGEMENT_ENABLED === '1';
const SEASON_TABLES = ['progression_seasons', 'progression_season_audit', 'progression_season_enrollments', 'progression_season_evidence',
  'progression_season_source_positions', 'progression_season_choices', 'progression_season_requests', 'progression_season_retention', 'progression_season_maintenance',
  'progression_season_achievement_cursors', 'progression_season_achievement_evidence', 'progression_xp_source_times'];
function schemaReady(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  return SEASON_TABLES.every(name => tables.has(name)) &&
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='progression_season_source_insert'").get());
}
// One-time, opt-in table setup (SEASON_TRACK_INITIALIZE=1). Takes a database
// snapshot first, only creates missing tables/triggers (CREATE IF NOT EXISTS),
// never stages or publishes a season and never grants XP.
function prepareSchema({ db, backup = () => require('./backupService').createBackup(), log = console.log } = {}) {
  if (process.env.SEASON_TRACK_INITIALIZE !== '1') return { skipped: true };
  db = db || require('./economyStore').db;
  if (schemaReady(db)) return { ready: true, created: false };
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  if (!tables.has('progression_xp_ledger') || !tables.has('progression_xp_source_times')) return { ready: false, created: false, reason: 'progression tables missing' };
  const snapshot = backup();
  if (!snapshot || snapshot.skipped) return { ready: false, created: false, reason: 'backup not taken' };
  createSeasonTrackStore(db, { initialize: true });
  log('[season-track] tables created after backup', snapshot.fileName);
  return { ready: schemaReady(db), created: true, backup: snapshot.fileName };
}
function open() {
  // Operator initialization is explicit. Visiting the page never installs an XP
  // trigger, creates a season catalog or grants permanent XP via reconciliation.
  const { db } = require('./economyStore');
  if (!schemaReady(db)) {
    throw Object.assign(new Error('Reviewed season tracking is not ready'), { status: 503 });
  }
  return createSeasonTrackStore(db, { initialize: false, writable: () => {
    if (process.env.SEASON_TRACK_READ_ONLY === '1') throw Object.assign(new Error('Season progress is read-only'), { status: 403 });
  } });
}
function get() {
  if (!available()) throw Object.assign(new Error('Season tracking is not enabled'), { status: 503 });
  return open();
}
function maintain() {
  if (process.env.SEASON_TRACK_MAINTENANCE_ENABLED !== '1' || process.env.SEASON_TRACK_READ_ONLY === '1') return { skipped: true };
  return open().maintain();
}
function collect() {
  if (process.env.SEASON_TRACK_COLLECTION_ENABLED !== '1' || !enabled() || process.env.SEASON_TRACK_READ_ONLY === '1') return { skipped: true };
  return open().collect();
}
let timer = null, cancelTimer = clearInterval;
// The jobs run every minute; when the tables were never initialised the same
// line was logged twice a minute forever. Log the first failure, then at most
// once an hour per area.
const lastReported = new Map();
function defaultReport(area, now = Date.now()) {
  if (now - (lastReported.get(area) || 0) < 3600000) return false;
  lastReported.set(area, now);
  console.error('[season-track]', area === 'collection' ? 'progress collection is unavailable' : 'retention cleanup is unavailable', '(repeats are logged hourly)');
  return true;
}
function start({ schedule = setInterval, cancel = clearInterval, report = area => defaultReport(area) } = {}) {
  if (timer === null) {
    try { const result = prepareSchema(); if (result.reason) console.error('[season-track] table setup skipped:', result.reason); }
    catch (error) { console.error('[season-track] table setup failed:', error.message); }
  }
  if (timer !== null || (process.env.SEASON_TRACK_MAINTENANCE_ENABLED !== '1' && process.env.SEASON_TRACK_COLLECTION_ENABLED !== '1')) return timer;
  const run = () => {
    try { const result = maintain(); if (result.unavailable) report('maintenance'); } catch { report('maintenance'); }
    try { const result = collect(); if (result.unavailable) report('collection'); } catch { report('collection'); }
  };
  run(); cancelTimer = cancel; timer = schedule(run, 60000); timer.unref?.(); return timer;
}
function stop() { if (timer !== null) cancelTimer(timer); timer = null; }
module.exports = { prepareSchema, schemaReady, get, enabled, available, maintain, collect, start, stop, defaultReport };

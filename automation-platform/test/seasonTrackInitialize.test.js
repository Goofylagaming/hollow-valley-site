"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const service = require('../src/services/seasonTrackService');
function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE progression_xp_ledger(id TEXT PRIMARY KEY, steam_id TEXT);
    CREATE TABLE progression_xp_source_times(ledger_id TEXT PRIMARY KEY, source_at INTEGER, basis TEXT);`);
  return db;
}
test('season table setup is opt-in, backs up first and is idempotent', () => {
  const db = freshDb(); let backups = 0; const backup = () => { backups++; return { skipped: false, fileName: 'automation-test.sqlite' }; };
  delete process.env.SEASON_TRACK_INITIALIZE;
  assert.deepEqual(service.prepareSchema({ db, backup, log() {} }), { skipped: true });
  assert.equal(backups, 0); assert.equal(service.schemaReady(db), false);
  process.env.SEASON_TRACK_INITIALIZE = '1';
  try {
    const first = service.prepareSchema({ db, backup, log() {} });
    assert.equal(first.created, true); assert.equal(first.ready, true); assert.equal(backups, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM progression_seasons').get().n, 0, 'no season staged');
    assert.deepEqual(service.prepareSchema({ db, backup, log() {} }), { ready: true, created: false });
    assert.equal(backups, 1);
  } finally { delete process.env.SEASON_TRACK_INITIALIZE; }
});
test('season table setup refuses without a backup or progression tables', () => {
  process.env.SEASON_TRACK_INITIALIZE = '1';
  try {
    const db = freshDb();
    assert.equal(service.prepareSchema({ db, backup: () => ({ skipped: true }), log() {} }).reason, 'backup not taken');
    assert.equal(service.schemaReady(db), false);
    const empty = new DatabaseSync(':memory:');
    assert.equal(service.prepareSchema({ db: empty, backup: () => { throw new Error('should not back up'); }, log() {} }).reason, 'progression tables missing');
  } finally { delete process.env.SEASON_TRACK_INITIALIZE; }
});

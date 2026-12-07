'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createServerFpsStore } = require('../src/services/serverFpsService');
const { createAdminSpectatorSource } = require('../src/services/adminSpectatorService');

const AT = Date.parse('2026-12-07T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

test('FPS samples are validated, deduplicated and ignored outside the time window', (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const store = createServerFpsStore({ db, now: () => AT });
  const sample = { sampledAt: iso(AT - 5000), windowSeconds: 10, avgFps: 29.7, minFps: 18.2, maxFps: 31 };
  assert.equal(store.record(sample).stored, true);
  assert.equal(store.record(sample).duplicate, true);
  assert.equal(store.record({ ...sample, sampledAt: iso(AT - 3600000) }).stored, false);
  assert.equal(store.record({ ...sample, sampledAt: iso(AT + 120000) }).stored, false);
  for (const bad of [{ ...sample, avgFps: -1 }, { ...sample, minFps: 40 }, { ...sample, windowSeconds: 0 }, { ...sample, sampledAt: 'later' }, null, []]) {
    assert.throws(() => store.record(bad), { code: 'SERVER_FPS_INVALID' });
  }
  assert.equal(db.prepare('SELECT count(*) n FROM server_fps_samples').get().n, 1);
});

test('spectator summary reports fresh FPS with an hour of history, and stale FPS as unavailable', (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  let clock = AT;
  const store = createServerFpsStore({ db, now: () => clock });
  for (let i = 3; i >= 0; i--) { clock = AT - i * 30000; store.record({ sampledAt: iso(clock - 1000), windowSeconds: 10, avgFps: 30 - i, minFps: 20, maxFps: 31 }); }
  clock = AT;
  const source = createAdminSpectatorSource({ db, now: () => clock, enabled: () => true });
  let fps = source.read().fps;
  assert.equal(fps.available, true);
  assert.equal(fps.code, 'fresh');
  assert.equal(fps.avgFps, 30);
  assert.equal(fps.history.length, 4);
  assert.equal(fps.history[0].avgFps, 27);
  clock = AT + 5 * 60000;
  fps = createAdminSpectatorSource({ db, now: () => clock, enabled: () => true }).read().fps;
  assert.equal(fps.available, false);
  assert.equal(fps.reason, 'stale');
});

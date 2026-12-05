'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createVoiceRouter } = require('../server/routes/voice');
const feed = require('../server/services/voicePositionFeed');
const { parsePlayerData } = require('../scripts/voice-position-feeder');

const self = '76561198000000041';
const other = '76561198000000042';
const token = 'f'.repeat(48);
let clock = Date.parse('2026-12-06T00:00:00Z');

// The slow automation snapshot puts the two players 1 km apart.
function slowState() {
  const at = new Date(clock).toISOString();
  return {
    online: true, stale: false, lastError: null, lastChecked: at, voiceSampledAt: at,
    characters: [
      { steamId: self, name: 'Moss', location: { x: 0, y: 0, z: 0 } },
      { steamId: other, name: 'Fern', location: { x: 100000, y: 0, z: 0 } },
    ],
  };
}

function app({ feedToken = token } = {}) {
  const router = createVoiceRouter({
    getState: slowState,
    env: { VOICE_ENABLED: '1', VOICE_UNITS_PER_METER: '100', VOICE_FEED_TOKEN: feedToken },
    now: () => clock,
    mintToken: async () => ({}),
  });
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => { req.user = { steam_id: self }; next(); });
  server.use('/api/voice', router);
  return server;
}

async function withServer(server, task) {
  const listener = await new Promise((resolve) => { const s = server.listen(0, '127.0.0.1', () => resolve(s)); });
  try { return await task(`http://127.0.0.1:${listener.address().port}`); } finally { listener.close(); }
}

function post(base, body, auth = `Bearer ${token}`) {
  return fetch(`${base}/api/voice/positions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify(body),
  });
}

async function gainFor(base, id) {
  const body = await (await fetch(`${base}/api/voice/gains`)).json();
  const row = body.gains.find((entry) => entry.identity === id);
  return row ? row.gain : null;
}

test('fresh fast feed overrides the slow snapshot, then expires back to it', async () => {
  feed.reset();
  await withServer(app(), async (base) => {
    assert.equal(await gainFor(base, other), 0, 'slow snapshot: 1 km apart');
    const response = await post(base, { players: [
      { steamId: self, x: 0, y: 0, z: 0 },
      { steamId: other, x: 500, y: 0, z: 0 },
    ] });
    assert.equal(response.status, 204);
    assert.equal(await gainFor(base, other), 1, 'fast feed: 5 m apart');
    clock += feed.DEFAULT_FEED_MAX_AGE_MS + 1;
    assert.equal(await gainFor(base, other), 0, 'stale feed falls back');
  });
});

test('a player missing from the fast sample is silent (respawn or disconnect)', async () => {
  feed.reset();
  await withServer(app(), async (base) => {
    await post(base, { players: [{ steamId: self, x: 0, y: 0, z: 0 }] });
    assert.equal(await gainFor(base, other), null);
  });
});

test('positions endpoint rejects a bad token and never echoes positions', async () => {
  feed.reset();
  await withServer(app(), async (base) => {
    const bad = await post(base, { players: [] }, 'Bearer nope');
    assert.equal(bad.status, 401);
    const missing = await post(base, { players: [] }, '');
    assert.equal(missing.status, 401);
    const malformed = await post(base, { nope: true });
    assert.equal(malformed.status, 400);
    const ok = await post(base, { players: [{ steamId: self, x: 1.5, y: 2.5, z: 3.5 }] });
    assert.equal(ok.status, 204);
    assert.equal(await ok.text(), '');
  });
});

test('positions endpoint is off without a long feed token', async () => {
  feed.reset();
  await withServer(app({ feedToken: 'short' }), async (base) => {
    const response = await post(base, { players: [] }, 'Bearer short');
    assert.equal(response.status, 404);
  });
});

test('feeder parses getplayerdata lines into Steam IDs and coordinates only', () => {
  const raw = 'PlayerData\nName: Moss, PlayerID: 76561198000000041, Location: X=-1.5 Y=2 Z=3.25, Class: Tyrannosaurus, Health: 0.9\n'
    + 'Name: Odd, PlayerID: 123, Location: X=1 Y=2 Z=3\nName: NoPos, PlayerID: 76561198000000042\nPlayerDataEnd\n';
  assert.deepEqual(parsePlayerData(raw), [{ steamId: self, x: -1.5, y: 2, z: 3.25 }]);
});

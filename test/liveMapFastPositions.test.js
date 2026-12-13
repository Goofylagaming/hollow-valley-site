'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
process.env.DB_PATH = ':memory:';
const projection = require('../server/services/liveMapProjection');

const A = '76561198000000001', B = '76561198000000002';

test('withFastPositions swaps in fast locations and the feed time, keeps everything else', () => {
  const state = { configured: true, online: true, lastChecked: '2026-12-11T05:00:00.000Z', characters: [
    { steamId: A, name: 'Rex', species: 'Tyrannosaurus', growth: 0.5, location: { x: 1, y: 2, z: 3 } },
    { steamId: B, name: 'Stego', species: 'Stegosaurus', location: { x: 9, y: 9, z: 9 } },
  ] };
  const feed = { characters: [{ steamId: A, location: { x: 100, y: 200, z: 300 } }], voiceSampledAt: '2026-12-11T05:00:20.000Z' };
  const out = projection.withFastPositions(state, feed);
  assert.deepEqual(out.characters[0].location, { x: 100, y: 200, z: 300 });
  assert.equal(out.characters[0].species, 'Tyrannosaurus');
  assert.equal(out.characters[0].growth, 0.5);
  assert.deepEqual(out.characters[1].location, { x: 9, y: 9, z: 9 });
  assert.equal(out.lastChecked, '2026-12-11T05:00:20.000Z');
  assert.deepEqual(state.characters[0].location, { x: 1, y: 2, z: 3 }, 'input untouched');
});

test('withFastPositions is a no-op without a feed, without matches, or with an empty snapshot', () => {
  const state = { configured: true, online: true, lastChecked: 'x', characters: [{ steamId: A, location: { x: 1, y: 2, z: 3 } }] };
  assert.equal(projection.withFastPositions(state, null), state);
  assert.equal(projection.withFastPositions(state, { characters: [{ steamId: B, location: { x: 0, y: 0, z: 0 } }] }), state);
  const offline = { configured: true, online: false, characters: [] };
  assert.equal(projection.withFastPositions(offline, { characters: [{ steamId: A, location: { x: 0, y: 0, z: 0 } }] }), offline);
});

test('/map/positions uses the fast feed position while it is fresh', async (t) => {
  const source = require('../server/services/serverStatus'), original = source.getState;
  const feed = require('../server/services/voicePositionFeed');
  source.getState = () => ({ configured: true, online: true, lastChecked: new Date(Date.now() - 20000).toISOString(),
    characters: [{ steamId: A, name: 'Mine', location: { x: 0, y: 0, z: 0 } }] });
  t.after(() => { source.getState = original; feed.reset(); });
  const app = express();
  app.use((req, res, next) => { req.user = { steam_id: A }; next(); });
  app.use('/map', require('../server/routes/map'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const get = async () => (await fetch('http://127.0.0.1:' + server.address().port + '/map/positions')).json();

  const slow = await get();
  feed.ingest({ players: [{ steamId: A, x: 50000, y: -60000, z: 1000 }] });
  const fast = await get();
  assert.notDeepEqual(fast.me.coords, slow.me.coords);
  assert.ok(Date.parse(fast.lastChecked) > Date.parse(slow.lastChecked));
});

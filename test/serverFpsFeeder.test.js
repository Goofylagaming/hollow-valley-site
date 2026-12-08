'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeeder, parseSample, feedUrl } = require('../scripts/server-fps-feeder');
const { projectSource } = require('../server/services/adminSpectator');

test('feeder derives its URL and sends each new mod sample once', async () => {
  assert.equal(feedUrl({ PRESENCE_FEED_URL: 'https://a.example/api/presence-feed/snapshot' }), 'https://a.example/api/presence-feed/server-fps');
  assert.equal(parseSample('{broken'), null);
  let text = '{"version":1,"sampledAt":"2026-12-07T00:00:00Z","windowSeconds":10,"samples":40,"avgFps":29.5,"minFps":20,"maxFps":31}';
  const posts = [];
  const feeder = createFeeder({ url: 'https://a.example/x', token: 't', readFile: async () => text, post: async (url, init) => { posts.push(JSON.parse(init.body)); return { ok: true, status: 201 }; } });
  assert.equal(await feeder.tick(), 'sent');
  assert.equal(await feeder.tick(), 'unchanged');
  text = text.replace('00:00:00Z', '00:00:10Z');
  assert.equal(await feeder.tick(), 'sent');
  assert.equal(posts.length, 2);
  assert.deepEqual(Object.keys(posts[0]).sort(), ['avgFps', 'maxFps', 'minFps', 'sampledAt', 'windowSeconds']);
});

test('website projection passes fresh FPS through and rejects malformed FPS', () => {
  const clock = Date.parse('2026-12-07T00:00:10.000Z'), readAt = '2026-12-07T00:00:05.000Z';
  const base = { version: 1, scope: 'cached-admin-spectator', readAt };
  const fps = { available: true, code: 'fresh', observedAt: '2026-12-07T00:00:00.000Z', avgFps: 29.5, minFps: 20, maxFps: 31, windowSeconds: 10, history: [{ at: '2026-12-07T00:00:00.000Z', avgFps: 29.5, minFps: 20 }] };
  const ok = projectSource({ ...base, fps }, clock).fps;
  assert.equal(ok.available, true);
  assert.equal(ok.avgFps, 29.5);
  assert.equal(ok.history.length, 1);
  assert.equal(projectSource({ ...base, fps: { ...fps, minFps: 40 } }, clock).fps.available, false);
  assert.equal(projectSource({ ...base, fps: { available: true, fps: 100 } }, clock).fps.available, false);
  assert.equal(projectSource({ ...base, fps: { ...fps, history: [{ at: 'x', avgFps: 1, minFps: 1 }] } }, clock).fps.available, false);
});

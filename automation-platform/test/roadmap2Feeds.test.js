const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const TOKEN = 'website-test-token';

async function serve(t, mount, router) {
  const app = express();
  app.use(express.json());
  app.use(mount, router);
  const server = app.listen(0);
  t.after(() => server.close());
  return (p, init = {}) => fetch(`http://127.0.0.1:${server.address().port}${mount}${p}`, {
    ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

test('global chat for the live feed (#50): global channel only, names only, no SteamIDs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-chat-'));
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  process.env.HOLLOW_VALLEY_API_TOKEN = TOKEN;
  for (const m of ['../src/services/chatFeedService', '../src/services/automationStore', '../src/routes/websiteCombatRoutes']) delete require.cache[require.resolve(m)];
  const chat = require('../src/services/chatFeedService');
  const at = new Date().toISOString();
  chat.ingest([
    { id: 'g1', name: 'Rex', steamId: '76561198000000001', message: 'hello all', channel: 'Global', at },
    { id: 'l1', name: 'Teno', steamId: '76561198000000002', message: 'secret local', channel: 'spatial', at },
  ]);
  const call = await serve(t, '/api/website', require('../src/routes/websiteCombatRoutes'));
  assert.equal((await call('/chat/global', { headers: { Authorization: 'Bearer nope' } })).status, 401);
  const body = await (await call('/chat/global?limit=10')).json();
  assert.deepEqual(body.messages.map((m) => m.message), ['hello all']);
  assert.equal(JSON.stringify(body).includes('7656119'), false);
});

test('website reward keys: loot, nesting, viewer, arena and invite rewards are paid once each; unknown prefixes are plain credits', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/routes/websiteAdminWalletRoutes.js'), 'utf8');
  assert.match(source, /\^\(streamer\|viewer\|nesting\|loot\|arena\|invite\|skincontest\|creatorcode\|ladder\):/);
  for (const kind of ['viewer_reward', 'nesting_prize', 'loot_drop', 'streamer_reward', 'arena_prize', 'invite_reward']) assert.match(source, new RegExp(`kind: '${kind}'`));
  assert.match(source, /idempotencyKey: rewardKey \? `reward:\$\{rewardKey\}`/);
});

test('nesting leaderboard route (#54) excludes hatching your own next dinosaur', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/routes/valleyLegacyRoutes.js'), 'utf8');
  assert.match(source, /"\/nesting"/);
  assert.match(source, /c\.steam_id != p\.steam_id/);
  assert.match(source, /to - from > 32 \* 86400000/);
});

test('nesting leaderboard route (#54) counts hatchlings per parent player inside the period', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-nest-'));
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  process.env.VALLEY_LEGACY_ENABLED = '1';
  process.env.HOLLOW_VALLEY_API_TOKEN = TOKEN;
  t.after(() => { delete process.env.VALLEY_LEGACY_ENABLED; });
  for (const m of ['../src/services/valleyLegacyService', '../src/routes/valleyLegacyRoutes']) delete require.cache[require.resolve(m)];
  const legacy = require('../src/services/valleyLegacyService');
  const db = legacy.get().db;
  const life = db.prepare("INSERT INTO vl_lives (id, steam_id, name, species, started_at, last_at, ended_at) VALUES (?,?,?,?,?,?,?)");
  const parent = db.prepare('INSERT INTO vl_parents (child, parent) VALUES (?,?)');
  const P = '76561198000000001'; const Q = '76561198000000002'; const K = '76561198000000003';
  life.run('mum', P, 'Mama', 'Maiasaura', 1000, 1000, 1000+1);
  life.run('dad', Q, 'Papa', 'Maiasaura', 1000, 1000, 1000+1);
  life.run('c1', K, 'Kid1', 'Maiasaura', 5000, 5000, 5000+1); parent.run('c1', 'mum'); parent.run('c1', 'dad');
  life.run('c2', K, 'Kid2', 'Maiasaura', 6000, 6000, 6000+1); parent.run('c2', 'mum');
  life.run('self', P, 'MyNext', 'Maiasaura', 7000, 7000, 7000+1); parent.run('self', 'mum');
  life.run('old', K, 'Old', 'Maiasaura', 100, 100, 100+1); parent.run('old', 'mum');
  const call = await serve(t, '/api/website/legacy', require('../src/routes/valleyLegacyRoutes'));
  const body = await (await call('/nesting?from=2000&to=10000')).json();
  assert.deepEqual(body.rows, [{ steamId: P, name: 'Mama', hatchlings: 2 }, { steamId: Q, name: 'Papa', hatchlings: 1 }]);
  assert.equal((await call('/nesting?from=10&to=5')).status, 400);
});

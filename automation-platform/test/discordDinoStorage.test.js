const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

process.env.AUTOMATION_DB_PATH = path.join(os.tmpdir(), `hv-discord-dinos-${randomUUID()}.sqlite`);
const service = require('../src/services/discordDinoStorageService');

const STEAM = '76561198000000001';
const OTHER = '76561198000000002';
const DISCORD = '123456789012345678';
const ON = { DISCORD_DINO_STORAGE_ENABLED: 'true' };

function deps(over = {}) {
  const calls = [];
  return { calls, env: ON, deps: {
    steamIdForDiscord: (id) => (id === DISCORD ? STEAM : null),
    listStoredDinos: async (steam) => (steam === STEAM ? [{ slot: 'dino-1', species: 'Triceratops', gender: 'Female', growth: 0.82, isPrime: true, classPath: 'x' }] : []),
    snapshot: async () => ({ online: true, characters: [{ steamId: STEAM, species: 'Carnotaurus', growth: 0.5 }] }),
    reconcileScraps: async () => null,
    assertNotBeingScrapped: () => {},
    requestAction: async (a) => { calls.push(a); return { id: 'req-1', status: 'preparing', message: 'accepted' }; },
    getRequest: (id) => ({ id, kind: 'dinostorage', steam_id: id === 'mine' ? STEAM : OTHER, status: 'accepted', message: 'Stored.' }),
    ...over,
  } };
}

test('switched off or unlinked accounts reach nothing', async () => {
  const d = deps();
  await assert.rejects(service.overview(DISCORD, { ...d, env: {} }), (e) => e.code === 'DISCORD_DINOS_OFF');
  await assert.rejects(service.act({ discordId: DISCORD, action: 'park', nonce: '12345678' }, { ...d, env: {} }), (e) => e.status === 403);
  await assert.rejects(service.overview('999999999999999999', d), (e) => e.code === 'ACCOUNT_NOT_LINKED');
  assert.equal(d.calls.length, 0);
});

test('the overview shows the linked player their own dinosaurs and no Steam ID', async () => {
  const view = await service.overview(DISCORD, deps());
  assert.deepEqual(view, {
    serverOnline: true,
    active: { species: 'Carnotaurus', gender: null, growth: 50, prime: false },
    dinos: [{ slot: 'dino-1', species: 'Triceratops', gender: 'Female', growth: 82, prime: true }],
  });
});

test('parking needs a live dinosaur and uses one new slot per Discord press', async () => {
  const d = deps();
  const request = await service.act({ discordId: DISCORD, action: 'park', nonce: '1234567890', slot: 'dino-1' }, d);
  assert.deepEqual(d.calls, [{ action: 'store', steamId: STEAM, slot: 'dino-discord-1234567890' }]);
  assert.equal(request.settled, false);
  await assert.rejects(service.act({ discordId: DISCORD, action: 'park', nonce: '1234567890' }, deps({ snapshot: async () => ({ online: true, characters: [] }) })), (e) => e.code === 'NOT_IN_GAME');
  await assert.rejects(service.act({ discordId: DISCORD, action: 'park', nonce: '1234567890' }, deps({ snapshot: async () => ({ online: false }) })), (e) => e.code === 'SERVER_OFFLINE');
});

test('redeeming needs an owned slot that is not being scrapped', async () => {
  const d = deps();
  await service.act({ discordId: DISCORD, action: 'redeem', nonce: '1234567890', slot: 'dino-1' }, d);
  assert.deepEqual(d.calls, [{ action: 'redeem', steamId: STEAM, slot: 'dino-1' }]);
  await assert.rejects(service.act({ discordId: DISCORD, action: 'redeem', nonce: '1234567890', slot: 'gone' }, deps()), (e) => e.code === 'DINO_NOT_FOUND');
  await assert.rejects(service.act({ discordId: DISCORD, action: 'redeem', nonce: '1234567890', slot: '../x' }, deps()), (e) => e.code === 'BAD_SLOT');
  const scrap = deps({ assertNotBeingScrapped: () => { throw Object.assign(new Error('scrap'), { code: 'DINO_SCRAP_PENDING' }); } });
  await assert.rejects(service.act({ discordId: DISCORD, action: 'redeem', nonce: '1234567890', slot: 'dino-1' }, scrap), (e) => e.code === 'DINO_SCRAP_PENDING');
  assert.equal(scrap.calls.length, 0);
});

test("a player can only follow their own requests", () => {
  assert.equal(service.requestStatus(DISCORD, 'mine', deps()).settled, true);
  assert.throws(() => service.requestStatus(DISCORD, 'theirs', deps()), (e) => e.status === 404);
});

test('the routes sit behind the bot token', async (t) => {
  process.env.HERBYBOT_AUTOMATION_TOKEN = 'dino-route-secret';
  const express = require('express');
  const app = express().use(express.json()).use('/api/herbybot', require('../src/routes/herbyBotRoutes'));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/herbybot/dinos/${DISCORD}`;
  assert.equal((await fetch(url)).status, 401);
  const reply = await fetch(url, { headers: { Authorization: 'Bearer dino-route-secret' } });
  assert.equal(reply.status, 403);
  assert.equal((await reply.json()).code, 'DISCORD_DINOS_OFF');
});

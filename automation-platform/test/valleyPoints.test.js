'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEAM = '76561198000000701';
const OTHER = '76561198000000702';
const NOW = Date.parse('2026-12-06T02:00:00Z');
const MIN = 60 * 1000;
const ON = {
  VALLEY_POINTS_ENABLED: 'true', VALLEY_POINTS_PER_HOUR: '12', VALLEY_POINTS_PER_KILL: '5',
  VALLEY_POINTS_TO_COIN_RATE: '5', VALLEY_POINTS_CONVERT_DAILY_MAX: '100',
  VALLEY_POINTS_CRATE_VALLEY: '150', VALLEY_POINTS_SKIN_COINS_PER_POINT: '10', VALLEY_POINTS_TELEPORT_COST: '25',
};

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-points-'));
  const saved = { db: process.env.AUTOMATION_DB_PATH, a: process.env.VALLEY_ARCADE_ENABLED, r: process.env.VALLEY_ARCADE_REWARDS_ENABLED, p: process.env.VALLEY_POINTS_ENABLED };
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  process.env.VALLEY_ARCADE_ENABLED = '1';
  process.env.VALLEY_ARCADE_REWARDS_ENABLED = '1';
  const modules = ['../src/services/valleyPointsService', '../src/services/teleportService', '../src/services/arcadeRewards',
    '../src/services/valleyArcade', '../src/services/economyStore', '../src/services/automationStore',
    '../src/services/auditService', '../src/services/adminActionsService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const arcade = require('../src/services/valleyArcade');
  const rewards = require('../src/services/arcadeRewards');
  const points = require('../src/services/valleyPointsService');
  const store = require('../src/services/economyStore');
  arcade.configure('admin', { enabled: true, emergency: false, cap: 250000 });
  t.after(() => {
    try { require('../src/services/teleportService')._test.db.close(); } catch {}
    try { store.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    for (const [k, v] of [['AUTOMATION_DB_PATH', saved.db], ['VALLEY_ARCADE_ENABLED', saved.a], ['VALLEY_ARCADE_REWARDS_ENABLED', saved.r], ['VALLEY_POINTS_ENABLED', saved.p]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { points, rewards, store, arcade };
}

let n = 0;
const key = () => `points-test-${++n}`;
function give(points, steam, amount) {
  // Earn through kills so the test uses the real earning path.
  for (let i = 0; i < amount / 5; i++) points.recordKill({ id: `give-${++n}`, killer_steam_id: steam, victim_steam_id: OTHER }, { env: ON });
}

test('points are off by default: nothing is earned or spent', (t) => {
  const { points } = load(t);
  assert.deepEqual(points.recordKill({ id: 'k', killer_steam_id: STEAM, victim_steam_id: OTHER }, { env: {} }), { skipped: true });
  assert.deepEqual(points.recordPlaytime(STEAM, 10 * MIN, { env: {} }), { skipped: true });
  assert.throws(() => points.convert(STEAM, 10, key(), { env: {} }), (e) => e.code === 'POINTS_DISABLED');
  assert.equal(points.state(STEAM, { env: {} }).balance, 0);
});

test('playtime earns points per hour of continuous online time, capped per sample', (t) => {
  const { points } = load(t);
  for (let i = 0; i < 12; i++) points.recordPlaytime(STEAM, 5 * MIN, { env: ON });
  assert.equal(points.balance(STEAM), 12);
  points.recordPlaytime(STEAM, 10 * 60 * MIN, { env: ON });
  assert.equal(points.balance(STEAM), 15, 'one sample counts at most 15 minutes');
  assert.equal(points.state(STEAM, { env: ON }).earnedTotal, 15);
});

test('each recorded PvP kill earns points once; self-kills and deaths without a killer earn nothing', (t) => {
  const { points } = load(t);
  points.recordKill({ id: 'e1', killer_steam_id: STEAM, victim_steam_id: OTHER }, { env: ON });
  points.recordKill({ id: 'e1', killer_steam_id: STEAM, victim_steam_id: OTHER }, { env: ON });
  points.recordKill({ id: 'e2', killer_steam_id: STEAM, victim_steam_id: STEAM }, { env: ON });
  points.recordKill({ id: 'e3', killer_steam_id: null, victim_steam_id: STEAM }, { env: ON });
  assert.equal(points.balance(STEAM), 5);
});

test('points convert one way into Valley Coin at the set rate, with a daily cap', (t) => {
  const { points, store } = load(t);
  give(points, STEAM, 200);
  const k = key();
  const done = points.convert(STEAM, 60, k, { now: NOW, env: ON });
  assert.equal(done.coins, 300);
  assert.equal(points.convert(STEAM, 60, k, { now: NOW, env: ON }).duplicate, true);
  assert.equal(points.balance(STEAM), 140);
  assert.equal(Number(store.getWallet(STEAM).balance), 300);
  assert.throws(() => points.convert(STEAM, 50, key(), { now: NOW, env: ON }), (e) => e.code === 'CONVERT_DAILY_LIMIT');
  assert.equal(points.convert(STEAM, 50, key(), { now: NOW + 24 * 60 * MIN, env: ON }).coins, 250, 'the cap resets the next Brisbane day');
  assert.throws(() => points.convert(STEAM, 500, key(), { now: NOW + 48 * 60 * MIN, env: ON }), (e) => e.code === 'CONVERT_DAILY_LIMIT');
});

test('not enough points is refused without changing anything', (t) => {
  const { points, store } = load(t);
  give(points, STEAM, 10);
  assert.throws(() => points.convert(STEAM, 20, key(), { now: NOW, env: ON }), (e) => e.code === 'INSUFFICIENT_POINTS');
  assert.equal(points.balance(STEAM), 10);
  assert.equal(Number(store.getWallet(STEAM).balance), 0);
});

test('a crate bought with points is charged once and refunded if the Arcade is closed', (t) => {
  const { points, rewards, arcade } = load(t);
  give(points, STEAM, 400);
  const k = key();
  const first = points.buyCrate(STEAM, 'valley', k, { now: NOW, env: ON });
  assert.equal(first.price, 150);
  assert.equal(points.buyCrate(STEAM, 'valley', k, { now: NOW, env: ON }).crateId, first.crateId);
  assert.equal(points.balance(STEAM), 250);
  assert.equal(rewards.state(STEAM, NOW).crates[0].source, 'points');
  assert.throws(() => points.buyCrate(STEAM, 'prime', key(), { now: NOW, env: ON }), (e) => e.code === 'CRATE_NOT_FOR_SALE');
  arcade.configure('admin', { enabled: false, emergency: false, cap: 250000 });
  assert.throws(() => points.buyCrate(STEAM, 'valley', key(), { now: NOW, env: ON }), (e) => e.code === 'ARCADE_CLOSED');
  assert.equal(points.balance(STEAM), 250, 'refunded');
});

test('store skins can be unlocked with points at a tenth of their coin price', (t) => {
  const { points, store } = load(t);
  store.ensureWallet(STEAM);
  store.db.prepare("INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, price) VALUES ('sunset','Rex','Sunset','{}',1,1,800)").run();
  store.db.prepare("INSERT INTO economy_skin_presets (id, species, name, skin_json, active, published, price, exclusive) VALUES ('one-off','Rex','One off','{}',1,0,0,1)").run();
  give(points, STEAM, 100);
  const bought = points.buySkin(STEAM, 'sunset', key(), { env: ON });
  assert.equal(bought.price, 80);
  assert.equal(store.hasSkinUnlock(STEAM, 'sunset'), true);
  assert.equal(points.balance(STEAM), 20);
  assert.equal(points.buySkin(STEAM, 'sunset', key(), { env: ON }).duplicate, true, 'owning it already costs nothing');
  assert.equal(points.balance(STEAM), 20);
  assert.throws(() => points.buySkin(STEAM, 'one-off', key(), { env: ON }), (e) => e.code === 'SKIN_NOT_FOR_POINTS');
});

test('teleport can be paid with points and is refunded if the game refuses', async (t) => {
  const { points, store } = load(t);
  const env = { ...ON, TELEPORT_ENABLED: 'true', TELEPORT_COST_COINS: '250' };
  const teleport = require('../src/services/teleportService');
  give(points, STEAM, 50);
  assert.deepEqual(teleport.state(STEAM, { env }).points, { cost: 25, balance: 50 });
  assert.equal(teleport.state(STEAM, { env }).eligible, true, 'points alone are enough');
  await teleport.request(STEAM, OTHER, { env, payWith: 'points', runCommand: async () => ({ outcome: { state: 'confirmed', message: 'ok' } }) });
  assert.equal(points.balance(STEAM), 25);
  assert.equal(Number(store.getWallet(STEAM).balance), 0, 'no Valley Coin was taken');
  await assert.rejects(teleport.request(STEAM, OTHER, {
    env, payWith: 'points',
    runCommand: async () => { const e = new Error('Your group member is not connected to the server.'); e.code = 'ADMIN_ACTION_COMMAND_FAILED'; throw e; },
  }), (e) => e.code === 'TELEPORT_FAILED' && e.payload.refunded === true);
  assert.equal(points.balance(STEAM), 25);
  await teleport.request(STEAM, OTHER, { env, payWith: 'points', runCommand: async () => ({ outcome: { state: 'confirmed', message: 'ok' } }) });
  await assert.rejects(teleport.request(STEAM, OTHER, { env, payWith: 'points', runCommand: async () => ({}) }),
    (e) => e.code === 'TELEPORT_INSUFFICIENT_POINTS');
  await assert.rejects(teleport.request(STEAM, OTHER, { env: { ...env, VALLEY_POINTS_ENABLED: 'false' }, payWith: 'points', runCommand: async () => ({}) }),
    (e) => e.code === 'TELEPORT_POINTS_UNAVAILABLE');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEAM = '76561198000000601';
const OTHER = '76561198000000602';
const NOW = Date.parse('2026-12-06T02:00:00Z'); // 12:00 Brisbane, 6 Dec
const HOUR = 3600 * 1000;
const ON = {
  CRATE_SHOP_ENABLED: 'true', CRATE_SUPPORTER_ENABLED: 'true', CRATE_EARN_ENABLED: 'true',
  CRATE_PRICE_VALLEY: '1500', CRATE_PRICE_ALPHA: '5000', CRATE_PRICE_PRIME: '0',
  CRATE_DAILY_PURCHASE_LIMIT: '2', CRATE_PLAYTIME_HOURS: '3', CRATE_KILLS_PER_CRATE: '3',
};

function load(t, { arcadeOpen = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-crates-'));
  const saved = { db: process.env.AUTOMATION_DB_PATH, a: process.env.VALLEY_ARCADE_ENABLED, r: process.env.VALLEY_ARCADE_REWARDS_ENABLED };
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  process.env.VALLEY_ARCADE_ENABLED = '1';
  process.env.VALLEY_ARCADE_REWARDS_ENABLED = '1';
  const modules = ['../src/services/crateExtrasService', '../src/services/arcadeRewards', '../src/services/valleyArcade',
    '../src/services/economyStore', '../src/services/automationStore', '../src/services/auditService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const arcade = require('../src/services/valleyArcade');
  const rewards = require('../src/services/arcadeRewards');
  const crates = require('../src/services/crateExtrasService');
  const store = require('../src/services/economyStore');
  arcade.configure('admin', { enabled: arcadeOpen, emergency: false, cap: 250000 });
  t.after(() => {
    try { store.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    for (const [k, v] of [['AUTOMATION_DB_PATH', saved.db], ['VALLEY_ARCADE_ENABLED', saved.a], ['VALLEY_ARCADE_REWARDS_ENABLED', saved.r]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { crates, rewards, store };
}

let n = 0;
const key = () => `crate-test-${++n}`;
const fund = (store, steam, amount) => store.applyWalletTransaction({ steamId: steam, amount, kind: 'admin_credit', reason: 't', idempotencyKey: `f-${++n}` });
const balance = (store, steam) => Number(store.getWallet(steam).balance);
const unopened = (rewards, steam) => rewards.state(steam, NOW).crates;

test('everything is off by default', (t) => {
  const { crates, store } = load(t);
  fund(store, STEAM, 10000);
  assert.throws(() => crates.buy(STEAM, 'valley', key(), { now: NOW, env: {} }), (e) => e.code === 'CRATE_SHOP_DISABLED');
  assert.throws(() => crates.claimSupporter(STEAM, 'legend', { now: NOW, env: {} }), (e) => e.code === 'SUPPORTER_CRATES_DISABLED');
  assert.deepEqual(crates.recordKill({ id: 'k', killer_steam_id: STEAM, victim_steam_id: OTHER }, { env: {} }), { skipped: true });
  assert.deepEqual(crates.recordPlaytime(STEAM, HOUR, { env: {} }), { skipped: true });
  assert.equal(balance(store, STEAM), 10000);
});

test('buying a crate charges the set price once and respects the daily limit', (t) => {
  const { crates, rewards, store } = load(t);
  fund(store, STEAM, 10000);
  const k = key();
  const first = crates.buy(STEAM, 'valley', k, { now: NOW, env: ON });
  assert.equal(first.price, 1500);
  assert.equal(balance(store, STEAM), 8500);
  assert.equal(crates.buy(STEAM, 'valley', k, { now: NOW, env: ON }).duplicate, true, 'a repeated request is not charged twice');
  assert.equal(balance(store, STEAM), 8500);
  crates.buy(STEAM, 'alpha', key(), { now: NOW, env: ON });
  assert.equal(balance(store, STEAM), 3500);
  assert.throws(() => crates.buy(STEAM, 'valley', key(), { now: NOW, env: ON }), (e) => e.code === 'CRATE_DAILY_LIMIT');
  assert.equal(crates.buy(STEAM, 'valley', key(), { now: NOW + 24 * HOUR, env: ON }).family, 'valley', 'the limit resets the next Brisbane day');
  assert.equal(unopened(rewards, STEAM).length, 3);
  assert.equal(crates.state(STEAM, { now: NOW, env: ON }).shop.boughtToday, 2);
});

test('crates not for sale, not enough coin and a closed Arcade are refused without charging', (t) => {
  const { crates, store } = load(t, { arcadeOpen: false });
  fund(store, STEAM, 1000);
  assert.throws(() => crates.buy(STEAM, 'prime', key(), { now: NOW, env: ON }), (e) => e.code === 'CRATE_NOT_FOR_SALE');
  assert.throws(() => crates.buy(STEAM, 'valley', key(), { now: NOW, env: ON }), (e) => e.code === 'ARCADE_CLOSED');
  assert.equal(balance(store, STEAM), 1000);
  assert.deepEqual(Object.keys(crates.state(null, { env: ON }).shop.prices).sort(), ['alpha', 'valley']);
});

test('not enough Valley Coin is refused', (t) => {
  const { crates, rewards, store } = load(t);
  fund(store, STEAM, 1000);
  assert.throws(() => crates.buy(STEAM, 'valley', key(), { now: NOW, env: ON }), (e) => e.code === 'INSUFFICIENT_FUNDS' && e.status === 402);
  assert.equal(balance(store, STEAM), 1000);
  assert.equal(unopened(rewards, STEAM).length, 0);
});

test('supporters claim one crate a month, by tier', (t) => {
  const { crates, rewards } = load(t);
  assert.throws(() => crates.claimSupporter(STEAM, null, { now: NOW, env: ON }), (e) => e.code === 'NOT_A_SUPPORTER');
  const first = crates.claimSupporter(STEAM, 'guardian', { now: NOW, env: ON });
  assert.equal(first.family, 'alpha');
  assert.equal(crates.claimSupporter(STEAM, 'guardian', { now: NOW + HOUR, env: ON }).duplicate, true);
  assert.equal(crates.state(STEAM, { tier: 'guardian', now: NOW, env: ON }).supporter.claimed, true);
  // 1 Jan 2027 in Brisbane is a new month.
  assert.equal(crates.claimSupporter(STEAM, 'legend', { now: Date.parse('2026-12-31T15:00:00Z'), env: ON }).family, 'prime');
  assert.equal(unopened(rewards, STEAM).length, 2);
});

test('playtime earns a crate every few hours of continuous online time', (t) => {
  const { crates, rewards } = load(t);
  for (let i = 0; i < 35; i++) crates.recordPlaytime(STEAM, 5 * 60 * 1000, { now: NOW + i, env: ON });
  assert.equal(unopened(rewards, STEAM).length, 0);
  const s = crates.state(STEAM, { env: ON }).earn;
  assert.equal(s.playtimeProgressMinutes, 175);
  const result = crates.recordPlaytime(STEAM, 5 * 60 * 1000, { now: NOW + 99, env: ON });
  assert.equal(result.crates.length, 1);
  assert.equal(unopened(rewards, STEAM)[0].source, 'playtime');
  assert.equal(crates.recordPlaytime(STEAM, 10 * HOUR, { now: NOW, env: ON }).crates.length, 0, 'one sample counts at most 15 minutes');
});

test('kills earn a crate every few recorded kills; repeats and self-kills do not count', (t) => {
  const { crates, rewards } = load(t);
  const kill = (id, killer = STEAM, victim = OTHER) => crates.recordKill({ id, killer_steam_id: killer, victim_steam_id: victim }, { now: NOW, env: ON });
  kill('k1'); kill('k1'); kill('k2'); kill('k3', STEAM, STEAM);
  assert.equal(unopened(rewards, STEAM).length, 0);
  assert.equal(kill('k4').crates.length, 1);
  assert.equal(unopened(rewards, STEAM)[0].source, 'kills');
  assert.equal(crates.state(STEAM, { env: ON }).earn.killProgress, 0);
});

test('crates can now hold bonus fragments and bonus crates', (t) => {
  const { rewards } = load(t);
  const c = rewards.config();
  c.crates.valley = [{ id: 'frag', label: '5 Alpha fragments', type: 'fragments', family: 'alpha', amount: 5, weight: 1 }];
  c.crates.alpha = [{ id: 'bonus', label: 'Bonus Prime crate', type: 'crate', family: 'prime', weight: 1 }];
  rewards.configure('admin', c, c.version);
  const v = rewards.earn(STEAM, key(), 'valley', 'event', NOW).crateId;
  rewards.open(STEAM, key(), v, NOW);
  assert.deepEqual(rewards.state(STEAM, NOW).fragments.find((f) => f.family === 'alpha').quantity, 5);
  const a = rewards.earn(STEAM, key(), 'alpha', 'event', NOW).crateId;
  const opened = rewards.open(STEAM, key(), a, NOW);
  assert.ok(opened.reward.bonusCrateId);
  assert.equal(unopened(rewards, STEAM).find((x) => x.id === opened.reward.bonusCrateId).family, 'prime');
  assert.throws(() => rewards.configure('admin', { ...rewards.config(), crates: { ...rewards.config().crates, event: [{ id: 'x', label: 'x', type: 'fragments', family: 'nope', amount: 1, weight: 1 }] } }, rewards.config().version), /fragment family/);
});

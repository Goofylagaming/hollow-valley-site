const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ON = { WORLD_EVENTS_AUTO_ENABLED: 'true', SPECIES_COIN_EVENTS_ENABLED: 'true', WORLD_EVENTS_ACTOR_STEAM_ID: '76561198000000999' };
// 2026-12-07 18:00 Brisbane = 08:00Z
const SIX_PM = Date.parse('2026-12-07T08:00:00Z');
const MIN = 60 * 1000;

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-world-'));
  const old = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = ['../src/services/worldEventsService', '../src/services/economyStore', '../src/services/automationStore', '../src/services/auditService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const world = require('../src/services/worldEventsService');
  t.after(() => {
    try { world._test.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (old === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return world;
}

const created = [];
const create = (input) => { created.push(input); return { event: { id: `ev-${created.length}` } }; };
const go = (world, nowMs, extra = {}) => world.tick({ nowMs, env: ON, random: () => 0, online: () => 8, create, ...extra });

test('off unless switched on, with coin events and an actor', (t) => {
  const world = load(t);
  assert.equal(world.tick({ nowMs: SIX_PM, env: {} }).reason, 'disabled');
  assert.equal(world.tick({ nowMs: SIX_PM, env: { WORLD_EVENTS_AUTO_ENABLED: 'true' } }).reason, 'coin-events-disabled');
  assert.equal(world.tick({ nowMs: SIX_PM, env: { ...ON, WORLD_EVENTS_ACTOR_STEAM_ID: '' } }).reason, 'no-actor');
});

test('starts a coin event inside Brisbane evening hours with enough players', (t) => {
  const world = load(t);
  created.length = 0;
  assert.equal(go(world, SIX_PM - 3 * 60 * MIN).reason, 'outside-hours'); // 3pm
  assert.equal(go(world, SIX_PM, { online: () => 2 }).reason, 'not-enough-players');
  const result = go(world, SIX_PM);
  assert.equal(result.started, true);
  assert.equal(created[0].durationMinutes, 60);
  assert.equal(created[0].autoAnnounce, true);
  assert.ok(created[0].speciesBonuses.every((b) => b.coinsPerMinute === 5));
  assert.equal(world.state({ nowMs: SIX_PM, env: ON }).today.length, 1);
});

test('respects the gap, the daily limit and a closing window', (t) => {
  const world = load(t);
  created.length = 0;
  assert.equal(go(world, SIX_PM - 2 * 60 * MIN).started, true); // 4pm
  assert.equal(go(world, SIX_PM - 60 * MIN).reason, 'too-soon'); // 5pm
  const second = go(world, SIX_PM);
  assert.equal(second.started, true);
  assert.notEqual(created[1].title, created[0].title, 'a different event the second time');
  assert.equal(go(world, SIX_PM + 150 * MIN).reason, 'daily-limit');
  const fresh = load(t);
  assert.equal(go(fresh, SIX_PM + 3 * 60 * MIN + 30 * MIN).reason, 'window-closing'); // 9:30pm
});

test('random start times: a low roll waits for a later check', (t) => {
  const world = load(t);
  assert.equal(go(world, SIX_PM, { random: () => 0.99 }).reason, 'not-this-time');
});

test('every template is a valid species coin event', (t) => {
  const world = load(t);
  delete require.cache[require.resolve('../src/services/speciesCoinEventService')];
  const old = process.env.SPECIES_COIN_EVENTS_ENABLED;
  process.env.SPECIES_COIN_EVENTS_ENABLED = 'true';
  t.after(() => { if (old === undefined) delete process.env.SPECIES_COIN_EVENTS_ENABLED; else process.env.SPECIES_COIN_EVENTS_ENABLED = old; delete require.cache[require.resolve('../src/services/speciesCoinEventService')]; });
  const coin = require('../src/services/speciesCoinEventService');
  let n = 0;
  for (const template of world.TEMPLATES) {
    const nowMs = SIX_PM + (n++) * 3 * 60 * MIN;
    const result = world.tick({ nowMs, env: { ...ON, WORLD_EVENTS_HOURS: '0-24', WORLD_EVENTS_MAX_PER_DAY: '12', WORLD_EVENTS_GAP_MINUTES: '15' }, random: () => 0, online: () => 9, create: (input, opts) => coin.createEvent(input, opts) });
    assert.equal(result.started, true, template.key);
  }
});

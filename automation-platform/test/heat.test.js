const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const A = '76561198000000501';
const B = '76561198000000502';
const ON = { HEAT_ENABLED: 'true' };
const T0 = Date.parse('2026-12-06T06:00:00Z');
const MIN = 60 * 1000;
const victims = Array.from({ length: 40 }, (_, i) => `765611980000006${String(i).padStart(2, '0')}`);

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-heat-'));
  const old = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = ['../src/services/heatService', '../src/services/economyStore', '../src/services/automationStore', '../src/services/auditService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const heat = require('../src/services/heatService');
  t.after(() => {
    try { heat._test.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (old === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return heat;
}

let n = 0;
const kill = (heat, killer, victim, at, extra = {}) => heat.recordKill(
  { id: `e-${++n}`, killer_steam_id: killer, victim_steam_id: victim, killer_name: 'Rexy', killer_x: -127000, killer_y: -80000, ...extra },
  { now: at, env: ON },
);
const me = (heat, steam, at) => heat.board({ viewerSteamId: steam, now: at, env: ON }).you;

test('off by default: kills are ignored and the board is empty', (t) => {
  const heat = load(t);
  assert.deepEqual(heat.recordKill({ id: 'x', killer_steam_id: A, victim_steam_id: B }, { env: {} }), { skipped: true });
  const board = heat.board({ env: {} });
  assert.equal(board.state.enabled, false);
  assert.deepEqual(board.players, []);
});

test('kills of different players raise the level through each stage', (t) => {
  const heat = load(t);
  const seen = [];
  for (let i = 0; i < 10; i++) seen.push(kill(heat, A, victims[i], T0).killer.levelName);
  assert.equal(seen[0], 'Unknown');
  assert.equal(seen[1], 'Dangerous');
  assert.equal(seen[3], 'Wanted');
  assert.equal(seen[6], 'Notorious');
  assert.equal(seen[9], 'Most Wanted');
  const you = me(heat, A, T0);
  assert.equal(you.levelName, 'Most Wanted');
  assert.equal(you.lifeKills, 10);
  assert.deepEqual(you.honours.map((h) => h.id), ['most_wanted']);
});

test('repeat kills of the same victim add little, then nothing', (t) => {
  const heat = load(t);
  for (let i = 0; i < 8; i++) kill(heat, A, B, T0 + i * 1000);
  const you = me(heat, A, T0 + 8 * 1000);
  // 1 + 0.25 + 0.25, then zero.
  assert.equal(you.heat, 1.5);
  assert.equal(you.levelName, 'Unknown');
});

test('heat cools with a 60 minute half-life', (t) => {
  const heat = load(t);
  for (let i = 0; i < 4; i++) kill(heat, A, victims[i], T0);
  assert.equal(me(heat, A, T0).levelName, 'Wanted');
  assert.equal(me(heat, A, T0 + 60 * MIN).heat, 2);
  assert.equal(me(heat, A, T0 + 60 * MIN).levelName, 'Dangerous');
  assert.equal(me(heat, A, T0 + 180 * MIN).levelName, 'Unknown');
});

test('dying wipes heat for the next life', (t) => {
  const heat = load(t);
  for (let i = 0; i < 5; i++) kill(heat, A, victims[i], T0);
  kill(heat, B, A, T0 + MIN);
  const you = me(heat, A, T0 + MIN);
  assert.equal(you.heat, 0);
  assert.equal(you.lifeKills, 0);
  // Deaths with no killer clear heat too.
  for (let i = 0; i < 5; i++) kill(heat, B, victims[i], T0 + 2 * MIN);
  heat.recordKill({ id: 'fall', victim_steam_id: B }, { now: T0 + 3 * MIN, env: ON });
  assert.equal(me(heat, B, T0 + 3 * MIN).heat, 0);
});

test('a rough last-seen position appears only for Wanted, after the delay', (t) => {
  const heat = load(t);
  for (let i = 0; i < 2; i++) kill(heat, A, victims[i], T0);
  for (let i = 0; i < 5; i++) kill(heat, B, victims[10 + i], T0);
  const early = heat.board({ now: T0 + MIN, env: ON }).players;
  assert.equal(early.find((p) => p.steamId === B).lastSeen, null, 'hidden before the delay');
  const later = heat.board({ now: T0 + 6 * MIN, env: ON }).players;
  assert.deepEqual(later.find((p) => p.steamId === B).lastSeen, { x: -127000, y: -80000, at: new Date(T0).toISOString() });
  assert.equal(later.find((p) => p.steamId === A)?.lastSeen ?? null, null, 'below Wanted is never located');
  assert.equal(heat.board({ viewerSteamId: B, now: T0 + 6 * MIN, env: ON }).you.lastSeen, undefined);
});

test('surviving as Most Wanted earns honours, and dying ends the run', (t) => {
  const heat = load(t);
  for (let i = 0; i < 20; i++) kill(heat, A, victims[i], T0);
  heat.sweep({ now: T0 + 31 * MIN, env: ON });
  assert.deepEqual(me(heat, A, T0 + 31 * MIN).honours.map((h) => h.id), ['most_wanted', 'most_wanted_30m']);
  kill(heat, B, A, T0 + 40 * MIN);
  const you = me(heat, A, T0 + 40 * MIN);
  assert.equal(you.bestMostWantedMs, 40 * MIN);
  assert.equal(you.honours.length, 2);
});

test('a Most Wanted run ends when heat cools, not at the next sweep', (t) => {
  const heat = load(t);
  for (let i = 0; i < 10; i++) kill(heat, A, victims[i], T0);
  // 10 heat cools below 10 straight away: the run lasted ~0 minutes.
  heat.sweep({ now: T0 + 240 * MIN, env: ON });
  const you = me(heat, A, T0 + 240 * MIN);
  assert.equal(you.honours.length, 1);
  assert.ok(you.bestMostWantedMs < MIN);
});

test('replaying the same combat event is ignored', (t) => {
  const heat = load(t);
  const event = { id: 'same', killer_steam_id: A, victim_steam_id: B };
  heat.recordKill(event, { now: T0, env: ON });
  heat.recordKill(event, { now: T0, env: ON });
  assert.equal(me(heat, A, T0).lifeKills, 1);
});

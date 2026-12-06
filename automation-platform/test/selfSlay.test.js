const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEAM = '76561198000000001';
const OTHER = '76561198000000002';
const ENV_ON = { SELF_SLAY_ENABLED: 'true' };

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-self-slay-'));
  const oldDbPath = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = [
    '../src/services/selfSlayService',
    '../src/services/combatEventService',
    '../src/services/questBoostService',
    '../src/services/economyStore',
    '../src/services/automationStore',
    '../src/services/auditService',
    '../src/services/adminActionsService',
  ];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const service = require('../src/services/selfSlayService');
  const combat = require('../src/services/combatEventService');
  t.after(() => {
    service._test.db.close();
    combat._test.db.close();
    try { require('../src/services/economyStore').db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (oldDbPath === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { service, combat };
}

function confirmed(message = 'Self-slay applied to Carnotaurus.') {
  return async () => ({ outcome: { state: 'confirmed', message } });
}

function recordKill(combat, { killer, victim, at }) {
  combat._test.db.prepare(`
    INSERT INTO combat_events (id, occurred_at, killer_steam_id, victim_steam_id, source)
    VALUES (?, ?, ?, ?, 'test')
  `).run(`${killer}-${victim}-${at}`, at, killer, victim);
}

test('self-slay is refused while the flag is off', async (t) => {
  const { service } = load(t);
  const state = service.state(STEAM, { env: {} });
  assert.equal(state.enabled, false);
  assert.equal(state.reason, 'disabled');
  await assert.rejects(
    service.request(STEAM, { env: {}, runCommand: confirmed() }),
    (error) => error.status === 403 && error.code === 'SELF_SLAY_DISABLED'
  );
});

test('self-slay rejects anything but a 17-digit Steam ID', async (t) => {
  const { service } = load(t);
  assert.throws(() => service.state('123', { env: ENV_ON }), /17-digit/);
  await assert.rejects(service.request('not-a-steam-id', { env: ENV_ON, runCommand: confirmed() }), /17-digit/);
});

test('a confirmed self-slay starts the cooldown for that player only', async (t) => {
  const { service } = load(t);
  const now = Date.parse('2026-12-06T03:00:00Z');
  let calls = 0;
  const run = async ({ steamId }) => { calls += 1; assert.equal(steamId, STEAM); return confirmed()(); };

  const result = await service.request(STEAM, { env: ENV_ON, now, runCommand: run });
  assert.equal(result.request.status, 'confirmed');
  assert.equal(calls, 1);

  const after = service.state(STEAM, { env: ENV_ON, now: now + 60_000 });
  assert.equal(after.reason, 'cooldown');
  assert.equal(after.cooldown.remainingSeconds, 540);
  await assert.rejects(
    service.request(STEAM, { env: ENV_ON, now: now + 60_000, runCommand: run }),
    (error) => error.status === 429 && error.code === 'SELF_SLAY_COOLDOWN'
  );
  assert.equal(calls, 1);

  assert.equal(service.state(OTHER, { env: ENV_ON, now: now + 60_000 }).eligible, true);
  assert.equal(service.state(STEAM, { env: ENV_ON, now: now + 601_000 }).eligible, true);
});

test('supporters get the shorter cooldown', async (t) => {
  const { service } = load(t);
  const now = Date.parse('2026-12-06T03:00:00Z');
  await service.request(STEAM, { env: ENV_ON, now, supporter: true, runCommand: confirmed() });
  const state = service.state(STEAM, { env: ENV_ON, now: now + 60_000, supporter: true });
  assert.equal(state.cooldownSeconds, 300);
  assert.equal(state.cooldown.remainingSeconds, 240);
  assert.equal(service.state(STEAM, { env: ENV_ON, now: now + 301_000, supporter: true }).eligible, true);
});

test('a recent recorded kill, as killer or victim, blocks self-slay', async (t) => {
  const { service, combat } = load(t);
  const now = Date.parse('2026-12-06T03:00:00Z');
  recordKill(combat, { killer: STEAM, victim: OTHER, at: new Date(now - 30_000).toISOString() });

  const state = service.state(STEAM, { env: ENV_ON, now });
  assert.equal(state.reason, 'recent_combat');
  assert.equal(state.combatLock.remainingSeconds, 90);
  assert.equal(service.state(OTHER, { env: ENV_ON, now }).reason, 'recent_combat');
  await assert.rejects(
    service.request(STEAM, { env: ENV_ON, now, runCommand: confirmed() }),
    (error) => error.status === 409 && error.code === 'SELF_SLAY_RECENT_COMBAT'
  );
  assert.equal(service.state(STEAM, { env: ENV_ON, now: now + 91_000 }).eligible, true);
});

test('a game-side refusal is recorded and does not start the cooldown', async (t) => {
  const { service } = load(t);
  const now = Date.parse('2026-12-06T03:00:00Z');
  const refused = async () => {
    const error = new Error('Player does not have a live dinosaur.');
    error.code = 'ADMIN_ACTION_COMMAND_FAILED';
    throw error;
  };
  await assert.rejects(
    service.request(STEAM, { env: ENV_ON, now, runCommand: refused }),
    (error) => error.status === 409 && error.code === 'SELF_SLAY_FAILED' && /live dinosaur/.test(error.message)
  );
  const state = service.state(STEAM, { env: ENV_ON, now: now + 1000 });
  assert.equal(state.eligible, true);
  assert.equal(state.latest.status, 'failed');
});

test('a timeout starts the cooldown because the slay may still have applied', async (t) => {
  const { service } = load(t);
  const now = Date.parse('2026-12-06T03:00:00Z');
  const timeout = async () => {
    const error = new Error('timed out');
    error.code = 'ADMIN_ACTION_COMMAND_TIMEOUT';
    throw error;
  };
  await assert.rejects(
    service.request(STEAM, { env: ENV_ON, now, runCommand: timeout }),
    (error) => error.status === 504 && error.code === 'SELF_SLAY_TIMEOUT'
  );
  const state = service.state(STEAM, { env: ENV_ON, now: now + 1000 });
  assert.equal(state.reason, 'cooldown');
  assert.equal(state.latest.status, 'unknown');
});

test('a second request while one is in flight is refused without a second command', async (t) => {
  const { service } = load(t);
  let release;
  let calls = 0;
  const slow = () => { calls += 1; return new Promise((resolve) => { release = resolve; }); };
  const first = service.request(STEAM, { env: ENV_ON, runCommand: slow });
  await assert.rejects(
    service.request(STEAM, { env: ENV_ON, runCommand: slow }),
    (error) => error.code === 'SELF_SLAY_IN_FLIGHT'
  );
  release({ outcome: { state: 'confirmed', message: 'ok' } });
  await first;
  assert.equal(calls, 1);
});

test('self_slay routes to AdminActions through CommandBridge', () => {
  const commandBridge = require('../src/services/commandBridgeService');
  const command = commandBridge.buildCommand('self_slay', STEAM, []);
  assert.equal(command.verb, 'self_slay');
  const lua = fs.readFileSync(path.join(__dirname, '..', '..', 'server-mods', 'CommandBridge', 'Scripts', 'main.lua'), 'utf8');
  assert.match(lua, /verb == "self_slay"[\s\S]{0,120}writeToAdminActionsInbox\(id, steam, \{"self_slay"\}\)/);
  const mod = fs.readFileSync(path.join(__dirname, '..', '..', 'server-mods', 'AdminActions', 'Scripts', 'main.lua'), 'utf8');
  assert.match(mod, /verb == "self_slay" then\s+return cmdSlay\(steam, \{ playerInitiated = true \}\)/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEAM = '76561198000000001';
const TARGET = '76561198000000002';
const ENV_ON = { TELEPORT_ENABLED: 'true', TELEPORT_COST_COINS: '250' };

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-teleport-'));
  const oldDbPath = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = [
    '../src/services/teleportService',
    '../src/services/economyStore',
    '../src/services/automationStore',
    '../src/services/auditService',
    '../src/services/adminActionsService',
  ];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const service = require('../src/services/teleportService');
  const economy = require('../src/services/economyStore');
  t.after(() => {
    service._test.db.close();
    try { economy.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (oldDbPath === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { service, economy };
}

function fund(economy, steamId, amount) {
  economy.applyWalletTransaction({
    steamId, amount, kind: 'admin_credit', reason: 'test funds', idempotencyKey: `fund:${steamId}:${amount}:${Math.random()}`,
  });
}

function balance(economy, steamId) {
  return Number(economy.getWallet(steamId).balance);
}

const confirmed = async () => ({ outcome: { state: 'confirmed', message: 'Teleported your Carnotaurus to your group member.' } });
function refusing(message) {
  return async () => {
    const error = new Error(message);
    error.code = 'ADMIN_ACTION_COMMAND_FAILED';
    throw error;
  };
}
async function timingOut() {
  const error = new Error('teleport_to timed out');
  error.code = 'ADMIN_ACTION_COMMAND_TIMEOUT';
  throw error;
}

test('teleport is refused while the flag is off and charges nothing', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  const state = service.state(STEAM, { env: {} });
  assert.equal(state.enabled, false);
  assert.equal(state.reason, 'disabled');
  await assert.rejects(
    service.request(STEAM, TARGET, { env: {}, runCommand: confirmed }),
    (error) => error.status === 403 && error.code === 'TELEPORT_DISABLED'
  );
  assert.equal(balance(economy, STEAM), 1000);
});

test('a confirmed teleport charges the configured cost once', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  let sent = null;
  const result = await service.request(STEAM, TARGET, {
    env: ENV_ON,
    groupId: 7,
    runCommand: async (args) => { sent = args; return confirmed(); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.request.status, 'confirmed');
  assert.deepEqual(sent, { steamId: STEAM, targetSteamId: TARGET });
  assert.equal(balance(economy, STEAM), 750);
  const ledger = economy.getWallet(STEAM).transactions || economy.getWallet(STEAM).ledger || [];
  assert.ok(JSON.stringify(ledger).includes('teleport'));
});

test('a game-side refusal refunds the coins', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  await assert.rejects(
    service.request(STEAM, TARGET, { env: ENV_ON, runCommand: refusing('Your group member is not connected to the server.') }),
    (error) => error.status === 409 && error.code === 'TELEPORT_FAILED'
      && error.payload.refunded === true && /not connected/.test(error.message)
  );
  assert.equal(balance(economy, STEAM), 1000);
  assert.equal(service.state(STEAM, { env: ENV_ON }).latest.status, 'failed');
  assert.equal(service.state(STEAM, { env: ENV_ON }).latest.refunded, true);
});

test('a bridge that cannot publish refunds the coins', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 300);
  await assert.rejects(
    service.request(STEAM, TARGET, {
      env: ENV_ON,
      runCommand: async () => { throw new Error('COMMAND_BRIDGE_ENABLED must be true before queueing game actions'); },
    }),
    (error) => error.code === 'TELEPORT_FAILED' && error.payload.refunded === true
  );
  assert.equal(balance(economy, STEAM), 300);
});

test('a timeout keeps the charge because the teleport may still apply', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  await assert.rejects(
    service.request(STEAM, TARGET, { env: ENV_ON, runCommand: timingOut }),
    (error) => error.status === 504 && error.code === 'TELEPORT_TIMEOUT'
  );
  assert.equal(balance(economy, STEAM), 750);
  assert.equal(service.state(STEAM, { env: ENV_ON }).latest.status, 'unknown');
});

test('not enough Valley Coin is refused before any command is sent', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 100);
  let called = false;
  const state = service.state(STEAM, { env: ENV_ON });
  assert.equal(state.reason, 'insufficient_funds');
  await assert.rejects(
    service.request(STEAM, TARGET, { env: ENV_ON, runCommand: async () => { called = true; return confirmed(); } }),
    (error) => error.status === 402 && error.code === 'TELEPORT_INSUFFICIENT_FUNDS'
  );
  assert.equal(called, false);
  assert.equal(balance(economy, STEAM), 100);
});

test('a second teleport while one is in flight is refused', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  let release;
  const first = service.request(STEAM, TARGET, {
    env: ENV_ON,
    runCommand: () => new Promise((resolve) => { release = () => resolve({ outcome: { state: 'confirmed', message: 'ok' } }); }),
  });
  await assert.rejects(
    service.request(STEAM, TARGET, { env: ENV_ON, runCommand: confirmed }),
    (error) => error.status === 409 && error.code === 'TELEPORT_IN_FLIGHT'
  );
  release();
  await first;
  assert.equal(balance(economy, STEAM), 750);
});

test('teleport rejects self-targets and malformed Steam IDs', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  await assert.rejects(service.request(STEAM, STEAM, { env: ENV_ON, runCommand: confirmed }),
    (error) => error.code === 'TELEPORT_SELF');
  await assert.rejects(service.request(STEAM, '123', { env: ENV_ON, runCommand: confirmed }),
    (error) => error.status === 400);
  await assert.rejects(service.request('abc', TARGET, { env: ENV_ON, runCommand: confirmed }),
    (error) => error.status === 400);
  assert.equal(balance(economy, STEAM), 1000);
});

test('a zero cost teleport makes no wallet entries', async (t) => {
  const { service, economy } = load(t);
  const result = await service.request(STEAM, TARGET, {
    env: { TELEPORT_ENABLED: 'true', TELEPORT_COST_COINS: '0' }, runCommand: confirmed,
  });
  assert.equal(result.ok, true);
  assert.equal(balance(economy, STEAM), 0);
});

test('teleport_to is routed to AdminActions with the target as its only argument', () => {
  const bridge = require('../src/services/commandBridgeService');
  const command = bridge.buildCommand('teleport_to', STEAM, [TARGET]);
  assert.equal(command.verb, 'teleport_to');
  assert.deepEqual(command.args, { args: [TARGET] });
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'commandBridgeService.js'), 'utf8');
  assert.match(source, /teleport_to: 'AdminActions'/);
});

test('a timed-out teleport refunds later if the game refuses, and only once', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  const timedOutWithId = async () => {
    const error = new Error('teleport_to timed out');
    error.code = 'ADMIN_ACTION_COMMAND_TIMEOUT';
    error.requestId = 'cmd-late-1';
    throw error;
  };
  await assert.rejects(service.request(STEAM, TARGET, { env: ENV_ON, runCommand: timedOutWithId }), (e) => e.status === 504);
  assert.equal(balance(economy, STEAM), 750);
  const seen = [];
  // No answer yet: nothing changes.
  assert.deepEqual(await service.reconcileUnknown({ readOutcome: async (c) => { seen.push(c); return null; } }), { checked: 1, confirmed: 0, refunded: 0 });
  assert.deepEqual(seen[0], { id: 'cmd-late-1', steam: STEAM, verb: 'teleport_to' });
  const refused = await service.reconcileUnknown({ readOutcome: async () => ({ state: 'failed', message: 'expired_before_dispatch' }) });
  assert.equal(refused.refunded, 1);
  assert.equal(balance(economy, STEAM), 1000);
  assert.equal(service.state(STEAM, { env: ENV_ON }).latest.status, 'failed');
  assert.equal((await service.reconcileUnknown({ readOutcome: async () => ({ state: 'failed' }) })).checked, 0);
  assert.equal(balance(economy, STEAM), 1000);
});

test('a timed-out teleport confirmed later keeps the charge', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  await assert.rejects(service.request(STEAM, TARGET, { env: ENV_ON, runCommand: async () => {
    throw Object.assign(new Error('timed out'), { code: 'ADMIN_ACTION_COMMAND_TIMEOUT', requestId: 'cmd-late-2' });
  } }), (e) => e.status === 504);
  const result = await service.reconcileUnknown({ readOutcome: async () => ({ state: 'confirmed', message: 'moved' }) });
  assert.equal(result.confirmed, 1);
  assert.equal(balance(economy, STEAM), 750);
  assert.equal(service.state(STEAM, { env: ENV_ON }).latest.status, 'confirmed');
});

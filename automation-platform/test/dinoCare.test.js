const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEAM = '76561198000000001';
const OTHER = '76561198000000002';
const ENV_ON = { DINO_CARE_ENABLED: 'true', DINO_CARE_HEAL_COST: '500', DINO_CARE_UNSTUCK_COST: '150' };

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-dino-care-'));
  const oldDbPath = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = [
    '../src/services/dinoCareService',
    '../src/services/combatEventService',
    '../src/services/questBoostService',
    '../src/services/economyStore',
    '../src/services/automationStore',
    '../src/services/auditService',
    '../src/services/adminActionsService',
  ];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const service = require('../src/services/dinoCareService');
  const combat = require('../src/services/combatEventService');
  const economy = require('../src/services/economyStore');
  t.after(() => {
    service._test.db.close();
    combat._test.db.close();
    try { economy.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (oldDbPath === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { service, combat, economy };
}
function fund(economy, steamId, amount) {
  economy.applyWalletTransaction({ steamId, amount, kind: 'admin_credit', reason: 'test funds', idempotencyKey: `fund:${Math.random()}` });
}
const balance = (economy, id) => Number(economy.getWallet(id).balance);
const confirmed = async () => ({ outcome: { state: 'confirmed', message: 'Healed your Stegosaurus to full health.' } });

test('Dino Care is refused while switched off and charges nothing', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  assert.equal(service.state(STEAM, { env: {} }).services.heal.reason, 'disabled');
  await assert.rejects(service.request(STEAM, 'heal', { env: {}, runCommand: confirmed }), (e) => e.code === 'DINO_CARE_DISABLED');
  assert.equal(balance(economy, STEAM), 1000);
});

test('heal charges once, sends self_heal and then goes on cooldown', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 1000);
  let sent = null;
  const now = Date.now();
  const result = await service.request(STEAM, 'heal', { env: ENV_ON, now, runCommand: async (a) => { sent = a; return confirmed(); } });
  assert.equal(result.request.status, 'confirmed');
  assert.deepEqual(sent, { steamId: STEAM, service: 'self_heal' });
  assert.equal(balance(economy, STEAM), 500);
  const after = service.state(STEAM, { env: ENV_ON, now: now + 1000 });
  assert.equal(after.services.heal.reason, 'cooldown');
  assert.equal(after.services.unstuck.eligible, true, 'cooldowns are per service');
  await assert.rejects(service.request(STEAM, 'heal', { env: ENV_ON, now: now + 1000, runCommand: confirmed }), (e) => e.status === 429);
  assert.equal(service.state(STEAM, { env: ENV_ON, now: now + 31 * 60_000 }).services.heal.eligible, true);
});

test('a refusal from the game refunds the coins and starts no cooldown', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 200);
  await assert.rejects(service.request(STEAM, 'unstuck', { env: ENV_ON, runCommand: async () => {
    const e = new Error('No clear spot was found nearby. You were not moved.'); e.code = 'ADMIN_ACTION_COMMAND_FAILED'; throw e;
  } }), (e) => e.code === 'DINO_CARE_FAILED' && e.payload.refunded === true);
  assert.equal(balance(economy, STEAM), 200);
  assert.equal(service.state(STEAM, { env: ENV_ON }).services.unstuck.eligible, true);
});

test('a timeout keeps the charge because it may still have applied', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 200);
  await assert.rejects(service.request(STEAM, 'unstuck', { env: ENV_ON, runCommand: async () => {
    const e = new Error('timed out'); e.code = 'ADMIN_ACTION_COMMAND_TIMEOUT'; throw e;
  } }), (e) => e.status === 504);
  assert.equal(balance(economy, STEAM), 50);
  assert.equal(service.state(STEAM, { env: ENV_ON }).services.unstuck.reason, 'cooldown');
});

test('recent combat and low balance block it; unknown services are rejected', async (t) => {
  const { service, combat, economy } = load(t);
  fund(economy, STEAM, 100);
  assert.equal(service.state(STEAM, { env: ENV_ON }).services.heal.reason, 'insufficient_funds');
  fund(economy, STEAM, 1000);
  const now = Date.now();
  combat._test.db.prepare(`INSERT INTO combat_events (id, occurred_at, killer_steam_id, victim_steam_id, source) VALUES (?,?,?,?, 'test')`)
    .run('k1', new Date(now - 30_000).toISOString(), OTHER, STEAM);
  assert.equal(service.state(STEAM, { env: ENV_ON, now }).services.heal.reason, 'recent_combat');
  await assert.rejects(service.request(STEAM, 'gender_swap', { env: ENV_ON, runCommand: confirmed }), (e) => e.status === 400);
});

test('the game mods route and handle both Dino Care verbs', () => {
  const root = path.join(__dirname, '..', '..', 'server-mods');
  const bridge = fs.readFileSync(path.join(root, 'CommandBridge', 'Scripts', 'main.lua'), 'utf8');
  const actions = fs.readFileSync(path.join(root, 'AdminActions', 'Scripts', 'main.lua'), 'utf8');
  assert.match(bridge, /verb == "self_heal" or verb == "unstuck"/);
  assert.match(actions, /elseif verb == "self_heal" then\s+return cmdSelfHeal\(steam\)/);
  assert.match(actions, /elseif verb == "unstuck" then\s+return cmdUnstuck\(steam\)/);
  const sources = require('../src/services/commandBridgeService');
  assert.ok(sources);
});

test('a timed-out Dino Care request refunds later if the game refuses', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 200);
  await assert.rejects(service.request(STEAM, 'unstuck', { env: ENV_ON, runCommand: async () => {
    throw Object.assign(new Error('timed out'), { code: 'ADMIN_ACTION_COMMAND_TIMEOUT', requestId: 'care-late-1' });
  } }), (e) => e.status === 504);
  assert.equal(balance(economy, STEAM), 50);
  let asked = null;
  const result = await service.reconcileUnknown({ readOutcome: async (c) => { asked = c; return { state: 'failed', message: 'no live dino' }; } });
  assert.deepEqual(asked, { id: 'care-late-1', steam: STEAM, verb: 'unstuck' });
  assert.equal(result.refunded, 1);
  assert.equal(balance(economy, STEAM), 200);
  assert.equal((await service.reconcileUnknown({ readOutcome: async () => ({ state: 'failed' }) })).checked, 0);
});

test('feeding and diet stay hidden and refused until switched on', async (t) => {
  const { service, economy } = load(t);
  fund(economy, STEAM, 5000);
  assert.deepEqual(Object.keys(service.state(STEAM, { env: ENV_ON }).services), ['heal', 'unstuck']);
  for (const key of ['feed', 'diet']) {
    await assert.rejects(service.request(STEAM, key, { env: ENV_ON, runCommand: confirmed }), (e) => e.code === 'DINO_CARE_DISABLED');
  }
  assert.equal(balance(economy, STEAM), 5000);
});

test('feeding and diet charge their own price, cooldown and command', async (t) => {
  const { service, economy } = load(t);
  const env = { ...ENV_ON, DINO_CARE_FEED_ENABLED: 'true', DINO_CARE_DIET_ENABLED: 'true', DINO_CARE_DIET_FULL_VALUE: '4000' };
  fund(economy, STEAM, 5000);
  const sent = [];
  const runCommand = async (a) => { sent.push(a); return confirmed(); };
  await service.request(STEAM, 'feed', { env, runCommand });
  const { state } = await service.request(STEAM, 'diet', { env, runCommand });
  assert.deepEqual(sent, [{ steamId: STEAM, service: 'self_feed' }, { steamId: STEAM, service: 'self_diet', tokens: ['4000'] }]);
  assert.equal(balance(economy, STEAM), 5000 - 300 - 1000);
  assert.equal(state.services.feed.reason, 'cooldown');
  assert.equal(state.services.diet.reason, 'cooldown');
  assert.equal(state.services.heal.eligible, true);
  const bridge = require('../src/services/commandBridgeService');
  for (const verb of ['self_feed', 'self_diet']) assert.doesNotThrow(() => bridge.buildCommand(verb, STEAM, []));
});

test('a diet top-up the game refuses is refunded', async (t) => {
  const { service, economy } = load(t);
  const env = { ...ENV_ON, DINO_CARE_DIET_ENABLED: 'true' };
  fund(economy, STEAM, 1000);
  await assert.rejects(service.request(STEAM, 'diet', { env, runCommand: async () => { throw new Error("Your dinosaur's diet is already full."); } }),
    (e) => e.payload.refunded === true && /already full/.test(e.message));
  assert.equal(balance(economy, STEAM), 1000);
  assert.equal(service.state(STEAM, { env }).services.diet.eligible, true);
});

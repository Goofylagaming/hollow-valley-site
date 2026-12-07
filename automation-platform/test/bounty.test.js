const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HUNTER = '76561198000000401';
const TARGET = '76561198000000402';
const OTHER = '76561198000000403';
const STAFF = '76561198000000499';
const ON = { BOUNTIES_ENABLED: 'true', BOUNTY_EXPIRY_HOURS: '72', BOUNTY_AUTO_STREAK: '3', BOUNTY_AUTO_BASE: '500', BOUNTY_AUTO_STEP: '100', BOUNTY_AUTO_MAX: '700' };
const T0 = Date.parse('2026-12-06T06:00:00Z');
const HOUR = 3600 * 1000;

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-bounty-'));
  const oldDbPath = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = [
    '../src/services/bountyService',
    '../src/services/combatEventService',
    '../src/services/questBoostService',
    '../src/services/economyStore',
    '../src/services/automationStore',
    '../src/services/auditService',
  ];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const combat = require('../src/services/combatEventService');
  const bounties = require('../src/services/bountyService');
  const store = require('../src/services/economyStore');
  for (const [steam, name] of [[HUNTER, 'Hunter'], [TARGET, 'Target'], [OTHER, 'Other']]) {
    combat._test.db.prepare("INSERT INTO combat_players (steam_id, display_name, updated_at) VALUES (?, ?, datetime('now'))").run(steam, name);
  }
  t.after(() => {
    try { combat._test.db.close(); } catch {}
    try { store.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (oldDbPath === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { bounties, store, combat };
}

let n = 0;
const key = () => `bounty-test-${++n}`;
const fund = (store, steamId, amount) => store.applyWalletTransaction({ steamId, amount, kind: 'admin_credit', reason: 't', idempotencyKey: `f-${++n}` });
const balance = (store, steamId) => Number(store.getWallet(steamId).balance);
const kill = (bounties, killer, victim, id = `event-${++n}`, at = T0 + HOUR) =>
  bounties.recordKill({ id, killer_steam_id: killer, victim_steam_id: victim, killer_name: 'K', victim_name: 'V' }, { now: at, env: ON });

test('bounties are refused while the flag is off and kills are ignored', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  assert.throws(() => bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 200, idempotencyKey: key(), env: {} }),
    (e) => e.code === 'BOUNTIES_DISABLED');
  assert.deepEqual(bounties.recordKill({ id: 'x', killer_steam_id: HUNTER, victim_steam_id: TARGET }, { env: {} }), { skipped: true });
  assert.equal(balance(store, HUNTER), 1000);
});

test('a player bounty holds coins and pays the whole pot to the killer', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000); fund(store, OTHER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 300, idempotencyKey: key(), now: T0, env: ON });
  const second = bounties.placeBounty({ placerSteamId: OTHER, targetSteamId: TARGET, amount: 200, idempotencyKey: key(), now: T0, env: ON });
  assert.equal(second.bounty.total, 500);
  assert.equal(second.bounty.target.name, 'Target');
  assert.equal(balance(store, HUNTER), 700);
  const result = kill(bounties, OTHER, TARGET);
  assert.deepEqual({ ...result.claimed, bountyId: undefined }, { bountyId: undefined, killer: OTHER, victim: TARGET, amount: 500 });
  assert.equal(balance(store, OTHER), 1300);
  const board = bounties.board();
  assert.equal(board.open.length, 0);
  assert.equal(board.recent[0].claimedBy.steamId, OTHER);
});

test('a bounty only pays once and never on a death with no killer', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 300, idempotencyKey: key(), now: T0, env: ON });
  assert.equal(kill(bounties, null, TARGET).claimed, null);
  assert.equal(kill(bounties, TARGET, TARGET).claimed, null, 'a self-kill does not claim');
  assert.equal(bounties.board().open[0].total, 300);
  kill(bounties, OTHER, TARGET, 'same-event');
  assert.equal(kill(bounties, OTHER, TARGET, 'same-event').claimed, null);
  assert.equal(balance(store, OTHER), 300);
});

test('placing a bounty is validated and repeating the request is safe', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 150);
  const place = (opts) => bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 100, idempotencyKey: key(), now: T0, env: ON, ...opts });
  assert.throws(() => place({ targetSteamId: HUNTER }), (e) => e.code === 'BOUNTY_SELF');
  assert.throws(() => place({ amount: 50 }), (e) => e.code === 'INVALID_AMOUNT');
  assert.throws(() => place({ amount: 200 }), (e) => e.code === 'INSUFFICIENT_FUNDS');
  assert.throws(() => place({ targetSteamId: '76561198000000999' }), (e) => e.code === 'TARGET_UNKNOWN');
  assert.equal(balance(store, HUNTER), 150);
  const k = key();
  place({ idempotencyKey: k });
  const again = place({ idempotencyKey: k });
  assert.equal(again.duplicate, true);
  assert.equal(balance(store, HUNTER), 50);
  assert.equal(bounties.board().open[0].total, 100);
});

test('an expired bounty refunds players and drops staff and automatic money', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 400, idempotencyKey: key(), now: T0, env: ON });
  bounties.staffBounty({ staffSteamId: STAFF, targetSteamId: TARGET, amount: 1000, note: 'Event', idempotencyKey: key(), now: T0, env: ON });
  assert.equal(bounties.board().open[0].total, 1400);
  assert.equal(bounties.expireDue({ now: T0 + 71 * HOUR, env: ON }).expired, 0);
  assert.equal(bounties.expireDue({ now: T0 + 73 * HOUR, env: ON }).expired, 1);
  assert.equal(balance(store, HUNTER), 1000);
  assert.equal(balance(store, STAFF), 0);
  assert.equal(bounties.listForStaff()[0].status, 'expired');
});

test('a new contribution pushes the expiry out', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 100, idempotencyKey: key(), now: T0, env: ON });
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 100, idempotencyKey: key(), now: T0 + 48 * HOUR, env: ON });
  assert.equal(bounties.expireDue({ now: T0 + 73 * HOUR, env: ON }).expired, 0);
  assert.equal(bounties.board().open[0].expiresAt, new Date(T0 + 120 * HOUR).toISOString());
});

test('a kill streak earns an automatic bounty that grows to the cap and resets on death', (t) => {
  const { bounties, store } = load(t);
  kill(bounties, HUNTER, OTHER);
  kill(bounties, HUNTER, OTHER);
  assert.equal(bounties.board().open.length, 0);
  const third = kill(bounties, HUNTER, OTHER);
  assert.equal(third.autoBounty.streak, 3);
  assert.equal(third.autoBounty.total, 500);
  assert.equal(kill(bounties, HUNTER, OTHER).autoBounty.total, 600);
  assert.equal(kill(bounties, HUNTER, OTHER).autoBounty.total, 700);
  assert.equal(kill(bounties, HUNTER, OTHER).autoBounty, null, 'capped at BOUNTY_AUTO_MAX');
  assert.equal(bounties.state(HUNTER, { env: ON }).yourStreak, 6);
  const claim = kill(bounties, TARGET, HUNTER);
  assert.equal(claim.claimed.amount, 700);
  assert.equal(balance(store, TARGET), 700);
  assert.equal(bounties.state(HUNTER, { env: ON }).yourStreak, 0);
});

test('staff can cancel a bounty, refunding player money only', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  const placed = bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 250, idempotencyKey: key(), now: T0, env: ON });
  bounties.staffBounty({ staffSteamId: STAFF, targetSteamId: TARGET, amount: 500, idempotencyKey: key(), now: T0, env: ON });
  bounties.cancelBounty({ bountyId: placed.bounty.id, staffSteamId: STAFF, env: ON });
  assert.equal(balance(store, HUNTER), 1000);
  assert.equal(kill(bounties, OTHER, TARGET).claimed, null);
  assert.throws(() => bounties.cancelBounty({ bountyId: placed.bounty.id, staffSteamId: STAFF, env: ON }), (e) => e.code === 'BOUNTY_CLOSED');
});

test('kills arriving through the combat feed pay bounties', (t) => {
  const { bounties, store, combat } = load(t);
  const old = { feed: process.env.COMBAT_FEED_ENABLED, bounty: process.env.BOUNTIES_ENABLED };
  process.env.COMBAT_FEED_ENABLED = 'true';
  process.env.BOUNTIES_ENABLED = 'true';
  t.after(() => {
    if (old.feed === undefined) delete process.env.COMBAT_FEED_ENABLED; else process.env.COMBAT_FEED_ENABLED = old.feed;
    if (old.bounty === undefined) delete process.env.BOUNTIES_ENABLED; else process.env.BOUNTIES_ENABLED = old.bounty;
  });
  fund(store, HUNTER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 600, idempotencyKey: key(), env: { ...ON } });
  combat.ingestEvent({ eventId: 'feed-kill-1', occurredAt: new Date().toISOString(), killerSteamId: OTHER, killerName: 'Other', victimSteamId: TARGET, victimName: 'Target', victimSpecies: 'Carnotaurus' });
  assert.equal(balance(store, OTHER), 600);
  assert.equal(bounties.board().recent[0].claimedBy.steamId, OTHER);
});

test('targets can be found by in-game name or Steam ID', (t) => {
  const { bounties, store } = load(t);
  fund(store, HUNTER, 1000);
  bounties.placeBounty({ placerSteamId: HUNTER, targetSteamId: TARGET, amount: 300, idempotencyKey: key(), now: T0, env: ON });
  const byName = bounties.searchTargets('targ');
  assert.deepEqual(byName, [{ steamId: TARGET, name: 'Target', openBounty: 300 }]);
  assert.equal(bounties.searchTargets(HUNTER)[0].name, 'Hunter');
  assert.deepEqual(bounties.searchTargets('x'), []);
  assert.deepEqual(bounties.searchTargets('100%_'), []);
});

test('a kill by a group-mate pays nothing and leaves the bounty open', (t) => {
  const { bounties, store } = load(t);
  fund(store, OTHER, 1000);
  bounties.placeBounty({ placerSteamId: OTHER, targetSteamId: TARGET, amount: 300, idempotencyKey: key(), now: T0, env: ON });
  bounties.syncGroups([{ steamId: HUNTER, groupId: 7 }, { steamId: TARGET, groupId: 7 }]);
  const result = kill(bounties, HUNTER, TARGET);
  assert.equal(result.friendly, 'same-group');
  assert.equal(result.claimed, null);
  assert.equal(balance(store, HUNTER), 0);
  assert.equal(bounties.board().open.length, 1);
  // Leaving the group makes the next kill count.
  bounties.syncGroups([{ steamId: HUNTER, groupId: 7 }]);
  assert.equal(kill(bounties, HUNTER, TARGET, undefined, T0 + 2 * HOUR).claimed.amount, 300);
});

test('killing the same player again within the repeat window does not pay or grow a streak', (t) => {
  const { bounties, store, combat } = load(t);
  fund(store, OTHER, 1000);
  const insert = combat._test.db.prepare("INSERT INTO combat_events (id, occurred_at, killer_steam_id, victim_steam_id, source) VALUES (?, ?, ?, ?, 'test')");
  insert.run('earlier', new Date(T0).toISOString(), HUNTER, TARGET);
  bounties.placeBounty({ placerSteamId: OTHER, targetSteamId: TARGET, amount: 200, idempotencyKey: key(), now: T0, env: ON });
  const result = bounties.recordKill({ id: 'again', occurred_at: new Date(T0 + 2 * HOUR).toISOString(), killer_steam_id: HUNTER, victim_steam_id: TARGET }, { now: T0 + 2 * HOUR, env: ON });
  assert.equal(result.friendly, 'repeat-kill');
  assert.equal(result.claimed, null);
  assert.equal(bounties.state(HUNTER, { env: ON }).yourStreak, 0);
  const later = bounties.recordKill({ id: 'later', occurred_at: new Date(T0 + 7 * HOUR).toISOString(), killer_steam_id: HUNTER, victim_steam_id: TARGET }, { now: T0 + 7 * HOUR, env: ON });
  assert.equal(later.claimed.amount, 200);
});

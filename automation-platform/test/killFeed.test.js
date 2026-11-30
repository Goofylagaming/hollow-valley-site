const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MODULES = [
  '../src/services/combatEventService',
  '../src/services/killFeedService',
  '../src/services/killFeedCard',
  '../src/services/questBoostService',
  '../src/services/economyStore',
  '../src/services/progressionService',
  '../src/services/herbyBotOutboxService',
  '../src/services/automationStore',
];

function load(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-kill-feed-'));
  const keys = [
    'AUTOMATION_DB_PATH', 'COMBAT_FEED_ENABLED', 'COMBAT_FEED_TOKEN', 'COMBAT_FEED_SOURCE',
    'KILL_FEED_ENABLED', 'KILL_FEED_DISCORD_ENABLED', 'KILL_FEED_MIN_INTERVAL_MS',
    'KILL_FEED_MAX_PER_MINUTE', 'KILL_FEED_MAX_AGE_MS', 'HERBYBOT_AUTOMATION_TOKEN',
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  process.env.COMBAT_FEED_ENABLED = 'true';
  process.env.COMBAT_FEED_TOKEN = 'combat-feed-test-token-1234567890';
  process.env.COMBAT_FEED_SOURCE = 'test-game';
  process.env.KILL_FEED_ENABLED = 'false';
  process.env.KILL_FEED_DISCORD_ENABLED = 'false';
  delete process.env.KILL_FEED_MIN_INTERVAL_MS;
  delete process.env.KILL_FEED_MAX_PER_MINUTE;
  delete process.env.KILL_FEED_MAX_AGE_MS;
  process.env.HERBYBOT_AUTOMATION_TOKEN = 'herby-test-token';
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  for (const mod of MODULES) delete require.cache[require.resolve(mod)];
  const combat = require('../src/services/combatEventService');
  const killFeed = require('../src/services/killFeedService');
  const outbox = require('../src/services/herbyBotOutboxService');
  const progression = require('../src/services/progressionService');
  t.after(() => {
    try { combat._test.db.close(); } catch {}
    try { require('../src/services/economyStore').db.close(); } catch {}
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    for (const mod of MODULES) delete require.cache[require.resolve(mod)];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { combat, killFeed, outbox, progression };
}

function kill(overrides = {}) {
  return {
    eventId: 'kill-feed-event-0001',
    occurredAt: '2026-10-02T20:45:11.960Z',
    killerSteamId: '76561198000001001',
    killerName: 'Goofy',
    victimSteamId: '76561198000001002',
    victimName: 'Heart Eternal',
    victimSpecies: 'Diabloceratops',
    killerSpecies: 'Tyrannosaurus',
    killerGrowth: 0.776618,
    victimGrowth: 0.256452,
    killerGender: 'Female',
    victimGender: 'Female',
    killerLocation: { x: 75005.663, y: -61468.513, z: 37199.856 },
    victimLocation: { x: 75005.663, y: -61468.513, z: 37199.856 },
    ...overrides,
  };
}

function killFeedEvents(outbox) {
  return outbox.claimMessages({ limit: 20, leaseSeconds: 30 })
    .filter((event) => event.destination === 'kill-feed');
}

test('kill feed stays off until both storage and Discord are explicitly enabled', (t) => {
  const { combat, killFeed, outbox } = load(t);
  combat.ingestEvent(kill());
  assert.equal(killFeed.publicList().enabled, false);
  assert.deepEqual(killFeed.publicList().cards, []);
  assert.equal(killFeedEvents(outbox).length, 0);
  assert.equal(combat._test.db.prepare('SELECT killer_growth FROM combat_events').get().killer_growth, 0.776618);
});

test('a player kill queues one public card and keeps Steam IDs and position on the staff copy', (t) => {
  const { combat, killFeed, outbox, progression } = load(t, {
    KILL_FEED_ENABLED: 'true',
    KILL_FEED_DISCORD_ENABLED: 'true',
  });
  progression.linkDiscordIdentity({
    steamId: '76561198000001001',
    discordId: '123456789012345678',
    discordName: 'goofy',
  });
  const saved = combat.ingestEvent(kill());
  assert.equal(saved.duplicate, false);
  const again = combat.ingestEvent(kill());
  assert.equal(again.duplicate, true);

  const pub = killFeed.publicList();
  assert.equal(pub.cards.length, 1);
  assert.equal(pub.cards[0].summary, 'Goofy killed Heart Eternal.');
  assert.equal(pub.cards[0].killer.species, 'Tyrannosaurus');
  assert.equal(pub.cards[0].killer.growthPercent, 78);
  assert.equal(pub.cards[0].killer.discordName, 'goofy');
  assert.equal(pub.cards[0].victim.species, 'Diabloceratops');
  assert.equal(pub.cards[0].victim.growthPercent, 26);
  assert.equal(pub.cards[0].victim.discordName, undefined);
  assert.doesNotMatch(JSON.stringify(pub), /7656119|steamId|loggedPosition|123456789012345678/);

  const staff = killFeed.staffList();
  assert.equal(staff.cards[0].killer.steamId, '76561198000001001');
  assert.equal(staff.cards[0].victim.steamId, '76561198000001002');
  assert.equal(staff.cards[0].loggedPosition.x, 75005.663);
  assert.equal(staff.cards[0].killer.discordName, 'goofy');

  const queued = killFeedEvents(outbox);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].destination, 'kill-feed');
  assert.doesNotMatch(queued[0].message, /7656119|steamId|loggedPosition/);
  assert.equal(killFeedEvents(outbox).length, 0);
});

test('missing growth and species are omitted, and a later replay does not invent them', (t) => {
  const { combat, killFeed } = load(t, { KILL_FEED_ENABLED: 'true' });
  combat.ingestEvent(kill({
    eventId: 'kill-feed-event-0002',
    killerSpecies: null,
    killerGrowth: null,
    victimGrowth: null,
    victimSpecies: null,
  }));
  const card = killFeed.publicList().cards[0];
  assert.equal(card.killer.species, undefined);
  assert.equal(card.killer.growthPercent, undefined);
  assert.equal(card.victim.species, undefined);
  assert.equal(card.victim.growthPercent, undefined);
  assert.equal(card.summary, 'Goofy killed Heart Eternal.');

  const replay = combat.ingestEvent(kill({
    eventId: 'kill-feed-event-0002',
    killerGrowth: 0.9,
    victimSpecies: 'Troodon',
  }));
  assert.equal(replay.duplicate, true);
  assert.equal(combat._test.db.prepare('SELECT killer_growth, victim_species FROM combat_events').get().killer_growth, null);
  assert.equal(killFeed.publicList().cards[0].killer.growthPercent, undefined);
});

test('contradictory growth for the same kill is rejected', (t) => {
  const { combat } = load(t, { KILL_FEED_ENABLED: 'true' });
  combat.ingestEvent(kill({ eventId: 'kill-feed-event-0003' }));
  assert.throws(
    () => combat.ingestEvent(kill({ eventId: 'kill-feed-event-0004', killerGrowth: 0.1 })),
    (error) => error.code === 'COMBAT_EVENT_CONFLICT'
  );
});

test('natural deaths and disabled Discord do not post, and old cards are not flushed late', (t) => {
  const { combat, killFeed, outbox } = load(t, {
    KILL_FEED_ENABLED: 'true',
    KILL_FEED_DISCORD_ENABLED: 'false',
    KILL_FEED_MAX_AGE_MS: '60000',
  });
  combat.ingestEvent(kill({
    eventId: 'natural-death-event-01',
    occurredAt: '2026-10-02T20:50:00.000Z',
    killerSteamId: null,
    killerName: null,
    victimSteamId: '76561198000001003',
    victimName: 'Dream',
  }));
  assert.equal(killFeed.publicList().cards.length, 0);

  combat.ingestEvent(kill({ occurredAt: '2026-10-02T20:40:00.000Z' }));
  assert.equal(killFeed.publicList().cards.length, 1);
  assert.equal(killFeedEvents(outbox).length, 0);

  process.env.KILL_FEED_DISCORD_ENABLED = 'true';
  const flushed = killFeed.flushDue({ nowMs: Date.parse('2026-10-02T21:00:00.000Z') });
  assert.equal(flushed.expired, 1);
  assert.equal(flushed.queued, 0);
  assert.equal(killFeedEvents(outbox).length, 0);
});

test('a kill with no logged position is not shown at the map origin', (t) => {
  const { killFeed } = load(t, { KILL_FEED_ENABLED: 'true' });
  const saved = killFeed.recordCombatRow({
    id: 'kill-feed-no-position-01',
    occurred_at: '2026-10-02T20:45:11.960Z',
    killer_steam_id: '76561198000001001',
    killer_name: 'Goofy',
    victim_steam_id: '76561198000001002',
    victim_name: 'Heart',
    killer_x: null,
    killer_y: null,
    killer_z: null,
    victim_x: null,
    victim_y: null,
    victim_z: null,
  });
  assert.equal(saved.skipped, false);
  const staff = killFeed.staffList().cards[0];
  assert.equal(staff.loggedPosition, undefined);
  assert.equal(JSON.stringify(staff).includes('"x"'), false);
});

test('Discord posts are deduped and rate limited', (t) => {
  const { killFeed, outbox } = load(t, {
    KILL_FEED_ENABLED: 'true',
    KILL_FEED_DISCORD_ENABLED: 'true',
    KILL_FEED_MIN_INTERVAL_MS: '1000',
    KILL_FEED_MAX_PER_MINUTE: '2',
  });
  const now = Date.parse('2026-10-02T20:45:00.000Z');
  const row = (id, second) => ({
    id,
    occurred_at: new Date(now + second * 1000).toISOString(),
    killer_steam_id: '76561198000001001',
    killer_name: 'Goofy',
    victim_steam_id: '76561198000001002',
    victim_name: 'Heart',
    killer_species_label: 'Tyrannosaurus',
    victim_species_label: 'Omniraptor',
    killer_growth: 0.5,
    victim_growth: 0.25,
  });
  assert.equal(killFeed.recordCombatRow(row('kill-feed-rate-0001', 0), { nowMs: now }).discord, 'queued');
  assert.equal(killFeed.recordCombatRow(row('kill-feed-rate-0002', 1), { nowMs: now }).discord, 'deferred');
  assert.equal(killFeed.recordCombatRow(row('kill-feed-rate-0002', 1), { nowMs: now }).reason, 'duplicate');
  const flushed = killFeed.flushDue({ nowMs: now + 1000 });
  assert.equal(flushed.queued, 1);
  assert.equal(killFeed.recordCombatRow(row('kill-feed-rate-0003', 2), { nowMs: now + 1000 }).discord, 'deferred');
  assert.equal(killFeedEvents(outbox).length, 2);
});

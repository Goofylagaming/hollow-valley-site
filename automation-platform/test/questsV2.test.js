const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLAYER = '76561198000000771';
const KEYS = ['AUTOMATION_DB_PATH', 'ECONOMY_TIMEZONE', 'QUESTS_V2_ENABLED', 'QUEST_INGAME_MESSAGES_ENABLED',
  'INGAME_PRIVATE_MESSAGES_ENABLED', 'QUEST_REWARD_MULTIPLIER', 'QUEST_STREAK_BONUS_PER_DAY'];

function load(t, env = {}) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-quests-v2-'));
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'economy.sqlite');
  process.env.ECONOMY_TIMEZONE = 'Australia/Brisbane';
  for (const key of KEYS.slice(2)) delete process.env[key];
  Object.assign(process.env, env);
  for (const mod of ['economyStore', 'questBoostService', 'questsV2Service', 'privateMessageService']) {
    delete require.cache[require.resolve(`../src/services/${mod}`)];
  }
  const store = require('../src/services/economyStore');
  const quests = require('../src/services/questBoostService');
  const v2 = require('../src/services/questsV2Service');
  const messages = require('../src/services/privateMessageService');
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  return { store, quests, v2, messages };
}

const day = (iso) => Date.parse(`${iso}T02:00:00Z`); // midday Brisbane

// The first sample of a new day starts the day's timers; the second completes
// "Play an hour".
function playDay(quests, iso) {
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 30, continuous: true, nowMs: day(iso) });
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 61 * 60, continuous: true, nowMs: day(iso) + 3_700_000 });
}

test('while off, the quest board is unchanged', (t) => {
  const { quests } = load(t);
  const status = quests.getQuestStatus(PLAYER, { nowMs: day('2026-12-07') });
  assert.equal(status.quests.length, 7);
  assert.equal(status.challenges.length, 8);
  assert.equal(status.v2, false);
  assert.equal(status.streak, null);
  assert.equal(status.challenges.find((c) => c.id === 'combat-two-kills').rewardCoins, 2500);
});

test('when on, fewer clearer quests with bigger rewards', (t) => {
  const { quests } = load(t, { QUESTS_V2_ENABLED: 'true' });
  const status = quests.getQuestStatus(PLAYER, { nowMs: day('2026-12-07') });
  assert.deepEqual(status.quests.map((q) => q.id), ['daily-consecutive-1h', 'daily-total-3h', 'weekly-total-12h', 'weekly-total-36h']);
  assert.deepEqual(status.challenges.map((c) => c.id).sort(), ['combat-revenge', 'combat-two-kills', 'growth-50', 'growth-adult']);
  assert.equal(status.quests[0].title, 'Play an hour');
  assert.equal(status.quests[0].boostPercent, 10);
  assert.equal(status.challenges.find((c) => c.id === 'combat-two-kills').rewardCoins, 5000);
  assert.equal(status.streak.currentDays, 0);
});

test('hidden quests are not tracked or paid while v2 is on', (t) => {
  const { quests, store } = load(t, { QUESTS_V2_ENABLED: 'true' });
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 100 * 60, continuous: true, nowMs: day('2026-12-07'), player: { steamId: PLAYER, species: 'Triceratops', growth: 0.3 } });
  const ledger = store.db.prepare("SELECT * FROM economy_wallet_ledger WHERE steam_id = ? AND kind = 'quest_challenge_reward'").all(PLAYER);
  assert.equal(ledger.length, 0, 'herbivore-time is hidden in v2 and must not pay');
});

test('daily completions build a streak that survives one missed day and pays bonuses', (t) => {
  const { quests, store, v2 } = load(t, { QUESTS_V2_ENABLED: 'true', QUEST_STREAK_BONUS_PER_DAY: '100' });
  const complete = (iso) => playDay(quests, iso);
  complete('2026-12-01');
  complete('2026-12-02');
  complete('2026-12-02'); // same day again: no second bonus
  complete('2026-12-04'); // one missed day: streak continues
  assert.equal(v2.streakStatus(PLAYER, '2026-12-04').currentDays, 3);
  const bonuses = store.db.prepare("SELECT amount FROM economy_wallet_ledger WHERE steam_id = ? AND kind = 'quest_streak_bonus'").all(PLAYER).map((r) => r.amount).sort((a, b) => a - b);
  assert.deepEqual(bonuses, [100, 200, 300]);
  complete('2026-12-07'); // two missed days: reset
  assert.equal(v2.streakStatus(PLAYER, '2026-12-07').currentDays, 1);
  assert.equal(v2.streakStatus(PLAYER, '2026-12-07').bestDays, 3);
  assert.equal(v2.streakStatus(PLAYER, '2026-12-09').atRisk, true);
  assert.equal(v2.streakStatus(PLAYER, '2026-12-10').currentDays, 0);
});

test('every 7th streak day queues a crate, granted after commit and retried if refused', (t) => {
  const { quests, v2 } = load(t, { QUESTS_V2_ENABLED: 'true' });
  for (let d = 1; d <= 7; d += 1) playDay(quests, `2026-12-${String(d).padStart(2, '0')}`);
  let calls = 0;
  assert.deepEqual(v2.grantDueCrates(PLAYER, { earn: () => { calls += 1; throw new Error('Arcade closed'); } }), []);
  const granted = v2.grantDueCrates(PLAYER, { earn: () => { calls += 1; return { crateId: 'c1' }; } });
  assert.deepEqual(granted, [`quest-streak:${PLAYER}:2026-12-07`]);
  assert.deepEqual(v2.grantDueCrates(PLAYER, { earn: () => { calls += 1; } }), []);
  assert.equal(calls, 2);
});

test('completions and a daily reminder become private messages, never twice', async (t) => {
  const { quests, messages } = load(t, {
    QUESTS_V2_ENABLED: 'true', QUEST_INGAME_MESSAGES_ENABLED: 'true', INGAME_PRIVATE_MESSAGES_ENABLED: 'true',
  });
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 30, continuous: true, nowMs: day('2026-12-07') });
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 61 * 60, continuous: true, nowMs: day('2026-12-07') + 3_700_000 });
  quests.updateQuestProgress(PLAYER, { elapsedSeconds: 60, continuous: true, nowMs: day('2026-12-07') + 3_800_000 });
  const rows = messages.staffState().recent.map((r) => r.text).reverse();
  assert.match(rows[0], /^Today's quests: Play an hour, Three hours today, Grow to 50%, Two kills\.$/);
  assert.ok(rows.some((text) => /^Quest done: Play an hour\. \+10% coin boost is active\.$/.test(text)));
  assert.ok(rows.some((text) => /^Quest streak: day 1, \+250 VC bonus\./.test(text)));
  assert.equal(rows.length, 3);
});

test('delivery sends one message per online player, respects the gap and keeps offline ones', async (t) => {
  const { messages } = load(t, { INGAME_PRIVATE_MESSAGES_ENABLED: 'true' });
  const other = '76561198000000772';
  const now = Date.parse('2026-12-07T02:00:00Z');
  messages.enqueue({ steamId: PLAYER, text: 'first', dedupeKey: 'a', now });
  messages.enqueue({ steamId: PLAYER, text: 'second', dedupeKey: 'b', now: now + 1 });
  messages.enqueue({ steamId: PLAYER, text: 'first again', dedupeKey: 'a', now });
  messages.enqueue({ steamId: other, text: 'for other', dedupeKey: 'c', now });
  const sent = [];
  const send = async ({ steamId, text, style }) => {
    if (steamId === other) throw new Error('Player is not connected to the server.');
    sent.push({ steamId, text, style });
    return { outcome: { message: 'sent via SendNewChatMessage' } };
  };
  await messages.deliver([PLAYER, other], { now, send });
  await messages.deliver([PLAYER, other], { now: now + 10_000, send }); // inside the 45s gap
  await messages.deliver([PLAYER], { now: now + 60_000, send });
  assert.deepEqual(sent.map((s) => s.text), ['first', 'second']);
  assert.equal(sent[0].style, 'auto');
  const state = messages.staffState();
  assert.equal(state.counts.sent, 2);
  assert.equal(state.counts.pending, 1);
  assert.equal(state.recent.find((r) => r.text === 'first').route, 'SendNewChatMessage');
  await messages.deliver([other], { now: now + 7 * 3600_000, send });
  assert.equal(messages.staffState().counts.expired, 1);
});

test('while off, nothing is queued and the game mod is never called', async (t) => {
  const { messages } = load(t);
  assert.deepEqual(messages.enqueue({ steamId: PLAYER, text: 'hi' }), { queued: false, reason: 'disabled' });
  let called = false;
  await messages.deliver([PLAYER], { send: async () => { called = true; } });
  assert.equal(called, false);
});

test('private messages go through the game mod, hex-encoded; RCON only behind its opt-in fallback switch', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/adminActionsService.js'), 'utf8');
  assert.match(src, /verb: 'private_message'/);
  assert.match(src, /toString\('hex'\)/);
  const svc = fs.readFileSync(path.join(__dirname, '../src/services/privateMessageService.js'), 'utf8');
  // RCON is used only when INGAME_PRIVATE_MESSAGE_RCON_FALLBACK=true and the
  // mod reports its chat functions are missing (see privateMessageFallback.test.js).
  assert.match(svc, /env\.INGAME_PRIVATE_MESSAGE_RCON_FALLBACK === 'true'/);
  assert.match(svc, /if \(!canFallback \|\| !isModMissingError\(error\)\) throw error;/);
});

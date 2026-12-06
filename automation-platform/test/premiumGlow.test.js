const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.SKIN_SYSTEM_ENABLED = 'true';
process.env.MEMBERSHIP_PREMIUM_SKINS_ENABLED = 'true';
const storagePath = require.resolve('../src/services/dinoStorageService');
require.cache[storagePath] = { id: storagePath, filename: storagePath, loaded: true, exports: {
  validateSlot: (value) => value,
  getStoredDino: async () => ({ classPath: '/Game/BP_Tyrannosaurus.BP_Tyrannosaurus_C', skin: {} }),
  editStoredDino: async () => { throw new Error('parked edit must not be reached'); },
} };

const store = require('../src/services/economyStore');
const skins = require('../src/services/skinPresetService');
const premium = require('../src/services/premiumSkinService');
const wear = require('../src/services/skinWearService');

const OWNER = '76561198000000001';

function draft() {
  store.db.exec('DELETE FROM economy_membership_skin_claims; DELETE FROM economy_membership_skin_catalog; DELETE FROM economy_skin_unlocks; DELETE FROM economy_skin_presets;');
  return premium.seedDrafts({ ownerSteamId: OWNER }).skins[0];
}
const color = (r, g, b, a = 1) => ({ r, g, b, a });

test('ordinary skins stay within the in-game range; premium skins may glow up to 4', () => {
  const base = store.getSkinPreset(draft().presetId).skin;
  const glowing = { ...base, eyes: color(3, 0.5, 0) };
  assert.throws(() => skins.sanitizeSkin(glowing), /between 0 and 1/);
  assert.equal(skins.sanitizeSkin(glowing, { extended: true }).eyes.r, 3);
  assert.throws(() => skins.sanitizeSkin({ ...base, eyes: color(4.5, 0, 0) }, { extended: true }), /between 0 and 4/);
  assert.throws(() => skins.sanitizeSkin({ ...base, eyes: color(2, 0, 0, 1.5) }, { extended: true }), /between 0 and 1/);
  assert.equal(skins.hasGlow(glowing), true);
  assert.equal(skins.hasGlow(base), false);
});

test('glow scales the zone colour, replaces an earlier glow and only applies to drafts', () => {
  const skin = draft();
  const before = store.getSkinPreset(skin.presetId).skin.eyes;
  const once = premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['eyes'], strength: 3 });
  assert.equal(once.glow, true);
  const after = store.getSkinPreset(skin.presetId).skin.eyes;
  const peak = Math.max(before.r, before.g, before.b);
  for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(after[k] - (before[k] / peak) * 3) < 1e-5, k);
  assert.ok(Math.abs(Math.max(after.r, after.g, after.b) - 3) < 1e-5, 'brightest channel equals the strength');
  premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['eyes'], strength: 3 });
  assert.deepEqual(store.getSkinPreset(skin.presetId).skin.eyes, after, 'setting the same glow twice does not compound');
  premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['eyes'], strength: 1 });
  assert.equal(skins.hasGlow(store.getSkinPreset(skin.presetId).skin), false);
  for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(store.getSkinPreset(skin.presetId).skin.eyes[k] - before[k]) < 1e-5, 'strength 1 restores the original colour');
  assert.throws(() => premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['eyes'], strength: 5 }), { code: 'PREMIUM_GLOW_INVALID' });
  assert.throws(() => premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['nose'], strength: 2 }), { code: 'PREMIUM_GLOW_INVALID' });
});

test('glow skins are sent to the game marked extended, and probes force the pattern', () => {
  const skin = draft();
  premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['markings'], strength: 2 });
  const preset = store.getSkinPreset(skin.presetId);
  const tokens = wear.buildWearTokens(preset, 'Tyrannosaurus');
  assert.ok(tokens.includes('extended=1'));
  assert.ok(!tokens.includes('probeIndices=1'));
  const probe = wear.buildWearTokens(preset, 'Tyrannosaurus', { pattern: 9, theme: 3 });
  assert.ok(probe.includes('probeIndices=1'));
  assert.ok(probe.includes('pattern=9'));
  assert.ok(probe.includes('theme=3'));
  assert.ok(!probe.includes('preserveIndices=1'));
  assert.match(probe.find((t) => t.startsWith('markings=')), /^markings=\d+\.\d{6},/);
});

test('glow skins cannot be written to parked dinosaurs yet', async () => {
  const skin = draft();
  premium.setGlow({ skinId: skin.id, actorSteamId: OWNER, zones: ['body'], strength: 2 });
  process.env.PARKED_DINO_EDIT_ENABLED = 'true';
  await assert.rejects(skins.applyPreset({ steamId: OWNER, slot: 'slot1', presetId: skin.presetId }), { code: 'SKIN_GLOW_LIVE_ONLY' });
});

test('probe values are whole numbers from 0 to 255', async () => {
  const skin = draft();
  await assert.rejects(premium.probeWear({ skinId: skin.id, actorSteamId: OWNER, pattern: 300 }), { code: 'PREMIUM_PROBE_INVALID' });
  await assert.rejects(premium.probeWear({ skinId: skin.id, actorSteamId: OWNER, theme: 1.5 }), { code: 'PREMIUM_PROBE_INVALID' });
});

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.SKIN_SYSTEM_ENABLED = 'true';

const skins = require('../src/services/skinPresetService');
const { gameColorValue } = require('../src/services/skinGameColor');
const wear = require('../src/services/skinWearService');

const color = (r, g, b, a = 1) => ({ r, g, b, a });
function skin(overrides = {}) {
  const out = { skinVariation: 0, patternIndex: 0, themeIndex: 0 };
  for (const key of skins.COLOR_KEYS) out[key] = color(0.5, 0.4, 0.3);
  return { ...out, ...overrides };
}

test('pure black is sent to the game as #010101', () => {
  assert.equal(gameColorValue(color(0, 0, 0)), '0.003922,0.003922,0.003922,1.000000');
});

test('other colours, including ones with a zero channel, are sent unchanged', () => {
  assert.equal(gameColorValue(color(1, 0, 0)), '1.000000,0.000000,0.000000,1.000000');
  assert.equal(gameColorValue(color(1 / 255, 1 / 255, 1 / 255)), '0.003922,0.003922,0.003922,1.000000');
  assert.equal(gameColorValue(color(0.5, 0.25, 0, 0.5)), '0.500000,0.250000,0.000000,0.500000');
});

test('live wear tokens carry near-black for a pure black zone', () => {
  const preset = { id: 'preset-black', species: 'Tyrannosaurus', description: '', skin: skin({ body: color(0, 0, 0) }) };
  const tokens = wear.buildWearTokens(preset, 'Tyrannosaurus');
  assert.ok(tokens.includes('body=0.003922,0.003922,0.003922,1.000000'));
  assert.ok(tokens.includes('markings=0.500000,0.400000,0.300000,1.000000'));
  assert.equal(preset.skin.body.r, 0, 'the saved preset keeps pure black');
});

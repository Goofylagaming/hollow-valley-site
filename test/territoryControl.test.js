const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CONTROL_CONTRIBUTOR_CAP,
  effectivePresence,
  controlRatePerMinute,
  normalizeControlScore,
  advanceControlScore,
} = require('../server/services/territoryControl');

test('control contribution is capped so large zergs do not accelerate capture indefinitely', () => {
  assert.equal(CONTROL_CONTRIBUTOR_CAP, 4);
  assert.equal(effectivePresence(4), 4);
  assert.equal(effectivePresence(10), 4);

  const four = controlRatePerMinute({ attackers: 4, defenders: 0, momentumRate: 0 });
  const ten = controlRatePerMinute({ attackers: 10, defenders: 0, momentumRate: 0 });
  assert.equal(four.rate, ten.rate);
  assert.equal(four.rate, 7);
  assert.equal(ten.effectiveAttackers, 4);
});

test('equal effective presence freezes territory movement without momentum', () => {
  const state = controlRatePerMinute({ attackers: 3, defenders: 3, momentumRate: 0 });
  assert.equal(state.rate, 0);
  assert.equal(state.contested, true);
});

test('a defender advantage pushes control back toward the owner', () => {
  const state = controlRatePerMinute({ attackers: 2, defenders: 3, momentumRate: 0 });
  assert.equal(state.rate, -4);
});

test('a legitimate zero control score is preserved instead of falling back to -100', () => {
  assert.equal(normalizeControlScore(0, -100), 0);
  assert.equal(normalizeControlScore('0', -100), 0);
  assert.equal(normalizeControlScore(null, -100), -100);

  const oneMinute = advanceControlScore({
    score: normalizeControlScore(0, -100),
    attackers: 2,
    defenders: 3,
    elapsedSeconds: 60,
    momentumRate: 0,
  });
  assert.equal(oneMinute.score, -4);
});

test('verified kill momentum only nudges the existing presence rate', () => {
  const attackerMomentum = controlRatePerMinute({
    attackers: 3,
    defenders: 3,
    momentumRate: 2,
  });
  assert.equal(attackerMomentum.presenceRate, 0);
  assert.equal(attackerMomentum.momentumRate, 2);
  assert.equal(attackerMomentum.rate, 2);

  const defenderMomentum = controlRatePerMinute({
    attackers: 3,
    defenders: 3,
    momentumRate: -1,
  });
  assert.equal(defenderMomentum.rate, -1);
});

test('control advancement uses capped presence and clamps the score to territory limits', () => {
  const oneMinute = advanceControlScore({
    score: -100,
    attackers: 10,
    defenders: 0,
    elapsedSeconds: 60,
    momentumRate: 0,
  });
  assert.equal(oneMinute.score, -93);

  const captured = advanceControlScore({
    score: 99,
    attackers: 4,
    defenders: 0,
    elapsedSeconds: 60,
    momentumRate: 0,
  });
  assert.equal(captured.score, 100);

  const defended = advanceControlScore({
    score: -99,
    attackers: 0,
    defenders: 4,
    elapsedSeconds: 60,
    momentumRate: 0,
  });
  assert.equal(defended.score, -100);
});

test("TERRITORY_WARS_MAX_CAPTURE_MINUTES caps an uncontested capture time", () => {
  const control = require("../server/services/territoryControl");
  assert.equal(control.captureFloorPerMinute({}), 0);
  assert.equal(control.withCaptureFloor(4, { TERRITORY_WARS_MAX_CAPTURE_MINUTES: "20" }), 10);
  assert.equal(control.withCaptureFloor(16, { TERRITORY_WARS_MAX_CAPTURE_MINUTES: "20" }), 16);
  assert.equal(control.withCaptureFloor(-4, { TERRITORY_WARS_MAX_CAPTURE_MINUTES: "20" }), -4);
  assert.equal(control.withCaptureFloor(0, { TERRITORY_WARS_MAX_CAPTURE_MINUTES: "20" }), 0);
  const saved = process.env.TERRITORY_WARS_MAX_CAPTURE_MINUTES;
  process.env.TERRITORY_WARS_MAX_CAPTURE_MINUTES = "20";
  try {
    let score = -100;
    let minutes = 0;
    while (score < 100 && minutes < 100) {
      score = control.advanceControlScore({ score, attackers: 1, defenders: 0, elapsedSeconds: 60 }).score;
      minutes += 1;
    }
    assert.equal(minutes, 20);
  } finally {
    if (saved === undefined) delete process.env.TERRITORY_WARS_MAX_CAPTURE_MINUTES;
    else process.env.TERRITORY_WARS_MAX_CAPTURE_MINUTES = saved;
  }
});

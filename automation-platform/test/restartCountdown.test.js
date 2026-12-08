const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-restart-countdown-'));
process.env.AUTOMATION_DB_PATH = path.join(tempDir, 'automation.sqlite');
process.env.RESTART_TELEMETRY_PATH = path.join(tempDir, 'restart-telemetry.json');
delete process.env.RESTART_COUNTDOWN_ENABLED;
delete process.env.RESTART_COUNTDOWN_SUPPRESS;

const countdown = require('../src/services/restartCountdownService');
const telemetry = require('../src/services/restartTelemetryService');
const herby = require('../src/services/herbyBotOutboxService');
const store = require('../src/services/automationStore');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function env(extra = {}) {
  return {
    RESTART_COUNTDOWN_ENABLED: 'true',
    HERBYBOT_AUTOMATION_TOKEN: 'test-token',
    ...extra,
  };
}

function warn(restartId, extra = {}) {
  return {
    restartId,
    event: 'warning_sent',
    at: '2026-11-30T01:51:00.000Z',
    details: { minutes: 10, text: countdown.MESSAGES[10], ...extra.details },
    ...extra,
    details: { minutes: 10, text: countdown.MESSAGES[10], ...(extra.details || {}) },
  };
}

function deliver(restartId, minutes) {
  const row = store.getOutboxEventByNonce(countdown.countdownNonce(restartId, minutes));
  assert.ok(row, `missing countdown post for ${minutes}`);
  herby.acknowledgeMessage(row.id);
  return store.getOutboxEventByNonce(row.nonce);
}

test.describe('restart countdown', { concurrency: 1 }, () => {

test('countdown Discord posts stay off unless explicitly enabled', () => {
  const restartId = 'restart-disabled-001';
  const result = countdown.onTelemetry(warn(restartId), { env: { HERBYBOT_AUTOMATION_TOKEN: 'test-token' } });
  assert.equal(result.reason, 'disabled');
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 10)), null);
  assert.equal(countdown.enabled({}), false);
  assert.equal(countdown.enabled({ RESTART_COUNTDOWN_ENABLED: 'true' }), true);
});

test('10, 5 and 1 minute posts are queued once each on the announcement outbox', () => {
  const restartId = 'restart-slots-0001';
  const ten = countdown.onTelemetry(warn(restartId, { details: { countdownFollows: true } }), { env: env() });
  const five = countdown.onTelemetry({
    restartId,
    event: 'countdown_sent',
    at: '2026-11-30T01:56:00.000Z',
    details: { minutes: 5 },
  }, { env: env() });
  const one = countdown.onTelemetry({
    restartId,
    event: 'countdown_sent',
    at: '2026-11-30T02:00:00.000Z',
    details: { minutes: 1 },
  }, { env: env() });
  const again = countdown.onTelemetry(warn(restartId, { details: { countdownFollows: true } }), { env: env() });

  assert.equal(ten.queued, true);
  assert.equal(ten.destination, 'announcement');
  assert.equal(ten.message, countdown.MESSAGES[10]);
  assert.equal(five.message, countdown.MESSAGES[5]);
  assert.equal(one.message, countdown.MESSAGES[1]);
  assert.equal(again.reason, 'already-sent');
  const rows = [10, 5, 1].map((minutes) => store.getOutboxEventByNonce(countdown.countdownNonce(restartId, minutes)));
  assert.equal(rows.filter((row) => row?.status === 'pending').length, 3);
  for (const minutes of [10, 5, 1]) {
    const row = store.getOutboxEventByNonce(countdown.countdownNonce(restartId, minutes));
    assert.equal(row.status, 'pending');
    assert.equal(row.destination, 'announcement');
    assert.doesNotMatch(row.message, /@everyone|<@|&/);
  }
});

test('a save abort withdraws a pending 1-minute post and corrects a delivered warning', () => {
  const restartId = 'restart-abort-0001';
  countdown.onTelemetry(warn(restartId, { details: { countdownFollows: true } }), { env: env() });
  assert.equal(deliver(restartId, 10).status, 'delivered');
  countdown.onTelemetry({
    restartId,
    event: 'countdown_sent',
    details: { minutes: 1 },
  }, { env: env() });

  telemetry.ingest({
    restartId,
    event: 'warning_sent',
    at: '2026-11-30T01:51:00.000Z',
    details: { countdownFollows: true },
  });
  telemetry.ingest({
    restartId,
    event: 'failure',
    at: '2026-11-30T02:00:50.000Z',
    message: 'SAVE FAILED - restart aborted',
    details: { stage: 'save' },
  });
  const cleared = countdown.onTelemetry({
    restartId,
    event: 'failure',
    at: '2026-11-30T02:00:50.000Z',
    details: { stage: 'save' },
  }, { env: env() });
  const late = countdown.onTelemetry({
    restartId,
    event: 'countdown_sent',
    details: { minutes: 1 },
  }, { env: env() });

  assert.equal(cleared.corrected, true);
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 1)).status, 'failed');
  const correction = store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 'cleared'));
  assert.equal(correction.status, 'pending');
  assert.match(correction.message, /save did not succeed/);
  assert.doesNotMatch(correction.message, /restarting in 1 minute/);
  assert.equal(late.reason, 'already-cleared');
  assert.equal(
    store.listOutboxEvents({ statuses: ['pending'], limit: 20 }).filter((row) => row.message.includes('restarting in 1 minute') && row.nonce.includes(restartId)).length,
    0,
  );
});

test('a failure after shutdown does not retract a countdown that already matched the restart', () => {
  const restartId = 'restart-shutdown-01';
  telemetry.ingest({ restartId, event: 'warning_sent', at: '2026-11-30T01:51:00.000Z' });
  telemetry.ingest({ restartId, event: 'shutdown_requested', at: '2026-11-30T02:01:00.000Z' });
  telemetry.ingest({
    restartId,
    event: 'failure',
    at: '2026-11-30T02:01:40.000Z',
    details: { stage: 'process_exit' },
  });
  countdown.onTelemetry(warn(restartId), { env: env() });
  const result = countdown.onTelemetry({
    restartId,
    event: 'failure',
    at: '2026-11-30T02:01:40.000Z',
    details: { stage: 'process_exit' },
  }, { env: env() });
  assert.equal(result.reason, 'failure-after-shutdown');
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 'cleared')), null);
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 10)).status, 'pending');
});

test('suppress cancels pending countdown posts and blocks a later 1-minute post', () => {
  const restartId = 'restart-suppress-01';
  countdown.onTelemetry(warn(restartId), { env: env() });
  const result = countdown.onTelemetry({
    restartId,
    event: 'countdown_sent',
    details: { minutes: 1 },
  }, { env: env({ RESTART_COUNTDOWN_SUPPRESS: 'true' }) });
  assert.equal(result.reason, 'suppressed');
  assert.equal(result.corrected, false);
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 10)).status, 'failed');
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 1)), null);
});

test('a delivered warning is corrected when the countdown is suppressed', () => {
  const restartId = 'restart-suppress-02';
  countdown.onTelemetry(warn(restartId), { env: env() });
  assert.equal(deliver(restartId, 10).status, 'delivered');
  telemetry.ingest({ restartId, event: 'warning_sent', at: '2026-11-30T01:51:00.000Z' });
  const cleared = countdown.sweepStaleCountdowns({
    env: env({ RESTART_COUNTDOWN_SUPPRESS: 'true' }),
    nowMs: Date.parse('2026-11-30T01:52:00.000Z'),
  });
  assert.equal(cleared.corrected, true);
  assert.match(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 'cleared')).message, /countdown was cancelled/);
});

test('a countdown that promised further warnings is cleared after 12 quiet minutes', () => {
  const restartId = 'restart-stall-0001';
  const at = new Date(Date.now() - 13 * 60 * 1000).toISOString();
  telemetry.ingest({
    restartId,
    event: 'warning_sent',
    at,
    details: { countdownFollows: true, minutes: 10 },
  });
  countdown.onTelemetry(warn(restartId, { at, details: { countdownFollows: true } }), { env: env() });
  assert.equal(deliver(restartId, 10).status, 'delivered');

  const early = countdown.sweepStaleCountdowns({ env: env(), nowMs: Date.parse(at) + 5 * 60 * 1000 });
  assert.equal(early.reason, 'within-window');

  const stalled = countdown.sweepStaleCountdowns({ env: env(), nowMs: Date.parse(at) + countdown.STALL_AFTER_MS + 1000 });
  assert.equal(stalled.reason, 'stalled');
  assert.match(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 'cleared')).message, /cleared/);
});

test('the original silent wait is not treated as a stalled countdown', () => {
  const restartId = 'restart-legacy-0001';
  const at = new Date(Date.now() - 13 * 60 * 1000).toISOString();
  telemetry.ingest({ restartId, event: 'warning_sent', at, details: { minutes: 10 } });
  countdown.onTelemetry(warn(restartId, { at }), { env: env() });
  const result = countdown.sweepStaleCountdowns({ env: env(), nowMs: Date.now() });
  assert.equal(result.reason, 'not-following');
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 'cleared')), null);
});

test('a confirmed save keeps the countdown in place', () => {
  const restartId = 'restart-saving-0001';
  const at = new Date(Date.now() - 13 * 60 * 1000).toISOString();
  telemetry.ingest({ restartId, event: 'warning_sent', at, details: { countdownFollows: true } });
  telemetry.ingest({ restartId, event: 'save_requested', at: new Date(Date.now() - 60 * 1000).toISOString() });
  countdown.onTelemetry(warn(restartId, { at, details: { countdownFollows: true } }), { env: env() });
  const result = countdown.sweepStaleCountdowns({ env: env(), nowMs: Date.now() });
  assert.equal(result.reason, 'restart-proceeding');
});

test('Discord is skipped when the HerbyBot bridge token is missing, and odd offsets are ignored', () => {
  const restartId = 'restart-notoken-001';
  const missing = countdown.onTelemetry(warn(restartId), { env: { RESTART_COUNTDOWN_ENABLED: 'true' } });
  assert.equal(missing.reason, 'herbybot-not-configured');
  assert.equal(store.getOutboxEventByNonce(countdown.countdownNonce(restartId, 10)), null);
  const odd = countdown.onTelemetry({
    restartId: 'restart-odd-000001',
    event: 'countdown_sent',
    details: { minutes: 3 },
  }, { env: env() });
  assert.equal(odd.reason, 'unsupported-offset');
});

test('a very long restart id still produces one valid announcement nonce', () => {
  const restartId = `restart-${'a'.repeat(120)}`;
  assert.equal(restartId.length, 128);
  const nonce = countdown.countdownNonce(restartId, 10);
  assert.match(nonce, /^rc-[0-9a-f]{40}-10$/);
  const result = countdown.onTelemetry(warn(restartId), { env: env() });
  assert.equal(result.queued, true);
  assert.equal(result.nonce, nonce);
});

test('countdown telemetry is accepted and the Windows restart script keeps the existing save path', () => {
  const accepted = telemetry.ingest({
    restartId: 'restart-count-0001',
    event: 'countdown_sent',
    at: '2026-11-30T01:56:00.000Z',
    details: { minutes: 5 },
  });
  assert.equal(accepted.accepted, true);

  const ps = read('scripts/windows/HollowValley-AutoRestart.ps1');
  const service = read('automation-platform/src/services/restartCountdownService.js');
  const route = read('automation-platform/src/routes/binaryLaneCommandBridgeRoutes.js');
  const index = read('automation-platform/src/index.js');

  assert.match(ps, /HOLLOW_VALLEY_RESTART_COUNTDOWN -eq 'true'/);
  assert.match(ps, /\[switch\]\$Countdown/);
  assert.match(ps, /Start-Sleep -Seconds 300/);
  assert.match(ps, /Start-Sleep -Seconds 240/);
  assert.match(ps, /Start-Sleep -Seconds 50/);
  assert.match(ps, /Start-Sleep -Seconds 590/);
  assert.match(ps, /countdown_sent/);
  assert.match(ps, /countdownFollows = \$true/);
  for (const minutes of [10, 5, 1]) {
    assert.ok(ps.includes(countdown.MESSAGES[minutes]), `missing in-game warning for ${minutes}`);
  }
  assert.match(ps, /Send-RconCommand -Code \(\[byte\]0x50\)/);
  assert.match(ps, /Stop-Process -Force/);
  assert.doesNotMatch(ps, /\bStart-Process\b/);
  assert.doesNotMatch(ps, /StartHollowValley\.bat/);
  assert.doesNotMatch(ps, /dwmapi|Synstack/i);

  assert.doesNotMatch(service, /rconControl|executeRconCommand|0x10/);
  assert.match(route, /restartTelemetry\.ingest/);
  assert.match(route, /restartCountdown\.onTelemetry/);
  assert.match(index, /startRestartCountdown\(\)/);
});

});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

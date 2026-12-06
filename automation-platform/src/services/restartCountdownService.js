const { createHash } = require('node:crypto');
const store = require('./automationStore');
const herbyBot = require('./herbyBotOutboxService');
const restartTelemetry = require('./restartTelemetryService');

const SLOTS = Object.freeze([10, 5, 1]);
const STALL_AFTER_MS = 12 * 60 * 1000;
const STATE_PREFIX = 'restart-countdown:';

const MESSAGES = Object.freeze({
  10: 'Server is restarting in 10 minutes, please find a safe place whilst the restart takes place.',
  5: 'Server is restarting in 5 minutes, please find a safe place whilst the restart takes place.',
  1: 'Server is restarting in 1 minute, please find a safe place whilst the restart takes place.',
  save: 'Restart update: the restart was cancelled because the save did not succeed. Please ignore the earlier countdown. The server is still running.',
  stalled: 'Restart update: this countdown has been cleared because the restart did not confirm it was still going ahead. Please ignore earlier countdown messages.',
  suppressed: 'Restart update: this restart countdown was cancelled. Please ignore earlier countdown messages.',
});

function enabled(env = process.env) {
  return String(env.RESTART_COUNTDOWN_ENABLED || '').trim().toLowerCase() === 'true';
}

function suppressed(env = process.env) {
  return String(env.RESTART_COUNTDOWN_SUPPRESS || '').trim().toLowerCase() === 'true';
}

function discordReady(env = process.env) {
  return Boolean(String(env.HERBYBOT_AUTOMATION_TOKEN || '').trim());
}

function active(env = process.env) {
  return enabled(env) || suppressed(env);
}

function validRestartId(value) {
  return /^[A-Za-z0-9:_-]{8,128}$/.test(String(value || '').trim());
}

function countdownNonce(restartId, slot) {
  const direct = `rc-${restartId}-${slot}`;
  if (/^[A-Za-z0-9:_-]{8,128}$/.test(direct)) return direct;
  const hash = createHash('sha256').update(String(restartId)).digest('hex').slice(0, 40);
  const hashed = `rc-${hash}-${slot}`;
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(hashed)) throw new Error('Restart countdown nonce is invalid');
  return hashed;
}

function stateKey(restartId) {
  return `${STATE_PREFIX}${restartId}`;
}

function emptyState() {
  return {
    posted: { 10: false, 5: false, 1: false },
    countdownFollows: false,
    warningAt: null,
    corrected: false,
    correctionPending: false,
    clearReason: null,
  };
}

function loadState(restartId) {
  const stored = store.getState(stateKey(restartId), null)?.value || {};
  return {
    ...emptyState(),
    ...stored,
    posted: { ...emptyState().posted, ...(stored.posted || {}) },
  };
}

function saveState(restartId, value) {
  store.setState(stateKey(restartId), value);
  return value;
}

function findRun(restartId) {
  const snapshot = restartTelemetry.getState();
  if (snapshot.current?.restartId === restartId) return snapshot.current;
  return (snapshot.recent || []).find((run) => run.restartId === restartId) || null;
}

function shutdownAlreadyRequested(run) {
  const events = run?.events || [];
  const shutdown = events.find((entry) => entry.event === 'shutdown_requested');
  const failure = events.find((entry) => entry.event === 'failure');
  if (!shutdown) return false;
  if (!failure) return true;
  return shutdown.at <= failure.at;
}

function slotStatus(restartId, minutes) {
  return store.getOutboxEventByNonce(countdownNonce(restartId, minutes));
}

function handedToDiscord(restartId) {
  return SLOTS.some((minutes) => {
    const event = slotStatus(restartId, minutes);
    return event && (event.status === 'claimed' || event.status === 'delivered');
  });
}

function cancelPendingSlots(restartId) {
  let cancelled = 0;
  for (const minutes of SLOTS) {
    cancelled += store.cancelPendingOutboxNonce(
      countdownNonce(restartId, minutes),
      'Restart countdown withdrawn before delivery',
    );
  }
  return cancelled;
}

function queueCorrection(restartId, reason, env) {
  const message = MESSAGES[reason] || MESSAGES.stalled;
  if (!discordReady(env)) return { queued: false, reason: 'herbybot-not-configured' };
  const event = herbyBot.queueAnnouncement(message, { nonce: countdownNonce(restartId, 'cleared') });
  return { queued: true, id: event?.id || null, destination: event?.destination || 'announcement' };
}

function withdraw(restartId, reason, { env = process.env } = {}) {
  const state = loadState(restartId);
  const cancelled = state.corrected ? 0 : cancelPendingSlots(restartId);
  if (state.corrected && !state.correctionPending) {
    return { skipped: true, reason: 'already-cleared', cancelled, restartId };
  }

  const needsCorrection = handedToDiscord(restartId) || state.correctionPending;
  let correctionPending = false;
  let correctedMessage = false;
  if (needsCorrection) {
    const queued = queueCorrection(restartId, state.clearReason || reason, env);
    if (!queued.queued) correctionPending = true;
    else correctedMessage = true;
  }

  saveState(restartId, {
    ...state,
    corrected: true,
    correctionPending,
    clearReason: state.clearReason || reason,
  });
  return {
    skipped: false,
    restartId,
    reason,
    cancelled,
    corrected: correctedMessage,
    correctionPending,
  };
}

function publishSlot(restartId, minutes, { env = process.env, at = null, countdownFollows = false } = {}) {
  if (!SLOTS.includes(minutes)) return { skipped: true, reason: 'unsupported-offset', restartId };
  const state = loadState(restartId);
  if (state.corrected) return { skipped: true, reason: 'already-cleared', restartId };
  const next = {
    ...state,
    countdownFollows: state.countdownFollows || countdownFollows === true,
    warningAt: state.warningAt || (minutes === 10 ? at : state.warningAt),
  };
  if (minutes === 10 && at && !state.warningAt) next.warningAt = at;
  if (next.posted[minutes]) {
    saveState(restartId, next);
    return { skipped: true, reason: 'already-sent', restartId, minutes };
  }
  if (!discordReady(env)) {
    saveState(restartId, next);
    return { skipped: true, reason: 'herbybot-not-configured', restartId, minutes };
  }

  const event = herbyBot.queueAnnouncement(MESSAGES[minutes], { nonce: countdownNonce(restartId, minutes) });
  next.posted[minutes] = true;
  saveState(restartId, next);
  return {
    skipped: false,
    restartId,
    minutes,
    queued: true,
    destination: event?.destination || 'announcement',
    nonce: event?.nonce || countdownNonce(restartId, minutes),
    message: event?.message || MESSAGES[minutes],
  };
}

function failureReason(payload, run) {
  const stage = String(payload?.details?.stage || run?.events?.find((entry) => entry.event === 'failure')?.details?.stage || '');
  return stage === 'save' ? 'save' : 'stalled';
}

function onTelemetry(payload = {}, { env = process.env, nowMs = Date.now() } = {}) {
  if (!active(env)) return { skipped: true, reason: 'disabled' };
  const restartId = String(payload.restartId || '').trim();
  const event = String(payload.event || '').trim();
  if (!validRestartId(restartId)) return { skipped: true, reason: 'invalid-restart-id' };

  if (suppressed(env)) return withdraw(restartId, 'suppressed', { env });

  const run = findRun(restartId);
  if (event === 'failure') {
    if (shutdownAlreadyRequested(run)) return { skipped: true, reason: 'failure-after-shutdown', restartId };
    return withdraw(restartId, failureReason(payload, run), { env });
  }

  if (!enabled(env)) return { skipped: true, reason: 'disabled' };

  if (event === 'warning_sent' || event === 'countdown_sent') {
    if (run && (run.events || []).some((entry) => entry.event === 'failure') && !shutdownAlreadyRequested(run)) {
      return withdraw(restartId, failureReason({}, run), { env });
    }
  }

  if (event === 'warning_sent') {
    const follows = payload.details?.countdownFollows === true
      || String(payload.details?.countdownFollows || '').toLowerCase() === 'true';
    const at = payload.at || new Date(nowMs).toISOString();
    return publishSlot(restartId, 10, { env, at, countdownFollows: follows });
  }

  if (event === 'countdown_sent') {
    const minutes = Number(payload.details?.minutes);
    return publishSlot(restartId, minutes, { env, at: payload.at || new Date(nowMs).toISOString() });
  }

  return { skipped: true, reason: 'ignored-event', restartId };
}

function sweepStaleCountdowns({ env = process.env, nowMs = Date.now() } = {}) {
  if (!active(env)) return { skipped: true, reason: 'disabled' };
  const current = restartTelemetry.getState(new Date(nowMs)).current;
  if (!current?.restartId) return { skipped: true, reason: 'no-active-run' };
  if (suppressed(env)) return withdraw(current.restartId, 'suppressed', { env });
  if (!enabled(env)) return { skipped: true, reason: 'disabled' };

  const state = loadState(current.restartId);
  if (state.correctionPending) return withdraw(current.restartId, state.clearReason || 'stalled', { env });
  if (!state.countdownFollows || state.corrected) {
    return { skipped: true, reason: 'not-following', restartId: current.restartId };
  }

  const events = current.events || [];
  if (events.some((entry) => entry.event === 'save_requested' || entry.event === 'shutdown_requested' || entry.event === 'success')) {
    return { skipped: true, reason: 'restart-proceeding', restartId: current.restartId };
  }
  if (events.some((entry) => entry.event === 'failure')) {
    if (shutdownAlreadyRequested(current)) return { skipped: true, reason: 'failure-after-shutdown', restartId: current.restartId };
    return withdraw(current.restartId, failureReason({}, current), { env });
  }

  const warningAt = Date.parse(state.warningAt || current.startedAt || '');
  if (!Number.isFinite(warningAt)) return { skipped: true, reason: 'no-warning-time', restartId: current.restartId };
  if (nowMs < warningAt + STALL_AFTER_MS) return { skipped: true, reason: 'within-window', restartId: current.restartId };
  return withdraw(current.restartId, 'stalled', { env });
}

function startRestartCountdown() {
  const intervalMs = Math.max(5000, Number(process.env.RESTART_COUNTDOWN_SWEEP_MS || 15000));
  const timer = setInterval(() => {
    try {
      sweepStaleCountdowns();
    } catch (error) {
      console.warn('[restart-countdown]', error.message);
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = {
  MESSAGES,
  STALL_AFTER_MS,
  SLOTS,
  enabled,
  suppressed,
  countdownNonce,
  onTelemetry,
  sweepStaleCountdowns,
  startRestartCountdown,
};

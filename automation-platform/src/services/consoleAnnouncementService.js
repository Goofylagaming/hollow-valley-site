'use strict';

// Owner console "Send an announcement": one message, posted by HerbyBot to the
// Discord channels the owner ticks. Queuing is not delivery; HerbyBot acks
// each outbox row once Discord accepts it.
//
//   events        -> outbox "event-announcement" (event start/finish channel)
//   announcements -> outbox "announcement" (Community Announcements)
//   results       -> outbox "event-results" (#event-results; event results
//                    moved from the website's Activity page, Dec 2026)
//   kill-feed     -> outbox "kill-feed" as a notice card. HerbyBot renders
//                    kill-feed rows only from a known card type, never as text.
//
// Never pings anyone: this route has no mention option on purpose.
const outbox = require('./herbyBotOutboxService');
const store = require('./automationStore');

const TARGETS = Object.freeze({
  events: 'event-announcement',
  announcements: 'announcement',
  'kill-feed': 'kill-feed',
  results: 'event-results',
});
const NOTICE_TYPE = 'hollow-valley-notice';
// Mirrors HerbyBot's kill-feed refusal rule so a card is refused here, with a
// clear reason, rather than failing later in the bot.
const KILL_FEED_UNSAFE = /\d{15,}|steamId|loggedPosition|"x"\s*:|"y"\s*:|"z"\s*:/i;

function invalid(message, code = 'CONSOLE_ANNOUNCEMENT_INVALID') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function validate(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) invalid('An announcement is required.');
  const requestId = String(payload.requestId || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)) {
    invalid('A valid announcement request ID is required.');
  }
  const title = String(payload.title || '').trim();
  if (title.length > 80 || /[\x00-\x1f\x7f]/.test(title)) invalid('The title must be up to 80 characters on one line.');
  const message = String(payload.message || '').trim();
  if (!message || message.length > 1800 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) {
    invalid('The announcement must be 1–1,800 characters.');
  }
  if (/@(everyone|here)|<@[&!]?\d+>/i.test(message + ' ' + title)) {
    invalid('Console announcements never ping. Remove @everyone, @here and mentions.');
  }
  const targets = payload.targets;
  if (!Array.isArray(targets) || !targets.length || new Set(targets).size !== targets.length ||
      targets.some((t) => !Object.prototype.hasOwnProperty.call(TARGETS, t))) {
    invalid('Choose at least one Discord channel.');
  }
  if (targets.includes('kill-feed') && KILL_FEED_UNSAFE.test(title + ' ' + message)) {
    invalid('The kill feed refuses long numbers (like IDs) and coordinates. Remove them or untick Kill feed.');
  }
  return { requestId, title, message, targets: [...targets].sort() };
}

function noticeCard({ title, message }, postedAt) {
  return JSON.stringify({ type: NOTICE_TYPE, version: 1, title: title || 'Hollow Valley', body: message, postedAt });
}

function queueAnnouncement(payload, { now = () => new Date() } = {}) {
  if (!outbox.configured()) invalid('HerbyBot is not configured for announcements.', 'CONSOLE_ANNOUNCEMENT_UNAVAILABLE');
  const a = validate(payload);
  const key = 'console-announcement:' + a.requestId;
  const signature = JSON.stringify({ title: a.title, message: a.message, targets: a.targets });
  const reservation = store.reserveState(key, { signature, result: null });
  if (!reservation.inserted) {
    if (reservation.value.signature !== signature) invalid('This announcement ID was already used for different content.', 'CONSOLE_ANNOUNCEMENT_CONFLICT');
    if (reservation.value.result) return reservation.value.result;
    invalid('This announcement is still being queued. Check the outbox before sending it again.', 'CONSOLE_ANNOUNCEMENT_UNAVAILABLE');
  }
  const postedAt = now().toISOString();
  const text = a.title ? `📣 **${a.title}**\n${a.message}` : a.message;
  const receipts = [];
  for (const target of a.targets) {
    const destination = TARGETS[target];
    const body = destination === 'kill-feed' ? noticeCard(a, postedAt) : text;
    const event = outbox.queueMessage({
      destination, message: body,
      nonce: 'hv-console-' + a.requestId.replace(/-/g, '') + '-' + destination,
    });
    receipts.push({ target, destination, eventId: event.id, state: event.status });
  }
  const result = { queued: true, requestId: a.requestId, receipts, deliveryConfirmed: false };
  store.setState(key, { signature, result });
  return result;
}

module.exports = { TARGETS, NOTICE_TYPE, validate, noticeCard, queueAnnouncement };

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.HERBYBOT_AUTOMATION_TOKEN = 'test-only-herbybot-token';
const announcements = require('../src/services/consoleAnnouncementService');
const store = require('../src/services/automationStore');

const base = () => ({
  title: 'Weekend Coin Rush', message: 'Every dino earns +100 coins a minute until Sunday night.',
  targets: ['events', 'kill-feed'], requestId: '0f6a1c2e-1d0b-4b8e-9a59-7f6f1b2c3d4e',
});

test('queues one row per ticked channel; kill feed gets a notice card', () => {
  const result = announcements.queueAnnouncement(base(), { now: () => new Date('2026-12-11T07:00:00Z') });
  assert.equal(result.deliveryConfirmed, false);
  assert.deepEqual(result.receipts.map((r) => r.destination), ['event-announcement', 'kill-feed']);
  const events = result.receipts.map((r) => store.getOutboxEvent(r.eventId));
  assert.match(events[0].message, /^📣 \*\*Weekend Coin Rush\*\*\nEvery dino/);
  const card = JSON.parse(events[1].message);
  assert.deepEqual(card, { type: 'hollow-valley-notice', version: 1, title: 'Weekend Coin Rush',
    body: base().message, postedAt: '2026-12-11T07:00:00.000Z' });
  const again = announcements.queueAnnouncement(base());
  assert.deepEqual(again.receipts, result.receipts, 'a retry returns the same rows');
  assert.throws(() => announcements.queueAnnouncement({ ...base(), message: 'different' }), /already used/);
});

test('refuses pings, unknown channels and numbers the kill feed would reject', () => {
  const b = { ...base(), requestId: 'aaaaaaaa-1d0b-4b8e-9a59-7f6f1b2c3d4e' };
  assert.throws(() => announcements.validate({ ...b, message: 'hi @everyone' }), /never ping/);
  assert.throws(() => announcements.validate({ ...b, message: 'hi <@123456789012345678>' }), /never ping/);
  assert.throws(() => announcements.validate({ ...b, targets: ['alert'] }), /Discord channel/);
  assert.throws(() => announcements.validate({ ...b, targets: [] }), /Discord channel/);
  assert.throws(() => announcements.validate({ ...b, message: 'see 76561198038977506' }), /kill feed/);
  assert.doesNotThrow(() => announcements.validate({ ...b, targets: ['events'], message: 'see 76561198038977506' }));
  assert.throws(() => announcements.validate({ ...b, requestId: 'nope' }), /request ID/);
  assert.throws(() => announcements.validate({ ...b, message: 'x'.repeat(1801) }), /1,800/);
});

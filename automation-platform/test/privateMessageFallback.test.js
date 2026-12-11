'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const messages = require('../src/services/privateMessageService');

const STEAM = '76561198000000123';
const missing = async () => { throw new Error('Message not sent: SendNewChatMessage not found; ClientShowNotification not found'); };
function fakeRcon({ enabled = true, confirmed = true } = {}) {
  const calls = [];
  return {
    calls,
    writeEnabled: (action) => enabled && action === 'directMessage',
    getState: () => ({ configured: true }),
    execute: async (action, payload) => { calls.push({ action, payload }); return { confirmed }; },
  };
}

test('mod missing its chat functions falls back to an RCON direct message when switched on', async () => {
  messages.resetFallbackForTest();
  const rcon = fakeRcon();
  const env = { INGAME_PRIVATE_MESSAGE_RCON_FALLBACK: 'true' };
  let modCalls = 0;
  const mod = async (args) => { modCalls += 1; return missing(args); };
  const now = Date.parse('2026-12-11T10:00:00Z');
  const first = await messages.sendWithFallback({ steamId: STEAM, text: 'Quest done', style: 'auto' }, { env, now, mod, rcon });
  assert.equal(first.outcome.message, 'sent via rcon');
  assert.deepEqual(rcon.calls[0], { action: 'directMessage', payload: { steamId: STEAM, message: 'Quest done' } });
  // Within 30 minutes the mod is skipped entirely.
  await messages.sendWithFallback({ steamId: STEAM, text: 'Second', style: 'auto' }, { env, now: now + 60_000, mod, rcon });
  assert.equal(modCalls, 1);
  assert.equal(rcon.calls.length, 2);
  // After the back-off the mod is tried again.
  await messages.sendWithFallback({ steamId: STEAM, text: 'Third', style: 'auto' }, { env, now: now + 31 * 60_000, mod, rcon });
  assert.equal(modCalls, 2);
});

test('without the fallback switch, or with the RCON gate closed, the mod error is kept', async () => {
  messages.resetFallbackForTest();
  const rcon = fakeRcon();
  await assert.rejects(messages.sendWithFallback({ steamId: STEAM, text: 'x' }, { env: {}, mod: missing, rcon }), /not found/);
  const closed = fakeRcon({ enabled: false });
  await assert.rejects(messages.sendWithFallback({ steamId: STEAM, text: 'x' }, { env: { INGAME_PRIVATE_MESSAGE_RCON_FALLBACK: 'true' }, mod: missing, rcon: closed }), /not found/);
  assert.equal(rcon.calls.length + closed.calls.length, 0);
});

test('an offline player is never sent by RCON; the message waits', async () => {
  messages.resetFallbackForTest();
  const rcon = fakeRcon();
  const offline = async () => { throw new Error('Player is not connected to the server.'); };
  await assert.rejects(messages.sendWithFallback({ steamId: STEAM, text: 'x' }, { env: { INGAME_PRIVATE_MESSAGE_RCON_FALLBACK: 'true' }, mod: offline, rcon }), /not connected/);
  assert.equal(rcon.calls.length, 0);
});

test('a working mod is used as before', async () => {
  messages.resetFallbackForTest();
  const rcon = fakeRcon();
  const ok = async () => ({ outcome: { message: 'sent via SendNewChatMessage' } });
  const result = await messages.sendWithFallback({ steamId: STEAM, text: 'x' }, { env: { INGAME_PRIVATE_MESSAGE_RCON_FALLBACK: 'true' }, mod: ok, rcon });
  assert.equal(result.outcome.message, 'sent via SendNewChatMessage');
  assert.equal(rcon.calls.length, 0);
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { deliverEvent, createHerbyBotAutomationBridge } = require('../integration/herbyBotBridge');

test('HerbyBot bridge delivers through the existing ready Discord client with nonce dedupe', async () => {
  const sent = [];
  let loginCalls = 0;
  const client = {
    isReady: () => true,
    login: async () => { loginCalls += 1; },
    channels: {
      fetch: async (id) => ({
        isTextBased: () => true,
        send: async (payload) => {
          sent.push({ id, payload });
          return { id: 'discord-message-1' };
        },
      }),
    },
  };

  const previous = process.env.DISCORD_ANNOUNCEMENT_CHANNEL_ID;
  process.env.DISCORD_ANNOUNCEMENT_CHANNEL_ID = '123456789012345678';
  try {
    const result = await deliverEvent(client, {
      id: 'event-1',
      destination: 'announcement',
      message: 'Hello from automation',
      nonce: 'announcement:event:001',
    });

    assert.equal(loginCalls, 0);
    assert.equal(result.channelId, '123456789012345678');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].payload.content, 'Hello from automation');
    assert.equal(sent[0].payload.nonce, 'announcement:event:001');
    assert.equal(sent[0].payload.enforceNonce, true);
    assert.deepEqual(sent[0].payload.allowedMentions, { parse: [] });
  } finally {
    if (previous === undefined) delete process.env.DISCORD_ANNOUNCEMENT_CHANNEL_ID;
    else process.env.DISCORD_ANNOUNCEMENT_CHANNEL_ID = previous;
  }
});

test('HerbyBot bridge polls, sends and acknowledges without creating another client', async () => {
  const calls = [];
  const client = {
    isReady: () => true,
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async () => ({ id: 'discord-message-2' }),
      }),
    },
  };
  const api = {
    async claimMessages() {
      calls.push('claim');
      return {
        events: [{
          id: 'event-2',
          destination: 'alert',
          message: 'Server alert',
          nonce: 'alert:event:002',
        }],
      };
    },
    async acknowledgeMessage(id) { calls.push(`ack:${id}`); },
    async failMessage(id) { calls.push(`fail:${id}`); },
  };

  const previous = process.env.DISCORD_ALERT_CHANNEL_ID;
  process.env.DISCORD_ALERT_CHANNEL_ID = '987654321098765432';
  try {
    const bridge = createHerbyBotAutomationBridge({ client, api });
    const result = await bridge.pollOnce();

    assert.equal(result.checked, 1);
    assert.equal(result.delivered, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(calls, ['claim', 'ack:event-2']);
  } finally {
    if (previous === undefined) delete process.env.DISCORD_ALERT_CHANNEL_ID;
    else process.env.DISCORD_ALERT_CHANNEL_ID = previous;
  }
});

test('kill feed delivery posts an embed and refuses cards that carry a Steam ID', async () => {
  const sent = [];
  const client = {
    isReady: () => true,
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (payload) => {
          sent.push(payload);
          return { id: 'discord-kill-1' };
        },
      }),
    },
  };
  const previous = process.env.DISCORD_KILL_FEED_CHANNEL_ID;
  process.env.DISCORD_KILL_FEED_CHANNEL_ID = '155000000000000001';
  const card = {
    type: 'hollow-valley-kill-feed',
    version: 1,
    occurredAt: '2026-10-02T20:45:11.960Z',
    summary: 'Goofy killed Heart Eternal.',
    killer: { name: 'Goofy', species: 'Tyrannosaurus', growthPercent: 78, discordName: 'goofy' },
    victim: { name: 'Heart Eternal', species: 'Diabloceratops', growthPercent: 26 },
  };
  try {
    const result = await deliverEvent(client, {
      id: 'kill-1',
      destination: 'kill-feed',
      message: JSON.stringify(card),
      nonce: 'killfeed:abc12345',
    });
    assert.equal(result.channelId, '155000000000000001');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content, undefined);
    assert.equal(sent[0].embeds[0].title, 'Hollow Valley kill');
    assert.equal(sent[0].embeds[0].color, 0x1B4D3E);
    assert.match(sent[0].embeds[0].fields[0].value, /Goofy/);
    assert.match(sent[0].embeds[0].fields[0].value, /78% growth/);
    assert.match(sent[0].embeds[0].fields[1].value, /Diabloceratops/);
    assert.equal(sent[0].embeds[0].image, undefined);
    assert.equal(sent[0].embeds[0].thumbnail, undefined);
    assert.doesNotMatch(JSON.stringify(sent[0]), /7656119|steamId|loggedPosition/);
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });

    await assert.rejects(
      () => deliverEvent(client, {
        id: 'kill-2',
        destination: 'kill-feed',
        message: JSON.stringify({ ...card, killer: { name: 'Goofy', steamId: '76561198000001001' } }),
        nonce: 'killfeed:abc12346',
      }),
      /not safe to post/
    );
    assert.equal(sent.length, 1);
  } finally {
    if (previous === undefined) delete process.env.DISCORD_KILL_FEED_CHANNEL_ID;
    else process.env.DISCORD_KILL_FEED_CHANNEL_ID = previous;
  }
});

test('HerbyBot bridge consumes old game chat events without sending to Discord', async () => {
  const calls = [];
  const client = {
    isReady: () => true,
    channels: { fetch: async () => { throw new Error('Discord must not be called'); } },
  };
  const api = {
    async claimMessages() { return { events: [{ id: 'old-chat', destination: 'game-chat', message: 'old message' }] }; },
    async acknowledgeMessage(id) { calls.push(`ack:${id}`); },
    async failMessage(id) { calls.push(`fail:${id}`); },
  };
  const result = await createHerbyBotAutomationBridge({ client, api }).pollOnce();
  assert.equal(result.failed, 0);
  assert.deepEqual(calls, ['ack:old-chat']);
});

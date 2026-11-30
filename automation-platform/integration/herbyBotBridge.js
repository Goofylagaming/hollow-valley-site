const automation = require('./herbyBotAutomationClient');
const { buildDiscordEmbed, isPublicSafe } = require('../src/services/killFeedCard');

function destinationChannelId(destination) {
  if (destination === 'announcement') {
    return String(process.env.DISCORD_ANNOUNCEMENT_CHANNEL_ID || '').trim();
  }
  if (destination === 'alert') {
    return String(process.env.DISCORD_ALERT_CHANNEL_ID || '').trim();
  }
  if (destination === 'progress') {
    return String(process.env.DISCORD_PROGRESS_CHANNEL_ID || '').trim();
  }
  if (destination === 'kill-feed') {
    return String(process.env.DISCORD_KILL_FEED_CHANNEL_ID || '').trim();
  }
  return '';
}

function killFeedPayload(event) {
  const raw = String(event?.message || '');
  if (/\d{15,}/.test(raw) || /steamId|loggedPosition/i.test(raw)) {
    throw new Error('Kill feed card is not safe to post');
  }
  let card = null;
  try { card = JSON.parse(raw); } catch { card = null; }
  if (!card || !isPublicSafe(card)) throw new Error('Kill feed card is not safe to post');
  const embed = buildDiscordEmbed(card);
  if (!embed) throw new Error('Kill feed card is not safe to post');
  return embed;
}

async function deliverEvent(client, event) {
  if (!client?.isReady?.()) throw new Error('HerbyBot Discord client is not ready');
  const channelId = destinationChannelId(event?.destination);
  if (!channelId) throw new Error(`Discord channel is not configured for HerbyBot destination: ${event?.destination || 'unknown'}`);

  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased?.()) throw new Error('Configured HerbyBot destination is not a text channel');

  const nonce = String(event.nonce || event.id);
  const message = event.destination === 'kill-feed'
    ? await channel.send({
      embeds: [killFeedPayload(event)],
      allowedMentions: { parse: [] },
      nonce,
      enforceNonce: true,
    })
    : await channel.send({
      content: String(event.message || ''),
      allowedMentions: { parse: [] },
      nonce,
      enforceNonce: true,
    });
  return { discordMessageId: message?.id || null, channelId };
}

function createHerbyBotAutomationBridge({
  client,
  pollIntervalMs = Number(process.env.HERBYBOT_AUTOMATION_POLL_INTERVAL_MS || 15000),
  batchSize = Number(process.env.HERBYBOT_AUTOMATION_BATCH_SIZE || 10),
  leaseSeconds = Number(process.env.HERBYBOT_AUTOMATION_LEASE_SECONDS || 60),
  api = automation,
} = {}) {
  if (!client) throw new Error('Existing HerbyBot Discord client is required');
  let cycleRunning = false;
  let timer = null;

  async function pollOnce() {
    if (cycleRunning) return { skipped: true, reason: 'poll-already-running' };
    if (!client.isReady?.()) return { skipped: true, reason: 'discord-not-ready' };
    cycleRunning = true;
    let delivered = 0;
    let failed = 0;
    try {
      const payload = await api.claimMessages({ limit: batchSize, leaseSeconds });
      const events = Array.isArray(payload?.events) ? payload.events : [];
      for (const event of events) {
        try {
          if (event.destination === 'game-chat') {
            // Consume chat messages queued by an older automation build without posting them.
            await api.acknowledgeMessage(event.id);
            continue;
          }
          await deliverEvent(client, event);
          await api.acknowledgeMessage(event.id);
          delivered += 1;
        } catch (error) {
          failed += 1;
          await api.failMessage(event.id, error.message).catch(() => {});
        }
      }
      return { skipped: false, checked: events.length, delivered, failed };
    } finally {
      cycleRunning = false;
    }
  }

  function start() {
    if (timer) return timer;
    const interval = Math.max(5000, Number(pollIntervalMs) || 15000);
    pollOnce().catch((error) => console.warn('[herbybot-automation]', error.message));
    timer = setInterval(() => {
      pollOnce().catch((error) => console.warn('[herbybot-automation]', error.message));
    }, interval);
    timer.unref?.();
    return timer;
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return { start, stop, pollOnce };
}

module.exports = {
  destinationChannelId,
  deliverEvent,
  createHerbyBotAutomationBridge,
};

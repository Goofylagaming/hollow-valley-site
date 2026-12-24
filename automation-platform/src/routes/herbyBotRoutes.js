const express = require('express');
const { requireHerbyBotToken } = require('../middleware/herbyBotAuth');
const herbyBot = require('../services/herbyBotOutboxService');
const { getPublicStatus, getServerSnapshot, requestSummary } = require('../services/statusService');
const { buildStaffOverview, buildStaffActivityAnalytics } = require('../services/herbyBotStaffOverviewService');
const scheduler = require('../services/schedulerService');
const audit = require('../services/auditService');
const playerPresence = require('../services/playerPresenceService');
const discordEvents = require('../services/discordEventService');
const discordPosts = require('../services/discordPostService');
const progression = require('../services/progressionService');

const router = express.Router();
router.use(requireHerbyBotToken);
router.use(require('../services/discordBridgeHealthService').createRequestObserver());

router.get('/territory-wars/state', async (_req, res) => {
  const base = String(process.env.HOLLOW_VALLEY_SITE_URL || process.env.HOLLOW_VALLEY_API_BASE_URL || process.env.PUBLIC_SITE_URL || '').trim().replace(/\/$/, '');
  const token = String(process.env.TERRITORY_WARS_INTERNAL_TOKEN || '').trim();
  if (!base || !token) {
    return res.status(503).json({ error: 'Territory Wars website bridge is not configured.' });
  }
  try {
    const response = await fetch(`${base}/api/territory-wars/internal/state`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(response.status).json({ error: payload.error || 'Territory Wars state is unavailable.' });
    }
    return res.json(payload);
  } catch (error) {
    return res.status(503).json({ error: error.message || 'Territory Wars state is unavailable.' });
  }
});

router.post('/rewards/settle', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = require('../services/herbyBotRewards').settle(req.body?.payload,
      req.body?.signature, { economy:require('../services/economyStore'), progression });
    return res.json(result);
  } catch (error) {
    const status = {DISABLED:503, UNAUTHORIZED:403, INVALID:400, CONFLICT:409, NOT_LINKED:422}[error.message] || 503;
    return res.status(status).json({error:'Reward could not be settled', code:
      ['DISABLED','UNAUTHORIZED','INVALID','CONFLICT','NOT_LINKED'].includes(error.message) ? error.message : 'UNAVAILABLE'});
  }
});

// Disabled until the companion HerbyBot release has passed staging validation.
router.get('/player-view/:discordId/:view', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (process.env.HERBYBOT_PLAYER_VIEWS_ENABLED !== 'true') return res.sendStatus(404);
  try {
    const { playerView } = require('../services/herbyBotPlayerView');
    const result = await playerView(req.params.discordId, req.params.view, {
      progression,
      economy: require('../services/economyStore'),
      prime: require('../services/primeTrackerService'),
      quests: require('../services/questBoostService'),
      status: require('../services/statusService'),
    });
    return res.json(result);
  } catch (error) {
    const status = error.message === 'NOT_LINKED' ? 404 :
      ['INVALID_ID', 'INVALID_VIEW'].includes(error.message) ? 400 : 503;
    return res.status(status).json({ error: 'Player information unavailable. Check your account link or try later.' });
  }
});

router.get('/status', async (_req, res) => {
  try {
    const publicStatus = await getPublicStatus();
    res.json({
      ok: true,
      bridge: herbyBot.getState(),
      server: publicStatus.server,
      automation: {
        service: publicStatus.service,
        time: publicStatus.time,
        integrations: publicStatus.integrations,
        modules: publicStatus.modules,
      },
    });
  } catch (error) {
    res.status(503).json({ error: error.message || 'HerbyBot bridge status unavailable.' });
  }
});

router.get('/staff-overview', async (_req, res) => {
  try {
    const snapshot = await getServerSnapshot();
    res.json(buildStaffOverview(snapshot, {
      requests: requestSummary(),
      outbox: herbyBot.getState().outbox,
    }));
  } catch (error) {
    res.status(503).json({ error: error.message || 'HerbyBot staff overview unavailable.' });
  }
});

router.get('/activity', (_req, res) => {
  try {
    const hours = Math.max(1, Math.min(24 * 31, Number(_req.query.hours) || 24));
    const analytics = playerPresence.getPresenceAnalytics({ hours });
    res.json({ analytics: buildStaffActivityAnalytics(analytics) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to read HerbyBot player activity analytics.' });
  }
});

router.get('/progression/:discordId', (req, res) => {
  try {
    const profile = progression.getProfileByDiscord(req.params.discordId);
    if (!profile) {
      return res.status(404).json({
        error: 'Your Discord account is not linked to a Hollow Valley Steam account yet. Link Discord on the Hollow Valley website first.',
        code: 'PROGRESSION_ACCOUNT_NOT_LINKED',
      });
    }
    return res.json({ profile });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Unable to read Hollow Valley progression.' });
  }
});

router.get('/leaderboards/progression', (_req, res) => {
  try {
    return res.json({ players: progression.getLeaderboard({ limit: 25 }) });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Unable to read progression leaderboard.' });
  }
});

router.post('/events/sync', (req, res) => {
  try {
    const result = discordEvents.syncEvents({
      guildId: req.body?.guildId,
      events: req.body?.events,
      syncedAt: req.body?.syncedAt || new Date().toISOString(),
    });
    res.json({
      ok: true,
      guildId: result.guildId,
      eventCount: result.events.length,
      syncedAt: result.syncedAt,
      duplicate: result.duplicate,
    });
  } catch (error) {
    res.status(error.status===409?409:400).json({ error: error.message || 'Unable to sync Discord scheduled events.' });
  }
});

router.post('/posts/sync', (req, res) => {
  try {
    res.json({ ok: true, ...discordPosts.syncPosts(req.body || {}) });
  } catch (error) {
    res.status(error.status === 409 ? 409 : 400).json({ error: error.message || 'Unable to sync Discord posts.' });
  }
});

router.post('/commands/announcement', async (req, res) => {
  const message = String(req.body?.message || '');
  const nonce = String(req.body?.nonce || '').trim();
  try {
    if (!/^slash:[0-9]{8,32}$/.test(nonce)) throw new Error('A valid Discord interaction nonce is required');
    const event = await audit.run('herbybot', 'slash_announcement', {
      messageLength: message.trim().length,
    }, async () => herbyBot.queueAnnouncement(message, { nonce }),
    (value) => ({ outboxEventId: value.id, destination: value.destination }));
    res.status(202).json({ ok: true, event });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to queue HerbyBot announcement.' });
  }
});

router.post('/commands/schedule', async (req, res) => {
  const message = String(req.body?.message || '');
  const runAt = req.body?.runAt;
  const recurrence = req.body?.recurrence || 'none';
  const nonce = String(req.body?.nonce || '').trim();
  try {
    if (!/^[0-9]{8,32}$/.test(nonce)) throw new Error('A valid Discord interaction nonce is required');
    const job = await audit.run('scheduler', 'herbybot_slash_schedule', {
      messageLength: message.trim().length,
      runAt: runAt || null,
      recurrence,
    }, async () => scheduler.createDiscordAnnouncementJob({
      message,
      runAt,
      recurrence,
      jobId: `herbybot:${nonce}`,
    }), (value) => ({ jobId: value.id, status: value.status }));
    res.status(201).json({ ok: true, job });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to schedule HerbyBot announcement.' });
  }
});

router.post('/outbox/claim', (req, res) => {
  try {
    const events = herbyBot.claimMessages({
      limit: req.body?.limit,
      leaseSeconds: req.body?.leaseSeconds,
    });
    res.json({ events });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to claim HerbyBot messages.' });
  }
});

router.post('/outbox/:id/ack', (req, res) => {
  try {
    res.json({ ok: true, event: herbyBot.acknowledgeMessage(req.params.id) });
  } catch (error) {
    res.status(404).json({ error: error.message || 'HerbyBot outbox event not found.' });
  }
});

router.post('/outbox/:id/fail', (req, res) => {
  try {
    res.json({
      ok: true,
      event: herbyBot.failMessage(req.params.id, req.body?.error || 'HerbyBot delivery failed'),
    });
  } catch (error) {
    res.status(404).json({ error: error.message || 'HerbyBot outbox event not found.' });
  }
});

module.exports = router;

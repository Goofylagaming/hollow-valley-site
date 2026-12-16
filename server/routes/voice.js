'use strict';

const express = require('express');
const { requireAdmin } = require('../middleware/requireAuth');
const { assessVoice, explainVoice, maxSnapshotAgeMs, unitsPerMeter, voiceEnabled } = require('../services/voiceProximity');
const { mintLiveKitToken, probeLiveKit } = require('../services/voiceToken');
const crypto = require('node:crypto');
const defaultFeed = require('../services/voicePositionFeed');
const { applyPack } = require('../services/voicePackGains');

const STEAM_ID = /^\d{17}$/;

function expectedOrigin(req, env) {
  if (env.PUBLIC_SITE_URL) return new URL(env.PUBLIC_SITE_URL).origin;
  return `${req.protocol}://${req.get('host')}`;
}

function fail(res, status, code, error) {
  return res.status(status).json({ error, code });
}

const GATE_HTTP = {
  not_on_server: [403, 'NOT_ON_SERVER', 'You are not on the Hollow Valley server right now.'],
  stale_timestamp: [503, 'SNAPSHOT_STALE', 'Voice is offline.'],
  unavailable: [503, 'SNAPSHOT_UNAVAILABLE', 'Voice is offline.'],
  invalid_scale: [503, 'VOICE_SCALE', 'Voice is offline.'],
};

function feedTokenMatches(header, expected) {
  if (typeof expected !== 'string' || expected.length < 32) return false;
  const match = /^Bearer (.+)$/.exec(String(header || ''));
  if (!match) return false;
  const left = crypto.createHash('sha256').update(match[1]).digest();
  const right = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(left, right);
}

// Pack voice is looked up lazily so the router can be built without the database.
const defaultPack = {
  // Pack mates plus, during a Territory War, the rest of your zone lineup (war voice).
  mates: (steamId) => {
    const mates = require('../services/voicePack').mates(steamId);
    if (process.env.TERRITORY_WARS_ADMIN_TEST_ENABLED === '1' && process.env.TERRITORY_WARS_REDESIGN_ENABLED === '1') {
      try { for (const id of require('../services/territoryCompanion').warVoiceMates(steamId)) mates.add(id); } catch { /* war voice is optional */ }
    }
    return mates;
  },
  state: (steamId) => require('../services/voicePack').state(steamId),
  set: (steamId, on) => require('../services/voicePack').setOn(steamId, on),
};

function createVoiceRouter({ getState, mintToken, env, now, probe, feed, pack } = {}) {
  const router = express.Router();
  const positionFeed = feed || defaultFeed;
  const packStore = pack || defaultPack;
  const slowState = getState || (() => require('../services/serverStatus').getState());
  // Prefer the 1-second VPS feed while it is fresh; otherwise use the slower
  // automation snapshot exactly as before.
  const readState = () => positionFeed.freshState({ nowMs: nowMs(), maxAgeMs: positionFeed.feedMaxAgeMs(environment()) }) || slowState();
  const mint = mintToken || mintLiveKitToken;
  const probeLive = probe || probeLiveKit;
  const environment = () => env || process.env;
  const nowMs = () => (now ? now() : Date.now());

  function guard(req, res) {
    const currentEnv = environment();
    if (!voiceEnabled(currentEnv)) {
      fail(res, 404, 'VOICE_DISABLED', 'Voice is not enabled.');
      return null;
    }
    if (!req.user) {
      fail(res, 401, 'NOT_LOGGED_IN', 'Not logged in');
      return null;
    }
    const steamId = String(req.user.steam_id || '');
    if (!STEAM_ID.test(steamId)) {
      fail(res, 403, 'STEAM_REQUIRED', 'Voice requires a Steam sign-in. Discord-only accounts cannot join.');
      return null;
    }
    const scale = unitsPerMeter(currentEnv);
    if (scale == null) {
      fail(res, 503, 'VOICE_SCALE', 'Voice is offline.');
      return null;
    }
    const assessment = assessVoice(readState(), steamId, {
      nowMs: nowMs(),
      unitsPerMeter: scale,
      maxAgeMs: maxSnapshotAgeMs(currentEnv),
    });
    if (!assessment.ok) {
      const [status, code, error] = GATE_HTTP[assessment.reason] || [503, 'VOICE_OFFLINE', 'Voice is offline.'];
      fail(res, status, code, error);
      return null;
    }
    return { steamId, assessment, currentEnv };
  }

  router.post('/token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!voiceEnabled(environment())) {
      return fail(res, 404, 'VOICE_DISABLED', 'Voice is not enabled.');
    }
    let origin;
    try {
      origin = expectedOrigin(req, environment());
    } catch {
      return fail(res, 503, 'VOICE_OFFLINE', 'Voice is offline.');
    }
    if (!req.get('Origin') || req.get('Origin') !== origin) {
      return fail(res, 403, 'BAD_ORIGIN', 'Open voice from the Hollow Valley website.');
    }
    const allowed = guard(req, res);
    if (!allowed) return undefined;
    try {
      const issued = await mint({
        identity: allowed.steamId,
        // Voice is anonymous: other players never see a character name.
        name: 'Survivor',
        env: allowed.currentEnv,
        nowMs: nowMs(),
      });
      const secret = String(allowed.currentEnv.LIVEKIT_API_SECRET || '');
      if (!issued || issued.identity !== allowed.steamId || typeof issued.token !== 'string' || (secret && issued.token.includes(secret))) {
        return fail(res, 503, 'VOICE_OFFLINE', 'Voice is offline.');
      }
      return res.json({
        url: issued.url,
        token: issued.token,
        room: issued.room,
        identity: issued.identity,
        expiresAt: issued.expiresAt,
        positionsSlow: allowed.assessment.positionsSlow === true,
      });
    } catch {
      console.warn('[voice] token mint failed');
      return fail(res, 503, 'LIVEKIT_MINT_FAILED', 'Voice is offline.');
    }
  });

  router.get('/diagnosis', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const currentEnv = environment();
    if (!voiceEnabled(currentEnv)) {
      return res.json({ enabled: false, reason: 'disabled', livekit: { status: 'not_configured' } });
    }
    const steamId = String(req.user?.steam_id || '');
    const scale = unitsPerMeter(currentEnv);
    const limit = maxSnapshotAgeMs(currentEnv);
    const explanation = scale == null
      ? { ok: false, reason: 'invalid_scale', ageMs: null, maxSnapshotAgeMs: limit, slowAfterMs: 30000, positionsSlow: false, online: false, stale: false, hasError: false, serverFlag: 'absent', rconFlag: 'absent', characterCount: 0, steamIdCount: 0, positionedCount: 0, selfPositioned: false }
      : explainVoice(readState(), steamId, { nowMs: nowMs(), unitsPerMeter: scale, maxAgeMs: limit });
    let livekit = { status: 'not_configured' };
    try {
      livekit = await probeLive(currentEnv);
    } catch {
      livekit = { status: 'unreachable' };
    }
    const { status, urlOk, roomOk, keyPresent, secretPresent } = livekit;
    return res.json({
      enabled: true,
      steamFormatOk: STEAM_ID.test(steamId),
      reason: explanation.reason,
      ageMs: explanation.ageMs,
      maxSnapshotAgeMs: explanation.maxSnapshotAgeMs,
      slowAfterMs: explanation.slowAfterMs,
      positionsSlow: explanation.positionsSlow === true,
      online: explanation.online,
      stale: explanation.stale,
      hasError: explanation.hasError,
      serverFlag: explanation.serverFlag,
      rconFlag: explanation.rconFlag,
      characterCount: explanation.characterCount,
      steamIdCount: explanation.steamIdCount,
      positionedCount: explanation.positionedCount,
      selfPositioned: explanation.selfPositioned,
      livekit: {
        status: status || 'unreachable',
        urlOk: urlOk === true,
        roomOk: roomOk === true,
        keyPresent: keyPresent === true,
        secretPresent: secretPresent === true,
      },
    });
  });

  // Machine-to-machine: the VPS position feeder posts here about once a second.
  // Disabled (404) unless VOICE_FEED_TOKEN is a random secret of 32+ characters.
  router.post('/positions', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const currentEnv = environment();
    if (!voiceEnabled(currentEnv) || String(currentEnv.VOICE_FEED_TOKEN || '').length < 32) {
      return fail(res, 404, 'VOICE_DISABLED', 'Voice is not enabled.');
    }
    if (!feedTokenMatches(req.get('Authorization'), String(currentEnv.VOICE_FEED_TOKEN || ''))) {
      return fail(res, 401, 'BAD_FEED_TOKEN', 'Not authorised.');
    }
    const problem = positionFeed.ingest(req.body, { nowMs: nowMs() });
    if (problem) return fail(res, 400, problem, 'Invalid position sample.');
    return res.status(204).end();
  });

  router.get('/gains', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const allowed = guard(req, res);
    if (!allowed) return undefined;
    let packMates = new Set();
    try { packMates = packStore.mates(allowed.steamId); } catch { /* pack voice is optional */ }
    return res.json({
      positionsSlow: allowed.assessment.positionsSlow === true,
      gains: applyPack(allowed.assessment.gains, packMates).map((entry) => ({
        identity: entry.identity,
        gain: entry.gain,
        audible: entry.audible,
      })),
    });
  });

  // Pack voice switch (needs only a Steam sign-in, not being in game).
  router.get('/pack', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!voiceEnabled(environment())) return fail(res, 404, 'VOICE_DISABLED', 'Voice is not enabled.');
    const steamId = String(req.user?.steam_id || '');
    if (!STEAM_ID.test(steamId)) return fail(res, 401, 'NOT_LOGGED_IN', 'Sign in with Steam first.');
    return res.json(packStore.state(steamId));
  });
  router.post('/pack', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!voiceEnabled(environment())) return fail(res, 404, 'VOICE_DISABLED', 'Voice is not enabled.');
    const steamId = String(req.user?.steam_id || '');
    if (!STEAM_ID.test(steamId)) return fail(res, 401, 'NOT_LOGGED_IN', 'Sign in with Steam first.');
    if (typeof req.body?.enabled !== 'boolean') return fail(res, 400, 'BAD_REQUEST', 'Choose on or off.');
    packStore.set(steamId, req.body.enabled);
    return res.json(packStore.state(steamId));
  });

  return router;
}

module.exports = createVoiceRouter();
module.exports.createVoiceRouter = createVoiceRouter;

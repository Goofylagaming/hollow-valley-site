'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const teleport = require('../services/teleportService');

const router = express.Router();
// The website passes the requester's Steam ID from its signed-in session and
// only calls this after confirming the target is in the requester's group.
// Browsers never call this service directly.

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json(error?.payload || { error: error?.message || fallback });
}

router.get('/teleport/:steamId', requireWebsiteToken, (req, res) => {
  try {
    res.json(teleport.state(req.params.steamId, { supporterTier: req.query.supporterTier || null }));
  } catch (error) {
    sendError(res, error, 'Unable to read teleport state.');
  }
});

router.post('/teleport', requireWebsiteToken, async (req, res) => {
  try {
    const result = await teleport.request(req.body?.steamId, req.body?.targetSteamId, {
      groupId: req.body?.groupId ?? null,
      payWith: req.body?.payWith === 'points' ? 'points' : 'coins',
      supporterTier: req.body?.supporterTier || null,
    });
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Teleport failed.');
  }
});

module.exports = router;

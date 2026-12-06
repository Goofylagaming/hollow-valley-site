'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const selfSlay = require('../services/selfSlayService');

const router = express.Router();
// The website passes the Steam ID from its signed-in session and its own
// supporter check. Browsers never call this service directly.
function supporterFlag(value) {
  return value === true || value === 'true' || value === '1';
}

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json(error?.payload || { error: error?.message || fallback });
}

router.get('/self-slay/:steamId', requireWebsiteToken, (req, res) => {
  try {
    res.json(selfSlay.state(req.params.steamId, { supporter: supporterFlag(req.query.supporter) }));
  } catch (error) {
    sendError(res, error, 'Unable to read self-slay state.');
  }
});

router.post('/self-slay', requireWebsiteToken, async (req, res) => {
  try {
    const result = await selfSlay.request(req.body?.steamId, { supporter: supporterFlag(req.body?.supporter) });
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Self-slay failed.');
  }
});

module.exports = router;

'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const privateMessages = require('../services/privateMessageService');
const adminActions = require('../services/adminActionsService');

const router = express.Router();
// Staff tools for private in-game messages. The website only calls these for
// a signed-in admin, and only with that admin's own Steam ID, so a test can
// never message another player.

function steamFrom(req) {
  const steamId = String(req.body?.steamId || '');
  if (!/^\d{17}$/.test(steamId)) {
    const error = new Error('A 17-digit Steam ID is required.');
    error.status = 400;
    throw error;
  }
  return steamId;
}

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status
    : /not connected|offline/i.test(String(error?.message)) ? 409 : 502;
  return res.status(status).json({ error: error?.message || fallback });
}

router.get('/private-messages', requireWebsiteToken, (_req, res) => {
  try {
    res.json(privateMessages.staffState());
  } catch (error) {
    sendError(res, error, 'Unable to read private messages.');
  }
});

// Sends straight away (not queued), so staff see the result of one attempt.
router.post('/private-messages/test', requireWebsiteToken, async (req, res) => {
  try {
    const steamId = steamFrom(req);
    const style = ['auto', 'chat', 'notify'].includes(req.body?.style) ? req.body.style : 'auto';
    const text = privateMessages.cleanText(req.body?.text || 'Test message from Hollow Valley. Only you can see this.');
    const result = await adminActions.sendPrivateMessage({ steamId, text, style });
    res.json({ ok: true, style, result: result?.outcome?.message || 'sent' });
  } catch (error) {
    sendError(res, error, 'Test message failed.');
  }
});

router.post('/private-messages/probe', requireWebsiteToken, async (req, res) => {
  try {
    const steamId = steamFrom(req);
    const result = await adminActions.probePrivateMessages({ steamId });
    res.json({ ok: true, result: result?.outcome?.message || '' });
  } catch (error) {
    sendError(res, error, 'Probe failed.');
  }
});

module.exports = router;

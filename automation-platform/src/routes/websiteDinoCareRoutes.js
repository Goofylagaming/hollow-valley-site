'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const dinoCare = require('../services/dinoCareService');

const router = express.Router();
// The website passes the Steam ID from its signed-in session. Browsers never call this directly.

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json(error?.payload || { error: error?.message || fallback });
}

router.get('/dino-care/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json(dinoCare.state(req.params.steamId)); }
  catch (error) { sendError(res, error, 'Unable to read Dino Care state.'); }
});

router.post('/dino-care', requireWebsiteToken, async (req, res) => {
  try { res.json(await dinoCare.request(req.body?.steamId, req.body?.service)); }
  catch (error) { sendError(res, error, 'Dino Care failed.'); }
});

module.exports = router;

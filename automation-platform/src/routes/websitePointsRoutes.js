'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const points = require('../services/valleyPointsService');

const router = express.Router();
// The website passes the Steam ID from its signed-in session.

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json(error?.payload || { error: error?.message || fallback, code: error?.code });
}

router.get('/points/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json(points.state(req.params.steamId)); }
  catch (error) { sendError(res, error, 'Unable to read Valley Points.'); }
});

router.post('/points/convert', requireWebsiteToken, (req, res) => {
  try { res.json(points.convert(req.body?.steamId, req.body?.points, req.body?.idempotencyKey)); }
  catch (error) { sendError(res, error, 'Unable to convert points.'); }
});

router.post('/points/crate', requireWebsiteToken, (req, res) => {
  try { res.json(points.buyCrate(req.body?.steamId, req.body?.family, req.body?.idempotencyKey)); }
  catch (error) { sendError(res, error, 'Unable to buy that crate.'); }
});

router.post('/points/skin', requireWebsiteToken, (req, res) => {
  try { res.json(points.buySkin(req.body?.steamId, req.body?.presetId, req.body?.idempotencyKey)); }
  catch (error) { sendError(res, error, 'Unable to unlock that skin.'); }
});

module.exports = router;

'use strict';

const express = require('express');
const dinos = require('../services/discordDinoStorageService');

// Mounted inside herbyBotRoutes, after its bot token check.
const router = express.Router();

function sendError(res, error) {
  const status = Number.isInteger(error?.status) ? error.status :
    ['DINOSTORAGE_PENDING', 'DINO_SCRAP_PENDING'].includes(error?.code) ? 409 : 502;
  return res.status(status).json({ error: error?.message || 'Dino Storage is unavailable.', code: error?.code || null });
}

router.get('/dinos/:discordId', async (req, res) => {
  try { res.json(await dinos.overview(req.params.discordId)); } catch (error) { sendError(res, error); }
});

router.get('/dinos/:discordId/requests/:id', (req, res) => {
  try { res.json({ request: dinos.requestStatus(req.params.discordId, req.params.id) }); } catch (error) { sendError(res, error); }
});

router.post('/dinos/:discordId', async (req, res) => {
  try {
    const { action, slot, nonce } = req.body || {};
    res.status(202).json({ request: await dinos.act({ discordId: req.params.discordId, action, slot, nonce }) });
  } catch (error) { sendError(res, error); }
});

module.exports = router;

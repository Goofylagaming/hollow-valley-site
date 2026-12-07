'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const heat = require('../services/heatService');

const router = express.Router();
// Heat / Wanted board for the website. The response can include the position
// of a Wanted player's last kill; the website turns it into a rough region
// name and never passes coordinates to browsers.

router.get('/heat', requireWebsiteToken, (req, res) => {
  try {
    const viewer = String(req.query.viewer || '').trim();
    res.json(heat.board({ viewerSteamId: /^\d{17}$/.test(viewer) ? viewer : null }));
  } catch (error) {
    res.status(500).json({ error: error?.message || 'Unable to load the Wanted board.' });
  }
});

module.exports = router;

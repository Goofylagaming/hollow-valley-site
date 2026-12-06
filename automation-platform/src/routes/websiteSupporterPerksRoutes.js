'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const perks = require('../services/supporterPerksService');

const router = express.Router();

// What each supporter tier gets right now, for the website's Supporter page.
router.get('/supporter-perks', requireWebsiteToken, (_req, res) => {
  try {
    const summary = perks.summary(null);
    let dinoShop = null;
    try {
      const deals = require('../services/dinoShopDealsService');
      const cfg = deals.config();
      if (cfg.enabled) dinoShop = cfg.supporterPercent;
    } catch {}
    res.json({ ...summary, dinoShopDiscountPercent: dinoShop });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Unable to read supporter perks.' });
  }
});

module.exports = router;

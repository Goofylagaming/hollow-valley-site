'use strict';

// Roadmap 2 player extras the website reads from here: #33 item inventory
// and #49 skin rentals. Website-token only.
const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const audit = require('../services/auditService');

// Token checked per route, so other /api/website routers mounted after this one aren't affected.
const router = express.Router();

function send(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : error?.code === 'INSUFFICIENT_FUNDS' ? 402 : 400;
  res.status(status).json({ error: error?.message || fallback, code: error?.code || null });
}

router.get('/inventory/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json(require('../services/inventoryService').summary(req.params.steamId)); }
  catch (error) { send(res, error, 'Unable to read the inventory.'); }
});

router.get('/skin-rentals/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json(require('../services/skinRentalService').catalog(req.params.steamId)); }
  catch (error) { send(res, error, 'Unable to read skin rentals.'); }
});

router.post('/skin-rentals', requireWebsiteToken, async (req, res) => {
  try {
    const { steamId, skinId, requestId } = req.body || {};
    const result = await audit.run('skins', 'skin_rental', { steamId, skinId },
      async () => require('../services/skinRentalService').rent({ steamId, skinId, requestId }),
      (value) => ({ rentalId: value.rental?.id || null, duplicate: value.duplicate }));
    res.status(201).json(result);
  } catch (error) { send(res, error, 'Unable to rent that skin.'); }
});

module.exports = router;

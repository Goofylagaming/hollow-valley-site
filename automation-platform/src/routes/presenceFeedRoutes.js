const express = require('express');
const { requirePresenceFeedToken } = require('../middleware/presenceFeedAuth');
const playerPresence = require('../services/playerPresenceService');
const playerNotices = require('../services/playerNoticeService');

const router = express.Router();
router.use(requirePresenceFeedToken);

router.post('/notices', (req, res) => {
  try {
    return res.status(200).json(playerNotices.collect(req.body || {}));
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 400;
    return res.status(status).json({
      error: error.message || 'Presence notice request failed.',
      code: error.code || 'NOTICES_INVALID',
    });
  }
});

router.post('/snapshot', async (req, res) => {
  try {
    const result = await playerPresence.ingestExternalPresenceSnapshot(req.body || {});
    const status = result.duplicate ? 200 : result.stale ? 202 : 201;
    return res.status(status).json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'PRESENCE_SAMPLE_CONFLICT' ? 409 : 400;
    return res.status(status).json({
      error: error.message || 'Presence snapshot ingestion failed.',
      code: error.code || 'PRESENCE_SAMPLE_INVALID',
    });
  }
});

router.post('/server-fps', (req, res) => {
  try {
    const result = require('../services/serverFpsService').getDefaultStore().record(req.body || {});
    return res.status(result.stored ? 201 : 200).json(result);
  } catch (error) {
    return res.status(error.status === 400 ? 400 : 500).json({
      error: error.status === 400 ? error.message : 'Server FPS sample could not be stored.',
      code: error.code || 'SERVER_FPS_FAILED',
    });
  }
});

module.exports = router;

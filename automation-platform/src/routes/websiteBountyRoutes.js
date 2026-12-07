'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const bounties = require('../services/bountyService');

const router = express.Router();
// The website passes Steam IDs from its signed-in session and decides who is
// staff. Browsers never call this service directly.

function sendError(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json(error?.payload || { error: error?.message || fallback, code: error?.code });
}

function viewer(value) {
  const id = String(value || '').trim();
  return /^\d{17}$/.test(id) ? id : null;
}

router.get('/bounties', requireWebsiteToken, (req, res) => {
  try {
    const viewerSteamId = viewer(req.query.viewer);
    res.json({ state: bounties.state(viewerSteamId), ...bounties.board({ viewerSteamId }) });
  } catch (error) { sendError(res, error, 'Unable to list bounties.'); }
});

router.get('/bounties/targets', requireWebsiteToken, (req, res) => {
  try { res.json({ results: bounties.searchTargets(req.query.q) }); }
  catch (error) { sendError(res, error, 'Unable to search players.'); }
});

router.get('/bounties/staff', requireWebsiteToken, (_req, res) => {
  try { res.json({ state: bounties.state(), bounties: bounties.listForStaff() }); }
  catch (error) { sendError(res, error, 'Unable to list bounties.'); }
});

router.post('/bounties', requireWebsiteToken, (req, res) => {
  try {
    res.json(bounties.placeBounty({
      placerSteamId: req.body?.steamId,
      targetSteamId: req.body?.targetSteamId,
      amount: req.body?.amount,
      idempotencyKey: req.body?.idempotencyKey,
    }));
  } catch (error) { sendError(res, error, 'Unable to place the bounty.'); }
});

router.post('/bounties/staff', requireWebsiteToken, (req, res) => {
  try {
    res.json(bounties.staffBounty({
      staffSteamId: req.body?.steamId,
      targetSteamId: req.body?.targetSteamId,
      amount: req.body?.amount,
      note: req.body?.note,
      idempotencyKey: req.body?.idempotencyKey,
    }));
  } catch (error) { sendError(res, error, 'Unable to place the staff bounty.'); }
});

router.post('/bounties/:id/cancel', requireWebsiteToken, (req, res) => {
  try { res.json(bounties.cancelBounty({ bountyId: req.params.id, staffSteamId: req.body?.steamId })); }
  catch (error) { sendError(res, error, 'Unable to cancel the bounty.'); }
});

router.post('/bounties/groups', requireWebsiteToken, (req, res) => {
  try { res.json(bounties.syncGroups(req.body?.members)); }
  catch (error) { sendError(res, error, 'Unable to sync groups.'); }
});

module.exports = router;

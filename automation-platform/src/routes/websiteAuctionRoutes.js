'use strict';

const express = require('express');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const auctions = require('../services/auctionService');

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

router.get('/auctions', requireWebsiteToken, (req, res) => {
  try {
    const viewerSteamId = viewer(req.query.viewer);
    res.json({ state: auctions.state(viewerSteamId, { supporterTier: req.query.supporterTier || null }), auctions: auctions.listActive({ viewerSteamId }) });
  } catch (error) { sendError(res, error, 'Unable to list auctions.'); }
});

router.get('/auctions/mine/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json(auctions.listMine(req.params.steamId)); }
  catch (error) { sendError(res, error, 'Unable to list your auctions.'); }
});

router.get('/auctions/skins/:steamId', requireWebsiteToken, (req, res) => {
  try { res.json({ skins: auctions.listAuctionableSkins(req.params.steamId) }); }
  catch (error) { sendError(res, error, 'Unable to list your skins.'); }
});

router.get('/auctions/staff', requireWebsiteToken, (_req, res) => {
  try { res.json({ state: auctions.state(), auctions: auctions.listForStaff() }); }
  catch (error) { sendError(res, error, 'Unable to list auctions.'); }
});

router.get('/auctions/:id', requireWebsiteToken, (req, res) => {
  try { res.json(auctions.getAuction(req.params.id, { viewerSteamId: viewer(req.query.viewer) })); }
  catch (error) { sendError(res, error, 'Unable to read auction.'); }
});

router.post('/auctions', requireWebsiteToken, async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await auctions.createAuction({
      sellerSteamId: body.steamId,
      sellerName: typeof body.sellerName === 'string' ? body.sellerName.slice(0, 64) : null,
      itemType: body.itemType,
      slot: body.slot,
      presetId: body.presetId,
      startPrice: body.startPrice,
      buyNowPrice: body.buyNowPrice,
      reservePrice: body.reservePrice,
      idempotencyKey: body.idempotencyKey,
      staff: body.staff === true,
      supporterTier: body.supporterTier || null,
    }));
  } catch (error) { sendError(res, error, 'Unable to start the auction.'); }
});

router.post('/auctions/:id/bid', requireWebsiteToken, (req, res) => {
  try {
    res.json(auctions.placeBid({ bidderSteamId: req.body?.steamId, auctionId: req.params.id, amount: req.body?.amount }));
  } catch (error) { sendError(res, error, 'Unable to place that bid.'); }
});

router.post('/auctions/:id/cancel', requireWebsiteToken, async (req, res) => {
  try {
    res.json(await auctions.cancelAuction({
      sellerSteamId: req.body?.steamId,
      auctionId: req.params.id,
      staffOverride: req.body?.staffOverride === true,
    }));
  } catch (error) { sendError(res, error, 'Unable to cancel the auction.'); }
});

module.exports = router;

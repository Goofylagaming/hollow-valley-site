const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const snapshots = require('../services/readSnapshots');
const titles = require('../services/profileTitles');

const router = express.Router();

router.get('/titles', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!/^\d{17}$/.test(String(req.user?.steam_id || ''))) return res.status(400).json({ error: 'Link your Steam account first.' });
  try {
    const result = await automation.getProgression(req.user.steam_id);
    return res.json(titles.readTitles(req.user.steam_id, result));
  } catch (error) {
    return res.status(error.status === 400 ? 400 : 503).json({ error: 'Verified titles are temporarily unavailable. Please try again later.' });
  }
});

router.post('/titles', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.get('Origin') !== req.protocol + '://' + req.get('Host')) return res.status(403).json({ error: 'Use this website to choose a title.' });
  if (!req.is('application/json')) return res.status(415).json({ error: 'Send a JSON title choice.' });
  if (!/^\d{17}$/.test(String(req.user?.steam_id || ''))) return res.status(400).json({ error: 'Link your Steam account first.' });
  try {
    const result = await automation.getProgression(req.user.steam_id);
    const chosen = titles.chooseTitle(req.user.steam_id, req.body?.titleId, result);
    require('../services/discordTitleRoles').queueTitleSync(req.user.steam_id);
    return res.json(chosen);
  } catch (error) {
    return res.status(error.status === 400 ? 400 : 503).json({ error: error.status === 400 ? error.message : 'Your title was not changed. Verified progression is temporarily unavailable.' });
  }
});

function mapAutomationError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

router.get("/", requireAuth, async (req, res) => {
  if (!req.user?.steam_id) {
    return res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
  }

  try {
    if (req.user.discord_id) {
      try {
        await automation.linkProgressionIdentity({
          steamId: String(req.user.steam_id),
          discordId: String(req.user.discord_id),
          discordName: req.user.discord_username,
        });
      } catch (error) {
        console.warn("[progression] Discord identity sync failed:", error.message);
      }
    }
    const result = await automation.getProgression(String(req.user.steam_id));
    try { snapshots.save(`progression:${req.user.steam_id}`, result); } catch { console.warn('[progression] snapshot persistence failed'); }
    return res.json(result);
  } catch (error) {
    // Only transient availability failures may use this user's display snapshot.
    if (!error.status || [502, 503, 504].includes(error.status)) {
      try {
        const saved = snapshots.load(`progression:${req.user.steam_id}`, 24 * 60 * 60 * 1000);
        if (saved) return res.json({ ...saved.value, stale: true, capturedAt: saved.capturedAt });
      } catch { /* Preserve the original availability error. */ }
    }
    const mapped = mapAutomationError(error, "Could not read Hollow Valley progression.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;

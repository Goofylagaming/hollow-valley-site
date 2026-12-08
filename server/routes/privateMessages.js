const express = require("express");
const { requireAdmin } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");

// Staff-only tools for private in-game messages. A test or probe always uses
// the signed-in admin's own Steam ID, so it can never message another player.
const router = express.Router();

function mapAutomationError(error, fallback) {
  if (Number.isInteger(error?.status)) return { status: error.status, body: { error: error.message || fallback } };
  if (error?.code === "AUTOMATION_TIMEOUT") return { status: 504, body: { error: "The automation service did not respond in time." } };
  return { status: 502, body: { error: error?.message || fallback } };
}

function ownSteamId(req, res) {
  const steamId = String(req.user?.steam_id || "");
  if (!/^\d{17}$/.test(steamId)) {
    res.status(400).json({ error: "Link your Steam account before testing in-game messages." });
    return null;
  }
  return steamId;
}

router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

router.get("/", requireAdmin, async (_req, res) => {
  try { return res.json(await automation.privateMessages("state")); }
  catch (error) { const mapped = mapAutomationError(error, "Could not read private messages."); return res.status(mapped.status).json(mapped.body); }
});

router.post("/test", requireAdmin, async (req, res) => {
  const steamId = ownSteamId(req, res);
  if (!steamId) return undefined;
  const style = ["auto", "chat", "notify"].includes(req.body?.style) ? req.body.style : "auto";
  const text = String(req.body?.text || "").slice(0, 220);
  try { return res.json(await automation.privateMessages("test", { steamId, style, text })); }
  catch (error) { const mapped = mapAutomationError(error, "Test message failed."); return res.status(mapped.status).json(mapped.body); }
});

router.post("/probe", requireAdmin, async (req, res) => {
  const steamId = ownSteamId(req, res);
  if (!steamId) return undefined;
  try { return res.json(await automation.privateMessages("probe", { steamId })); }
  catch (error) { const mapped = mapAutomationError(error, "Probe failed."); return res.status(mapped.status).json(mapped.body); }
});

module.exports = router;

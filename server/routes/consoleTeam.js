"use strict";

// /api/console: the parts of the owner console that staff can also use
// (roadmap #36 bans and strikes, #37 staff team). Mounted behind
// consoleAccess.requireConsole() in index.js, so people without access get 404.
const express = require("express");
const access = require("../services/consoleAccess");
const bans = require("../services/playerBans");
const management = require("../services/serverManagement");

const router = express.Router();

function fail(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status === 500) console.error("[console-api] internal error:", error?.message);
  res.status(status).json({ error: status === 500 ? "Console request failed." : error.message });
}

// Writes need JSON, the console's header and a same-origin Origin, like the owner console.
function sameOriginWrite(req, res, next) {
  if (!req.is("application/json") || req.get("x-hv-console-action") !== "console-team-v1") {
    return res.status(403).json({ error: "Invalid console request headers." });
  }
  try {
    const origin = new URL(String(req.get("origin") || ""));
    if (origin.host !== String(req.get("host") || "") || origin.protocol !== req.protocol + ":") {
      return res.status(403).json({ error: "Cross-origin console actions are not permitted." });
    }
  } catch {
    return res.status(403).json({ error: "Origin header required." });
  }
  next();
}

function need(permission) {
  return (req, res, next) => (access.can(req.consoleAccess, permission)
    ? next()
    : res.status(403).json({ error: "Your console role does not include this." }));
}

function ownerOnly(req, res, next) {
  return req.consoleAccess?.owner ? next() : res.status(403).json({ error: "Only the owner can do this." });
}

function onlinePlayers() {
  try { return require("../services/serverStatus").getState().players || []; }
  catch { return []; }
}

// Kick straight away if the player is online; the background sweep retries.
function kickIfOnline(steamId) {
  try {
    return bans.enforce(onlinePlayers().filter((p) => String(p?.steamId ?? p?.SteamId ?? p?.PlayerID ?? p) === steamId),
      { queueKick: management.queueSystemKick }).length > 0;
  } catch { return false; }
}

router.get("/me", (req, res) => {
  const a = req.consoleAccess;
  res.json({
    steamId: a.steamId, owner: a.owner, role: a.role, permissions: a.permissions,
    staffEnabled: access.staffEnabled(), bansEnabled: bans.enabled(),
    permissionLabels: access.PERMISSIONS, actionPermissions: access.ACTION_PERMISSIONS,
  });
});

// ---------------------------------------------------------------- bans and strikes
router.get("/bans", need("players.view"), (_req, res) => {
  try { res.json({ enabled: bans.enabled(), config: bans.config(), bans: bans.listActiveBans() }); }
  catch (e) { fail(res, e); }
});
router.get("/bans/player/:steamId", need("players.view"), (req, res) => {
  try { res.json(bans.playerRecord(req.params.steamId)); }
  catch (e) { fail(res, e); }
});
router.post("/bans", sameOriginWrite, need("bans.manage"), (req, res) => {
  try {
    const ban = bans.ban({ ...req.body, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "ban", { target: ban.steamId, detail: { minutes: req.body?.minutes, reason: ban.reason } });
    res.status(201).json({ ban, kickQueued: kickIfOnline(ban.steamId) });
  } catch (e) { fail(res, e); }
});
router.post("/bans/:id/lift", sameOriginWrite, need("bans.manage"), (req, res) => {
  try {
    const ban = bans.unban({ banId: req.params.id, reason: req.body?.reason, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "unban", { target: ban.steamId, detail: ban.liftReason });
    res.json({ ban });
  } catch (e) { fail(res, e); }
});
router.post("/strikes", sameOriginWrite, need("strikes.manage"), (req, res) => {
  try {
    const result = bans.strike({ ...req.body, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "strike", { target: result.strike.steamId, detail: result.strike.reason });
    if (result.autoBan) access.audit(req.consoleAccess, "auto_ban", { target: result.autoBan.steamId, detail: result.autoBan.reason });
    res.status(201).json({ ...result, kickQueued: result.autoBan ? kickIfOnline(result.autoBan.steamId) : false });
  } catch (e) { fail(res, e); }
});
router.post("/strikes/:id/remove", sameOriginWrite, need("strikes.manage"), (req, res) => {
  try {
    const strike = bans.removeStrike({ strikeId: req.params.id, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "strike_removed", { target: strike.steamId });
    res.json({ strike });
  } catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- console jobs for staff
// Server state for staff views: the same summary the owner sees (logs are scrubbed).
router.get("/overview", (_req, res) => {
  try { res.json(management.ownerOverview()); }
  catch (e) { fail(res, e); }
});
router.post("/jobs", sameOriginWrite, (req, res) => {
  const action = String(req.body?.action || "");
  const permission = access.ACTION_PERMISSIONS[action];
  if (!permission) return res.status(400).json({ error: "Unsupported console action." });
  if (!access.can(req.consoleAccess, permission)) return res.status(403).json({ error: "Your console role does not include this." });
  try {
    const job = management.queueConsoleAction({
      action, params: req.body?.params, confirmation: req.body?.confirmation, ownerSteamId: req.consoleAccess.steamId,
    });
    access.audit(req.consoleAccess, "console_" + action, { target: job.params?.steamId || job.params?.anchorSteamId || null, detail: job.params });
    res.status(202).json({ job });
  } catch (e) { fail(res, e); }
});
router.get("/jobs/:id", (req, res) => {
  try { res.json({ job: management.getJob(req.params.id) }); }
  catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- streamers (#47)
router.get("/streamers", need("streamers.manage"), (_req, res) => {
  try { res.json({ config: require("../services/streamers").config(), streamers: require("../services/streamers").listAll() }); }
  catch (e) { fail(res, e); }
});
router.post("/streamers/:steamId/review", sameOriginWrite, need("streamers.manage"), (req, res) => {
  try {
    const decision = req.body?.decision === "approve" ? "approved" : req.body?.decision === "reject" ? "rejected" : null;
    const streamer = require("../services/streamers").review(req.params.steamId, decision, req.consoleAccess.steamId);
    access.audit(req.consoleAccess, "streamer_" + streamer.status, { target: streamer.steamId, detail: streamer.twitchLogin });
    res.json({ streamer });
  } catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- staff team
router.get("/staff", (req, res) => {
  res.json({
    enabled: access.staffEnabled(),
    staff: req.consoleAccess.owner ? access.listStaff() : [],
    roles: access.ROLES,
    duty: access.dutyBoard(),
  });
});
router.post("/staff", sameOriginWrite, ownerOnly, (req, res) => {
  try { res.status(201).json({ member: access.addStaff(req.consoleAccess, req.body || {}) }); }
  catch (e) { fail(res, e); }
});
router.post("/staff/:steamId/remove", sameOriginWrite, ownerOnly, (req, res) => {
  try { access.removeStaff(req.consoleAccess, req.params.steamId); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/duty", sameOriginWrite, (req, res) => {
  try { res.json(access.setDuty(req.consoleAccess, req.body?.on === true)); }
  catch (e) { fail(res, e); }
});
router.get("/audit", need("audit.view"), (req, res) => {
  try { res.json({ entries: access.auditLog({ limit: req.query.limit, actor: req.query.actor }) }); }
  catch (e) { fail(res, e); }
});

module.exports = router;

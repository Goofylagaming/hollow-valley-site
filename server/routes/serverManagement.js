"use strict";

const express = require("express");
const { timingSafeEqual } = require("node:crypto");
const management = require("../services/serverManagement");

// Owner endpoints MUST also be mounted behind requireFinanceOwner in index.js.
const ownerRouter = express.Router();
const agentRouter = express.Router();

function rejectError(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status === 500) console.error("[hv-management] internal error:", error?.message);
  res.status(status).json({ error: status === 500 ? "Management operation failed." : error.message });
}

function requireAgent(req, res, next) {
  res.set("Cache-Control", "no-store");
  if (!management.tokenConfigured()) return res.status(404).json({ error: "Not found" });
  const expected = Buffer.from(String(process.env.HV_MANAGEMENT_AGENT_TOKEN));
  const header = String(req.get("authorization") || "");
  const provided = /^Bearer ([^\s]+)$/.exec(header);
  const candidate = Buffer.from(provided?.[1] || "");
  if (candidate.length !== expected.length || !timingSafeEqual(expected, candidate)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}
function sameOriginOwnerWrite(req, res, next) {
  const expected = req.path === "/console" ? "console-v1" : "enable-start-v1";
  if (!req.is("application/json")
      || req.get("x-hv-owner-action") !== expected) {
    return res.status(403).json({ error: "Invalid management request headers." });
  }
  try {
    const origin = new URL(String(req.get("origin") || ""));
    if (origin.host !== String(req.get("host") || "")
        || origin.protocol !== req.protocol + ":") {
      return res.status(403).json({ error: "Cross-origin management actions are not permitted." });
    }
  } catch {
    return res.status(403).json({ error: "Origin header required." });
  }
  next();
}

ownerRouter.get("/", (_req, res) => {
  try { res.json(management.ownerOverview()); }
  catch (e) { rejectError(res, e); }
});
ownerRouter.post("/jobs", sameOriginOwnerWrite, (req, res) => {
  try {
    const job = management.queueAction({
      action: req.body?.action,
      target: req.body?.target,
      confirmation: req.body?.confirmation,
      ownerSteamId: req.user?.steam_id,
    });
    res.status(202).json({ job });
  } catch (e) { rejectError(res, e); }
});
ownerRouter.post("/console", sameOriginOwnerWrite, (req, res) => {
  try {
    const job = management.queueConsoleAction({
      action: req.body?.action,
      params: req.body?.params,
      confirmation: req.body?.confirmation,
      ownerSteamId: req.user?.steam_id,
    });
    // Owner actions go in the same staff action log as staff actions (#37).
    require("../services/consoleAccess").audit({ steamId: req.user?.steam_id, role: "owner" }, "console_" + job.action,
      { target: job.params?.steamId || job.params?.anchorSteamId || null, detail: job.params });
    res.status(202).json({ job });
  } catch (e) { rejectError(res, e); }
});
ownerRouter.get("/jobs/:id", (req, res) => {
  res.set("Cache-Control", "no-store");
  try { res.json({ job: management.getJob(req.params.id) }); }
  catch (e) { rejectError(res, e); }
});

agentRouter.use(requireAgent);

agentRouter.post("/status", (req, res) => {
  try {
    // Status is information, not an authority to execute arbitrary commands.
    if (JSON.stringify(req.body || {}).length > 20_000) {
      return res.status(413).json({ error: "Status payload too large." });
    }
    management.receiveHeartbeat(req.body);
    // Independent public worker observation only; never leases a management job.
    // Failure cannot interrupt the owner's existing heartbeat/control channel.
    try { require('../services/bridgeWorkerHealth').captureManagementObservation(req.body); }
    catch { console.warn('[component-status] worker observation could not be saved'); }
    res.json({ ok: true, at: new Date().toISOString() });
  } catch (e) { rejectError(res, e); }
});
// Side-effect-free preflight for the Windows cutover. Never claims a job,
// writes a heartbeat, changes player state, or exposes any secret value.
agentRouter.get("/probe", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, writesEnabled: management.writesEnabled() });
});

// New "!" chat lines the agent read from the game log (agent v0.8+).
agentRouter.post("/staff-chat", (req, res) => {
  try {
    if (JSON.stringify(req.body || {}).length > 40_000) {
      return res.status(413).json({ error: "Chat payload too large." });
    }
    const staffCommands = require("../services/staffGameCommands");
    const serverStatus = require("../services/serverStatus");
    const result = staffCommands.receiveChat(req.body?.lines, {
      queue: (action, params, actor) => {
        try { management.queueStaffJob(action, params, actor); }
        catch (e) { console.warn("[staff-game-commands] job not queued:", action, e?.message); }
      },
      getOnline: () => serverStatus.getState().players,
    });
    res.json({ ok: true, ...result });
  } catch (e) { rejectError(res, e); }
});

// Boss Rex appeared / died lines from EventAI pack 9.4 (agent v0.9.1+): Discord alert and rewards.
agentRouter.post("/boss-events", async (req, res) => {
  try {
    if (JSON.stringify(req.body || {}).length > 20_000) return res.status(413).json({ error: "Boss event payload too large." });
    const bossEvents = require("../services/bossEvents");
    const credit = (args) => require("../services/automationWebsiteClient").creditReward(args);
    const result = await bossEvents.receive(req.body?.events, { credit });
    const herd = await require("../services/herdEvents").receive(req.body?.events, {
      credit,
      feed: (payload) => require("../services/automationWebsiteClient").queueAdminConsoleAnnouncement(payload),
    });
    res.json({ ok: true, ...result, herd });
  } catch (e) { rejectError(res, e); }
});

agentRouter.get("/next", (_req, res) => {
  try {
    res.json({ job: management.leaseNextJob(), writesEnabled: management.writesEnabled() });
  } catch (e) { rejectError(res, e); }
});
agentRouter.post("/jobs/:id/result", (req, res) => {
  try {
    management.completeJob({
      id: req.params.id,
      leaseToken: req.body?.leaseToken,
      state: req.body?.state,
      message: req.body?.message,
    });
    res.json({ ok: true });
  } catch (e) { rejectError(res, e); }
});

module.exports = { ownerRouter, agentRouter };

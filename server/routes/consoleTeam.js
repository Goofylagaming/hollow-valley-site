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

// ------------------------------------------- Roadmap 2 community tools (#50-#59)
const liveFeed = () => require("./liveFeed");
const loot = () => require("../services/lootDrops");
const skinContests = () => require("../services/skinContests");
const creatorCodes = () => require("../services/creatorCodes");
const applications = () => require("../services/staffApplications");
const dinoGuides = () => require("../services/dinoGuides");
const queueSkip = () => require("../services/supporterQueueSkip");

router.get("/community", (req, res) => {
  const a = req.consoleAccess;
  res.json({
    webChat: access.can(a, "chat.moderate") ? { enabled: liveFeed().chatEnabled(), messages: require("../db").db
      .prepare("SELECT id, steam_id, name, message, at_ms, hidden_at_ms FROM web_chat_messages ORDER BY at_ms DESC LIMIT 100").all()
      .map((m) => ({ id: m.id, steamId: m.steam_id, name: m.name, message: m.message, at: new Date(m.at_ms).toISOString(), hidden: Boolean(m.hidden_at_ms) })) } : null,
    loot: access.can(a, "events.loot") ? { config: loot().config(), ...loot().list() } : null,
    contests: access.can(a, "contests.manage") ? skinContests().staffList() : null,
    codes: access.can(a, "codes.manage") ? creatorCodes().staffList() : null,
    applications: access.can(a, "applications.review") ? { enabled: applications().enabled(), list: applications().list({ status: req.query.applications || "pending" }) } : null,
    guides: access.can(a, "guides.edit") ? { enabled: dinoGuides().enabled(), fields: dinoGuides().FIELDS, species: dinoGuides().staffList() } : null,
    queueSkip: access.can(a, "settings.edit") ? queueSkip().status() : null,
  });
});
router.post("/webchat/:id/hide", sameOriginWrite, need("chat.moderate"), (req, res) => {
  try {
    const row = liveFeed().hide(req.params.id, req.consoleAccess.steamId);
    access.audit(req.consoleAccess, "webchat_hide", { target: row.steam_id, detail: row.message.slice(0, 200) });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
router.post("/loot", sameOriginWrite, need("events.loot"), (req, res) => {
  try {
    const b = req.body || {};
    const drop = loot().place({ region: b.region || null, lat: b.lat ?? null, long: b.long ?? null, coins: b.coins ?? null, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "loot_place", { detail: { region: drop.region, coords: drop.coords, coins: drop.coins } });
    res.status(201).json({ drop });
  } catch (e) { fail(res, e); }
});
router.post("/loot/:id/cancel", sameOriginWrite, need("events.loot"), (req, res) => {
  try { loot().cancel(req.params.id); access.audit(req.consoleAccess, "loot_cancel", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/contests", sameOriginWrite, need("contests.manage"), (req, res) => {
  try {
    const { title, theme, species, prizes, entryDays, votingDays } = req.body || {};
    const contest = skinContests().create({ title, theme, species, prizes, entryDays, votingDays, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "contest_create", { detail: { id: contest.id, title: contest.title, prizes: contest.prizes } });
    res.status(201).json({ contest });
  } catch (e) { fail(res, e); }
});
router.post("/contests/:id/cancel", sameOriginWrite, need("contests.manage"), (req, res) => {
  try { skinContests().cancel(req.params.id); access.audit(req.consoleAccess, "contest_cancel", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/contests/entries/:id/review", sameOriginWrite, need("contests.manage"), (req, res) => {
  try {
    const entry = skinContests().review(req.params.id, String(req.body?.decision || ""), req.consoleAccess.steamId);
    access.audit(req.consoleAccess, "contest_entry_" + entry.status, { target: entry.steamId, detail: entry.name });
    res.json({ entry });
  } catch (e) { fail(res, e); }
});
router.post("/codes", sameOriginWrite, need("codes.manage"), (req, res) => {
  try {
    const { code, creator, amount, maxUses, days } = req.body || {};
    const made = creatorCodes().create({ code, creator, amount, maxUses, days, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "creator_code_create", { detail: made });
    res.status(201).json({ code: made });
  } catch (e) { fail(res, e); }
});
router.post("/codes/:id/stop", sameOriginWrite, need("codes.manage"), (req, res) => {
  try { creatorCodes().stop(req.params.id); access.audit(req.consoleAccess, "creator_code_stop", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/applications/:id/decide", sameOriginWrite, need("applications.review"), (req, res) => {
  try {
    const app = applications().decide(req.params.id, String(req.body?.decision || ""), req.consoleAccess.steamId, req.body?.note);
    access.audit(req.consoleAccess, "application_" + app.status, { target: app.steamId, detail: app.reviewNote });
    res.json({ application: app });
  } catch (e) { fail(res, e); }
});
router.post("/guides/:species", sameOriginWrite, need("guides.edit"), (req, res) => {
  try {
    const guide = dinoGuides().save(req.params.species, req.body?.content, req.body?.publish === true, req.consoleAccess.steamId);
    access.audit(req.consoleAccess, req.body?.publish === true ? "guide_publish" : "guide_save", { detail: req.params.species });
    res.json({ guide });
  } catch (e) { fail(res, e); }
});
router.post("/queue-skip/sync", sameOriginWrite, need("settings.edit"), (req, res) => {
  try {
    const result = queueSkip().sync({ queue: management.queueConsoleAction, force: true });
    access.audit(req.consoleAccess, "queue_skip_sync", { detail: { count: result.count ?? null } });
    res.json(result);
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

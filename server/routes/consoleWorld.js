"use strict";

// /api/console/world: staff tools for the Roadmap 2 world rules and the full
// settings editor. Mounted behind consoleAccess.requireConsole().
//   world.rules  -> saved spawn/arena points, zones, species caps, Arena
//                   Nights, seasons
//   world.review -> AFK kicks, cheat flags, zone flags, damage log, invites
//   settings.all -> every Game.ini line (#40)
const express = require("express");
const access = require("../services/consoleAccess");

const router = express.Router();

function fail(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status === 500) console.error("[console-world] internal error:", error?.message);
  res.status(status).json({ error: status === 500 ? "Console request failed." : error.message });
}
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
const svc = {
  world: () => require("../services/worldWatch"),
  zones: () => require("../services/zones"),
  caps: () => require("../services/speciesCaps"),
  arena: () => require("../services/arenaNights"),
  seasons: () => require("../services/seasons"),
  afk: () => require("../services/afkCheats"),
  damage: () => require("../services/damageLog"),
  invites: () => require("../services/inviteRewards"),
  spawn: () => require("../services/spawnChoice"),
  prime: () => require("../services/primeGoals"),
  ladder: () => require("../services/dinoLadder"),
  ini: () => require("../services/gameIniEditor"),
};
const characters = () => {
  try { return require("../services/serverStatus").getState().characters || []; } catch { return []; }
};

router.get("/", (req, res) => {
  const a = req.consoleAccess;
  const rules = access.can(a, "world.rules");
  const review = access.can(a, "world.review");
  try {
    res.json({
      switches: {
        afk: svc.afk().config().afk, cheats: svc.afk().config().cheats, damageLog: svc.damage().config().enabled,
        zones: svc.zones().config().enabled, caps: svc.caps().config().enabled, capsEnforce: svc.caps().config().enforce,
        spawn: svc.spawn().config().enabled, prime: svc.prime().config().enabled, arena: svc.arena().enabled(),
        seasons: svc.seasons().enabled(), invites: svc.invites().config().enabled, settingsEditor: svc.ini().enabled(),
      },
      rules: rules ? {
        points: svc.world().listPoints(null, { staff: true }),
        zones: svc.zones().list(),
        caps: svc.caps().caps(), capBoard: svc.caps().board(),
        arena: { ...svc.arena().state(null), settings: svc.arena().settings() },
        seasons: { profiles: svc.seasons().profiles(), forecast: svc.seasons().forecast() },
        prime: svc.prime().config(),
        ladder: { ...svc.ladder().state(null), settings: svc.ladder().settings(), ...svc.ladder().staffList() },
      } : null,
      review: review ? {
        cheatFlags: svc.afk().listFlags({ status: req.query.flags === "all" ? "all" : "open" }),
        afkKicks: svc.afk().recentKicks(),
        zoneFlags: svc.zones().listFlags({ open: req.query.flags !== "all" }),
        overCap: svc.caps().overCapList(),
        invites: svc.invites().staffList(),
      } : null,
    });
  } catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- world.rules
router.post("/points", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const point = svc.world().savePointHere({ kind: req.body?.kind, name: req.body?.name, staffSteamId: req.consoleAccess.steamId, characters: characters() });
    access.audit(req.consoleAccess, "world_point_save", { detail: { kind: point.kind, name: point.name, coords: point.coords } });
    res.status(201).json({ point });
  } catch (e) { fail(res, e); }
});
router.post("/points/:id/remove", sameOriginWrite, need("world.rules"), (req, res) => {
  try { svc.world().removePoint(req.params.id); access.audit(req.consoleAccess, "world_point_remove", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/zones", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const b = req.body || {};
    const zone = svc.zones().save({ id: b.id || null, name: b.name, kind: b.kind, lat: b.lat, long: b.long, radiusM: b.radiusM, campMinutes: b.campMinutes ?? null, rules: b.rules, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "zone_save", { detail: { name: zone.name, kind: zone.kind, coords: zone.coords, radiusM: zone.radiusM } });
    res.status(201).json({ zone });
  } catch (e) { fail(res, e); }
});
router.post("/zones/:id/remove", sameOriginWrite, need("world.rules"), (req, res) => {
  try { svc.zones().remove(req.params.id); access.audit(req.consoleAccess, "zone_remove", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/caps", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const cap = svc.caps().setCap(req.body?.species, req.body?.cap ?? null, req.consoleAccess.steamId);
    access.audit(req.consoleAccess, "species_cap", { detail: { species: req.body?.species, cap: cap?.cap ?? null } });
    res.json({ caps: svc.caps().caps() });
  } catch (e) { fail(res, e); }
});
router.post("/ladder/mode", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const ladder = svc.ladder();
    const result = ladder.setMode(req.body?.mode);
    if (result.changed) {
      access.audit(req.consoleAccess, "ladder_mode", { detail: result.mode });
      svc.world().createActions().announce(ladder.MODE_MESSAGES[result.mode]);
    }
    res.json(result);
  } catch (e) { fail(res, e); }
});
router.post("/ladder/settings", sameOriginWrite, need("world.rules"), (req, res) => {
  try { const s = svc.ladder().saveSettings(req.body || {}); access.audit(req.consoleAccess, "ladder_settings", { detail: s }); res.json({ settings: s }); }
  catch (e) { fail(res, e); }
});
router.post("/ladder/species", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const tiers = svc.ladder().setTier(req.body?.species, req.body?.tier);
    access.audit(req.consoleAccess, "ladder_species", { detail: { species: req.body?.species, tier: req.body?.tier } });
    res.json({ tiers });
  } catch (e) { fail(res, e); }
});
router.post("/ladder/player", sameOriginWrite, need("world.rules"), (req, res) => {
  try {
    const player = svc.ladder().setPlayerTier(req.body?.steamId, req.body?.tier);
    access.audit(req.consoleAccess, "ladder_player", { detail: player });
    res.json({ player });
  } catch (e) { fail(res, e); }
});
router.post("/arena/settings", sameOriginWrite, need("world.rules"), (req, res) => {
  try { const s = svc.arena().saveSettings(req.body || {}); access.audit(req.consoleAccess, "arena_settings", { detail: s }); res.json({ settings: s }); }
  catch (e) { fail(res, e); }
});
router.post("/arena/cancel", sameOriginWrite, need("world.rules"), (req, res) => {
  try { svc.arena().cancelNext(req.body?.note); access.audit(req.consoleAccess, "arena_cancel", { detail: req.body?.note || null }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/arena/retry-payouts", sameOriginWrite, need("world.rules"), async (req, res) => {
  try { await svc.arena().retryPayouts(svc.world().createActions().credit); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/seasons/:id", sameOriginWrite, need("world.rules"), (req, res) => {
  try { const profiles = svc.seasons().saveProfile(req.params.id, req.body || {}); access.audit(req.consoleAccess, "season_edit", { detail: req.params.id }); res.json({ profiles }); }
  catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- world.review
router.post("/cheat-flags/:id/review", sameOriginWrite, need("world.review"), (req, res) => {
  try { svc.afk().reviewFlag(req.params.id, req.consoleAccess.steamId, req.body?.note); access.audit(req.consoleAccess, "cheat_flag_review", { detail: req.params.id }); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.post("/zone-flags/:id/review", sameOriginWrite, need("world.review"), (req, res) => {
  try { svc.zones().reviewFlag(req.params.id, req.consoleAccess.steamId); res.json({ ok: true }); }
  catch (e) { fail(res, e); }
});
router.get("/damage", need("world.review"), (req, res) => {
  try {
    res.json({ enabled: svc.damage().config().enabled, hits: svc.damage().search({ steamId: req.query.steamId || null, from: req.query.from || null, to: req.query.to || null }) });
  } catch (e) { fail(res, e); }
});

// ---------------------------------------------------------------- settings.all (#40)
router.get("/settings", need("settings.all"), (_req, res) => {
  try { res.json({ enabled: svc.ini().enabled(), ...svc.ini().current(), history: svc.ini().history() }); }
  catch (e) { fail(res, e); }
});
router.post("/settings/preview", sameOriginWrite, need("settings.all"), (req, res) => {
  try { res.json({ diff: svc.ini().diff(req.body?.changes) }); }
  catch (e) { fail(res, e); }
});
router.post("/settings/save", sameOriginWrite, need("settings.all"), (req, res) => {
  if (!svc.ini().enabled()) return res.status(404).json({ error: "The settings editor is switched off (SETTINGS_EDITOR_ENABLED=1)." });
  try {
    const result = svc.ini().save({ changes: req.body?.changes, expectHash: req.body?.expectHash, confirmation: req.body?.confirmation, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "game_ini_edit", { detail: result.diff });
    res.status(202).json(result);
  } catch (e) { fail(res, e); }
});
router.post("/settings/undo", sameOriginWrite, need("settings.all"), (req, res) => {
  if (!svc.ini().enabled()) return res.status(404).json({ error: "The settings editor is switched off (SETTINGS_EDITOR_ENABLED=1)." });
  try {
    const result = svc.ini().undo({ jobId: req.body?.jobId, confirmation: req.body?.confirmation, by: req.consoleAccess.steamId });
    access.audit(req.consoleAccess, "game_ini_undo", { detail: result.backup });
    res.status(202).json(result);
  } catch (e) { fail(res, e); }
});

module.exports = router;

"use strict";

// Player APIs for the rest of Roadmap 2: #33 inventory, #49 skin rentals,
// #48 invites, and /api/world for #35 spawn choice, #42 species caps, #43
// zones, #44 seasons, #45 Prime goals and #46 Arena Nights. Each feature has
// its own switch; while off its part of the response says enabled: false.
const express = require("express");
const { randomUUID } = require("node:crypto");
const { requireAuth } = require("../middleware/requireAuth");

function fail(res, error, fallback) {
  const status = Number.isInteger(error?.status) ? error.status : 502;
  if (status >= 500) console.warn("[roadmap2-extras]", error?.message);
  res.status(status).json({ error: status >= 500 && !error?.status ? fallback : error?.message || fallback });
}
const steamOf = (req) => (/^\d{17}$/.test(String(req.user?.steam_id || "")) ? String(req.user.steam_id) : null);

function createRouter({ client = require("../services/automationWebsiteClient"), env = process.env } = {}) {
  const router = express.Router();
  const world = () => require("../services/worldWatch");

  // ------------------------------------------------------------ #33 inventory
  router.get("/inventory", requireAuth, async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (env.INVENTORY_ENABLED !== "1") return res.json({ enabled: false });
    const steamId = steamOf(req);
    if (!steamId) return res.json({ enabled: true, steamLinked: false });
    const [items, dinos, bodyDrop, membership] = await Promise.allSettled([
      client.getInventory(steamId), client.listStoredDinos(steamId), client.getBodyDropCooldown(steamId), client.getMembershipStorage(steamId),
    ]);
    const val = (r) => (r.status === "fulfilled" ? r.value : null);
    const dinoList = Array.isArray(val(dinos)?.dinos) ? val(dinos).dinos : [];
    res.json({
      enabled: true, steamLinked: true,
      items: val(items),
      dinoStorage: dinos.status === "fulfilled" ? {
        slots: dinoList.map((d) => ({ slot: d.slot, species: d.species || d.speciesName || null, growth: d.growth ?? null, isPrime: d.isPrime === true })),
        capacity: val(membership)?.limit ?? null,
      } : null,
      bodyDrop: val(bodyDrop),
      unavailable: [items, dinos, bodyDrop].some((r) => r.status === "rejected"),
    });
  });

  // ------------------------------------------------------------ #49 skin rentals
  router.get("/skin-rentals", requireAuth, async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const steamId = steamOf(req);
    if (!steamId) return res.json({ enabled: env.SKIN_RENTALS_ENABLED === "1", steamLinked: false, skins: [], rentals: [] });
    try { res.json({ ...(await client.getSkinRentals(steamId)), steamLinked: true }); }
    catch (error) { fail(res, error, "Could not read skin rentals."); }
  });
  router.post("/skin-rentals", requireAuth, async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const steamId = steamOf(req);
    if (!steamId) return res.status(400).json({ error: "Link your Steam account first." });
    if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm the Valley Coin charge first." });
    const requestId = /^[A-Za-z0-9_-]{8,80}$/.test(String(req.body?.requestId || "")) ? String(req.body.requestId) : randomUUID();
    try { res.status(201).json(await client.rentSkin({ steamId, skinId: req.body?.skinId, requestId })); }
    catch (error) { fail(res, error, "Could not rent that skin."); }
  });

  // ------------------------------------------------------------ #48 invites
  const invites = () => require("../services/inviteRewards");
  router.get("/invites", requireAuth, (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try { res.json(invites().state(req.user, { env })); } catch (error) { fail(res, error, "Could not read invites."); }
  });
  router.get("/invites/landing/:code", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(invites().landing(req.params.code, { env }));
  });
  router.post("/invites/claim", requireAuth, (req, res) => {
    try { res.json(invites().claim(req.user, req.body?.code, { env })); } catch (error) { fail(res, error, "Could not accept the invite."); }
  });

  // ------------------------------------------------------------ /api/world
  router.get("/world", (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const steamId = steamOf(req);
    try {
      const status = require("../services/serverStatus").getState();
      const me = steamId ? (status.characters || []).find((c) => String(c.steamId) === steamId) : null;
      const zones = require("../services/zones");
      const caps = require("../services/speciesCaps");
      res.json({
        signedIn: Boolean(req.user), steamLinked: Boolean(steamId),
        seasons: require("../services/seasons").forecast(Date.now(), 5, { env }),
        zones: { enabled: zones.config(env).enabled, list: zones.config(env).enabled ? zones.list() : [] },
        caps: { enabled: caps.config(env).enabled, enforce: caps.config(env).enforce, board: caps.config(env).enabled ? caps.board(steamId) : [] },
        ladder: require("../services/dinoLadder").state(steamId),
        arena: require("../services/arenaNights").state(steamId, { env }),
        spawn: require("../services/spawnChoice").state(steamId, { env }),
        prime: require("../services/primeGoals").state(steamId, { env, isPrime: me?.isPrime === true }),
      });
    } catch (error) { fail(res, error, "Could not read the world rules."); }
  });
  router.post("/world/caps/queue", requireAuth, (req, res) => {
    try {
      if (req.body?.leave === true) { require("../services/speciesCaps").leave(steamOf(req) || ""); return res.json({ ok: true }); }
      res.json(require("../services/speciesCaps").join(req.body?.species, req.user, { env }));
    } catch (error) { fail(res, error, "Could not join the queue."); }
  });
  router.get("/world/ladder", (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try { res.json(require("../services/dinoLadder").state(steamOf(req))); } catch (error) { fail(res, error, "Could not read the dino ladder."); }
  });
  router.post("/world/ladder", requireAuth, (req, res) => {
    const ladder = require("../services/dinoLadder");
    try {
      if (req.body?.leave === true) ladder.leave(steamOf(req) || ""); else ladder.join(req.user);
      res.json(ladder.state(steamOf(req)));
    } catch (error) { fail(res, error, "Could not change your ladder choice."); }
  });
  router.post("/world/spawn", requireAuth, (req, res) => {
    try { res.json(require("../services/spawnChoice").choose(steamOf(req), req.body?.pointId || null, { env })); }
    catch (error) { fail(res, error, "Could not save your spawn choice."); }
  });
  router.post("/world/arena", requireAuth, (req, res) => {
    try { res.json(require("../services/arenaNights").signUp(req.user, { env, leave: req.body?.leave === true })); }
    catch (error) { fail(res, error, "Could not change your Arena Night sign-up."); }
  });
  // Saved points are public data (names and map spots only, no game heights).
  router.get("/world/points", (_req, res) => res.json({ points: world().listPoints() }));

  return router;
}

module.exports = { createRouter };

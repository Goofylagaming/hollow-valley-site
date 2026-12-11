const express = require("express");
const { requireAdmin } = require("../middleware/requireAuth");
const automation = require("../services/automationWebsiteClient");
const dinoRequestAdmin = require("../services/dinoStorageRequestAdminClient");
const { db } = require("../db");
const { buildLivePlayersView, loadWebsiteAccounts } = require("../services/livePlayersView");
const playableSpecies = require("../data/species.json").filter((item) => item.releasedInEvrima !== false);
const speciesIndex = new Map(playableSpecies.map((item) => [String(item.id), item]));

const { validateSchedule } = require('../../automation-platform/src/services/eventSchedule');
// Keep event eligibility separate from shop/storage eligibility.
if (!speciesIndex.has('kentrosaurus')) {
  const kentro = { id: 'kentrosaurus', name: 'Kentrosaurus' };
  playableSpecies.push(kentro);
  speciesIndex.set(kentro.id, kentro);
}
const router = express.Router();

function mapAutomationError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return { status: error.status, body: { error: error.message || fallback } };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return { status: 504, body: { error: "The automation service did not respond in time." } };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

router.use(requireAdmin);
router.use('/achievement-reviews',require('./achievementReview'));

router.get('/chat', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await automation.getAdminChat());
  } catch (error) {
    const mapped = mapAutomationError(error, 'Could not load game chat.');
    res.status(mapped.status).json(mapped.body);
  }
});

function validateSteamId(value) {
  const steamId = String(value || "").trim();
  if (!/^\d{17}$/.test(steamId)) {
    const error = new Error("A valid 17-digit Steam ID is required.");
    error.status = 400;
    throw error;
  }
  return steamId;
}

function snapshotSteamId(entry) {
  return String(entry?.steamId ?? entry?.SteamId ?? entry?.PlayerID ?? entry?.playerId ?? "").trim();
}

function normalizeConnectedPlayers(snapshot) {
  if (!snapshot?.online) return [];
  const bySteam = new Map();

  for (const entry of Array.isArray(snapshot?.players) ? snapshot.players : []) {
    const steamId = snapshotSteamId(entry);
    if (!/^\d{17}$/.test(steamId)) continue;
    bySteam.set(steamId, {
      steamId,
      name: entry?.name || entry?.Name || "Unknown player",
      species: null,
      growth: null,
      isPrime: false,
    });
  }

  for (const entry of Array.isArray(snapshot?.characters) ? snapshot.characters : []) {
    const steamId = snapshotSteamId(entry);
    if (!/^\d{17}$/.test(steamId)) continue;
    const existing = bySteam.get(steamId) || {
      steamId,
      name: "Unknown player",
      species: null,
      growth: null,
      isPrime: false,
    };
    const rawGrowth = Number(entry?.growth ?? entry?.Growth);
    bySteam.set(steamId, {
      ...existing,
      name: entry?.name || entry?.Name || existing.name,
      species: entry?.species || entry?.Class || entry?.class || existing.species,
      growth: Number.isFinite(rawGrowth) ? rawGrowth : null,
      isPrime: entry?.isPrime === true || entry?.PrimeElder === true ||
        String(entry?.PrimeElder || "").toLowerCase() === "true",
    });
  }

  return [...bySteam.values()].sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || "")) || a.steamId.localeCompare(b.steamId)
  );
}

router.get("/", async (req, res) => {
  try {
    const [status, readiness, backups, health, requests, audit, presence] = await Promise.all([
      automation.getAdminOperationsStatus({ force: req.query.force === "1" }),
      automation.getAdminMigrationReadiness(),
      automation.getAdminBackupState(),
      automation.getAdminServerHealth({ hours: Number(req.query.hours) || 24 }),
      automation.getAdminRequests({ limit: 25 }),
      automation.getAdminAudit({ limit: 25 }),
      automation.getAdminPresence({ limit: 25, activeOnly: true }),
    ]);
    return res.json({ status, readiness, backups, health, requests, audit, presence });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load automation operations status.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/slay-audit", async (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const result = await automation.getAdminAudit({ category: "game_admin", action: "slay_player", limit: 100 });
    return res.json({ audit: Array.isArray(result?.audit) ? result.audit : [] });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load Slay audit history.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/players", async (_req, res) => {
  try {
    const snapshot = await automation.getServerSnapshot();
    return res.json({
      serverOnline: Boolean(snapshot?.online),
      checkedAt: snapshot?.checkedAt || snapshot?.lastChecked || null,
      players: normalizeConnectedPlayers(snapshot),
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load connected players.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/live-players", async (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  let snapshot;
  try {
    snapshot = await automation.getServerSnapshot();
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load live players.");
    return res.status(mapped.status).json(mapped.body);
  }

  let sessions = [];
  let presenceAvailable = true;
  let presenceEnabled = true;
  try {
    const presence = await automation.getAdminPresence({ limit: 200, activeOnly: true });
    if (presence?.summary && presence.summary.enabled === false) {
      presenceEnabled = false;
    } else {
      sessions = Array.isArray(presence?.sessions) ? presence.sessions : [];
    }
  } catch {
    presenceAvailable = false;
    presenceEnabled = false;
  }

  const steamIds = [];
  const seen = new Set();
  for (const entry of [
    ...(Array.isArray(snapshot?.players) ? snapshot.players : []),
    ...(Array.isArray(snapshot?.characters) ? snapshot.characters : []),
  ]) {
    const steamId = snapshotSteamId(entry);
    if (!/^\d{17}$/.test(steamId) || seen.has(steamId)) continue;
    seen.add(steamId);
    steamIds.push(steamId);
  }

  let accounts = [];
  let accountsAvailable = true;
  try {
    accounts = loadWebsiteAccounts(db, steamIds);
  } catch {
    accountsAvailable = false;
  }

  return res.json(buildLivePlayersView({
    snapshot,
    sessions,
    accounts,
    presenceAvailable,
    presenceEnabled,
    accountsAvailable,
  }));
});

router.get("/player-records/:steamId", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.params.steamId);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  res.set("Cache-Control", "no-store");
  const [presence, dinos, wallet] = await Promise.allSettled([
    automation.getAdminPresence({ steamId, limit: 1 }),
    automation.listStoredDinos(steamId),
    automation.getWallet(steamId),
  ]);
  const linked = db.prepare("SELECT username FROM users WHERE steam_id = ?").get(steamId);
  const lastName = presence.status === "fulfilled" ? presence.value?.sessions?.[0]?.player_name : null;
  const name = lastName || linked?.username || "Name unavailable";
  return res.json({
    player: { steamId, name },
    dinos: dinos.status === "fulfilled" ? dinos.value?.dinos || [] : null,
    dinosError: dinos.status === "rejected" ? "Stored dinos could not be loaded." : null,
    wallet: wallet.status === "fulfilled" ? wallet.value : null,
    walletError: wallet.status === "rejected" ? "Wallet history could not be loaded." : null,
  });
});

router.get("/dinostorage-requests/:steamId", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.params.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  try {
    return res.json(await dinoRequestAdmin.listRequests(steamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load DinoStorage request history.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/dinostorage-requests/:requestId/reconcile", async (req, res) => {
  try {
    return res.json(await dinoRequestAdmin.reconcileRequest(req.params.requestId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not reconcile the DinoStorage request.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/dinostorage-requests/:requestId/cancel", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.body?.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  try {
    return res.json(await dinoRequestAdmin.cancelRequest({
      requestId: req.params.requestId,
      steamId,
    }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not cancel the DinoStorage request.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/dinostorage-requests/flush/:steamId", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.params.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  try {
    return res.json(await dinoRequestAdmin.flushPending(steamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not flush pending DinoStorage requests.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/dinostorage-requests/sweep-stale", async (_req, res) => {
  try {
    return res.json(await dinoRequestAdmin.sweepStale());
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not sweep stale DinoStorage requests.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/slay", async (req, res) => {
  if (String(req.body?.confirm || "") !== "SLAY") {
    return res.status(400).json({ error: 'Slay requires the exact confirmation "SLAY".' });
  }

  let steamId;
  try {
    steamId = validateSteamId(req.body?.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }

  try {
    // Identity comes exclusively from the authenticated server-side website session.
    // Never use an actor supplied in the request body.
    const actorSteamId = String(req.user?.steam_id || "").trim();
    if (!/^\d{17}$/.test(actorSteamId)) {
      return res.status(403).json({ error: "A Steam-linked admin account is required to Slay players." });
    }
    const actorName = String(req.user.username || "").trim().slice(0, 100) || actorSteamId;
    return res.json(await automation.slayAdminPlayer({ steamId, actorSteamId, actorName }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not slay the selected player.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/prime-target/:steamId", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.params.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }

  try {
    const snapshot = await automation.getServerSnapshot();
    const characters = Array.isArray(snapshot?.characters) ? snapshot.characters : [];
    const target = characters.find((entry) =>
      String(entry?.steamId ?? entry?.PlayerID ?? entry?.playerId ?? "") === steamId
    ) || null;
    return res.json({
      serverOnline: Boolean(snapshot?.online),
      target: target ? {
        steamId,
        name: target.name || target.Name || "Unknown player",
        species: target.species || target.Class || target.class || "Unknown",
        growth: Number.isFinite(Number(target.growth ?? target.Growth)) ? Number(target.growth ?? target.Growth) : null,
        isPrime: target.isPrime === true || target.PrimeElder === true || String(target.PrimeElder || "").toLowerCase() === "true",
      } : null,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not look up the live Prime target.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/prime-grant", async (req, res) => {
  let steamId;
  try {
    steamId = validateSteamId(req.body?.steamId);
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }

  try {
    return res.json(await automation.grantAdminPrime(steamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not grant Prime Elder.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/bodydrop-global", async (_req, res) => {
  try {
    return res.json(await automation.getAdminGlobalBodyDropState());
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load global BodyDrop state.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/bodydrop-global/toggle", async (req, res) => {
  try {
    return res.json(await automation.setAdminGlobalBodyDropEnabled(req.body?.enabled === true));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not change global BodyDrop state.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/bodydrop-global/activate", async (_req, res) => {
  try {
    return res.status(202).json(await automation.activateAdminGlobalBodyDrop());
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not activate global BodyDrop.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/growth-multiplier", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON is required." });
  if (req.headers["sec-fetch-site"] === "cross-site") return res.status(403).json({ error: "Cross-site request rejected." });
  const value = req.body?.value;
  if (![2, 3].includes(value)) {
    return res.status(400).json({ error: "Experimental growth requests are limited to 2 or 3." });
  }
  if (req.body?.confirm !== "TEST GROWTH" || req.body?.experimental !== true) {
    return res.status(400).json({ error: 'Confirm the experimental test with "TEST GROWTH" and experimental=true.' });
  }
  try {
    res.set("Cache-Control", "no-store");
    return res.json(await automation.setAdminGrowthMultiplier(value, "TEST GROWTH"));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not request growth multiplier change.");
    return res.status(mapped.status).json(mapped.body);
  }
});

// Scope the observation to the actual logged-in admin's Steam identity. The
// browser cannot choose another player, spoof growth data, or submit a rate.
router.get("/growth-validation/omniraptor", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const steamId = String(req.user?.steam_id || "").trim();
  if (!/^\d{17}$/.test(steamId)) {
    return res.status(409).json({ error: "Sign in with your Steam-linked administrator account to observe your Omniraptor." });
  }
  try {
    return res.json(await automation.getAdminOmniraptorGrowthValidation(steamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not observe your Omniraptor safely.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/species-coin-events", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const response = await automation.getAdminSpeciesCoinEvents();
    return res.json({ ...response, species: playableSpecies.map((item) => ({ id: item.id, name: item.name })) });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not load dinosaur events.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/species-coin-events", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON is required." });
  if (req.headers["sec-fetch-site"] === "cross-site") return res.status(403).json({ error: "Cross-site request rejected." });
  const input = req.body || {};
  // Accept legacy single-species requests and new grouped bonus lists.
  const inputBonuses = input.speciesBonuses == null
    ? [{ species: input.species, coinsPerMinute: input.coinsPerMinute }]
    : input.speciesBonuses;
  if (!Array.isArray(inputBonuses) || inputBonuses.length < 1 || inputBonuses.length > 21) {
    return res.status(400).json({ error: "Choose 1–21 playable dinosaurs for this event." });
  }
  const seen = new Set();
  const speciesBonuses = [];
  for (const item of inputBonuses) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return res.status(400).json({ error: "Each dinosaur needs an individual Valley Coin rate." });
    }
    const species = speciesIndex.get(String(item.species || "").toLowerCase());
    if (!species) return res.status(400).json({ error: "Choose a playable dinosaur species." });
    if (seen.has(species.id)) {
      return res.status(400).json({ error: "Select each dinosaur only once per event." });
    }
    seen.add(species.id);
    const coins = item.coinsPerMinute;
    if (!Number.isSafeInteger(coins) || coins < 1 || coins > 1000) {
      return res.status(400).json({ error: "Each dinosaur bonus must be 1–1,000 Valley Coins per minute." });
    }
    speciesBonuses.push({ species: species.id, coinsPerMinute: coins });
  }
  speciesBonuses.sort((a, b) => a.species.localeCompare(b.species));
  try { validateSchedule(input); } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  if (input.growthMultiplier !== undefined && input.growthMultiplier !== null) {
    return res.status(400).json({ error: "Species-specific growth is not available until a game-side override is verified." });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,32}$/i.test(String(input.requestId || ""))) {
    return res.status(400).json({ error: "A valid event request ID is required." });
  }
  const pingMode = input.pingMode == null ? "none" : String(input.pingMode);
  if (!["none", "community", "everyone"].includes(pingMode)) {
    return res.status(400).json({ error: "Choose No ping, Community Member or everyone." });
  }
  if (input.autoAnnounce === false && pingMode !== "none") {
    return res.status(400).json({ error: "Random Event mentions require automatic announcements." });
  }
  const actorSteamId = String(req.user?.steam_id || "").trim();
  if (!/^\d{17}$/.test(actorSteamId)) {
    return res.status(403).json({ error: "Steam-linked admin access is required." });
  }
  try {
    const result = await automation.createAdminSpeciesCoinEvent({
      title: String(input.title || "").trim(),
      species: speciesBonuses[0].species,
      coinsPerMinute: speciesBonuses[0].coinsPerMinute,
      speciesBonuses,
      durationMinutes: input.durationMinutes,
      scheduleMode: input.scheduleMode,
      endsAt: input.endsAt,
      timezone: input.timezone,
      startsAt: input.startsAt || undefined,
      requestId: input.requestId,
      autoAnnounce: input.autoAnnounce !== false,
      pingMode,
      actorSteamId,
    });
    res.set("Cache-Control", "no-store");
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not create dinosaur bonus event.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/species-coin-events/:id/stop", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON is required." });
  if (req.headers["sec-fetch-site"] === "cross-site") return res.status(403).json({ error: "Cross-site request rejected." });
  if (req.body?.confirm !== "STOP EVENT") {
    return res.status(400).json({ error: 'Type STOP EVENT to end this event.' });
  }
  const actorSteamId = String(req.user?.steam_id || "").trim();
  if (!/^\d{17}$/.test(actorSteamId)) {
    return res.status(403).json({ error: "Steam-linked admin access is required." });
  }
  try {
    res.set("Cache-Control", "no-store");
    return res.json(await automation.stopAdminSpeciesCoinEvent(req.params.id, actorSteamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not stop dinosaur bonus event.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/feature-announcement", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON is required." });
  if (req.headers["sec-fetch-site"] === "cross-site") return res.status(403).json({ error: "Cross-site request rejected." });
  const body = req.body || {};
  const channels = body.channels;
  if (body.verified !== true || body.confirm !== "ANNOUNCE VERIFIED") {
    return res.status(400).json({ error: "Confirm that the change is active before announcing it." });
  }
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2 ||
      new Set(channels).size !== channels.length ||
      channels.some((channel) => !["announcement", "progress"].includes(channel))) {
    return res.status(400).json({ error: "Choose one or two supported Discord channels." });
  }
  const kind = String(body.kind || "");
  if (kind === "growth") {
    if (![1, 2, 3, 4, 5, 10].includes(body.multiplier)) {
      return res.status(400).json({ error: "Growth multiplier must be 1, 2, 3, 4, 5 or 10." });
    }
  } else if (kind === "custom") {
    const message = String(body.message || "").trim();
    if (!message || message.length > 1800 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) {
      return res.status(400).json({ error: "Provide a valid event announcement of 1–1,800 characters." });
    }
  } else {
    return res.status(400).json({ error: "Unsupported feature announcement type." });
  }
  const pingMode = body.pingMode == null ? "none" : String(body.pingMode);
  if (!["none", "community", "everyone"].includes(pingMode)) {
    return res.status(400).json({ error: "Choose no ping, Community Member or everyone." });
  }
  if (pingMode !== "none" && (kind !== "growth" || !channels.includes("announcement"))) {
    return res.status(400).json({ error: "Only verified global growth announcements in Community Announcements can ping members." });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(body.requestId || ""))) {
    return res.status(400).json({ error: "A valid announcement request ID is required." });
  }
  try {
    res.set("Cache-Control", "no-store");
    return res.status(202).json(await automation.queueAdminFeatureAnnouncement({
      kind,
      multiplier: kind === "growth" ? Number(body.multiplier) : undefined,
      message: kind === "custom" ? String(body.message).trim() : undefined,
      channels,
      pingMode,
      requestId: String(body.requestId),
      verified: true,
      confirm: "ANNOUNCE VERIFIED",
      // Trusted website session; never accept this identity from the browser.
      actorSteamId: String(req.user?.steam_id || "").trim(),
    }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not queue feature announcement.");
    return res.status(mapped.status).json(mapped.body);
  }
});

// Owner console quick action: one message to the Discord channels ticked.
// In-game delivery is a separate console job (RCON announce, 200 characters).
router.post("/console-announcement", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "JSON is required." });
  if (req.headers["sec-fetch-site"] === "cross-site") return res.status(403).json({ error: "Cross-site request rejected." });
  const body = req.body || {};
  const message = String(body.message || "").trim();
  const title = String(body.title || "").trim();
  if (!message || message.length > 1800 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) {
    return res.status(400).json({ error: "Write an announcement of 1–1,800 characters." });
  }
  if (title.length > 80 || /[\x00-\x1f\x7f]/.test(title)) {
    return res.status(400).json({ error: "The title must be up to 80 characters on one line." });
  }
  const targets = body.targets;
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 4 || new Set(targets).size !== targets.length ||
      targets.some((t) => !["events", "announcements", "kill-feed", "results"].includes(t))) {
    return res.status(400).json({ error: "Choose at least one Discord channel." });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(body.requestId || ""))) {
    return res.status(400).json({ error: "A valid announcement request ID is required." });
  }
  const actorSteamId = String(req.user?.steam_id || "").trim();
  if (!/^\d{17}$/.test(actorSteamId)) return res.status(403).json({ error: "Steam-linked admin access is required." });
  try {
    res.set("Cache-Control", "no-store");
    return res.status(202).json(await automation.queueAdminConsoleAnnouncement({
      title, message, targets, requestId: String(body.requestId), actorSteamId,
    }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not queue the announcement.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/corpse-wipe", async (req, res) => {
  if (String(req.body?.confirm || "") !== "WIPE CORPSES") {
    return res.status(400).json({ error: 'Type "WIPE CORPSES" exactly to confirm this action.' });
  }
  try {
    return res.json(await automation.wipeAdminCorpses(req.body.confirm));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not wipe corpses.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/backup", async (_req, res) => {
  try {
    return res.status(201).json(await automation.createAdminBackup());
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not create automation backup.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;

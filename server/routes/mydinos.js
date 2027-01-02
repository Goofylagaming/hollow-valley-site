const express = require("express");
const { randomUUID } = require("node:crypto");
const { requireAuth } = require("../middleware/requireAuth");
const { validateSlot } = require("../services/dinoStorageFiles");
const automation = require("../services/automationWebsiteClient");
const dinoLadder = require("../services/dinoLadder");

const router = express.Router();
const STORE_LOCK_MS = Math.max(5000, Number(process.env.DINOSTORAGE_STORE_LOCK_MS || 30000));
const activeStoreLocks = new Map();
const recentStoreTransitions = new Map();
const recentStorageSnapshots = new Map();

function getActiveStoreLock(steamId) {
  const lock = activeStoreLocks.get(String(steamId));
  if (!lock) return null;
  if (Date.now() >= lock.expiresAt) {
    activeStoreLocks.delete(String(steamId));
    return null;
  }
  return lock;
}

function acquireStoreLock(steamId) {
  const steam = String(steamId);
  const existing = getActiveStoreLock(steam);
  if (existing) return { acquired: false, lock: existing };

  const now = Date.now();
  const lock = {
    startedAt: now,
    expiresAt: now + STORE_LOCK_MS,
  };
  activeStoreLocks.set(steam, lock);
  return { acquired: true, lock };
}

function releaseStoreLock(steamId, lock) {
  const steam = String(steamId);
  if (activeStoreLocks.get(steam) === lock) activeStoreLocks.delete(steam);
}

function normalizedGrowth(value) {
  const growth = Number(value);
  if (!Number.isFinite(growth)) return null;
  return growth > 1 ? growth / 100 : growth;
}

function normalizedMutations(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((mutation) => String(mutation || "").trim().toLowerCase())
    .filter(Boolean)
    .sort();
}

function characterFingerprint(character) {
  if (!character) return null;
  return {
    species: String(character.species || "").trim().toLowerCase(),
    gender: String(character.gender || "").trim().toLowerCase(),
    growth: normalizedGrowth(character.growth),
    isPrime: character.isPrime === true,
    mutations: normalizedMutations(character.mutations),
  };
}

function sameCharacterAsFingerprint(character, fingerprint) {
  if (!character || !fingerprint) return false;

  const current = characterFingerprint(character);
  if (!current) return false;
  if (fingerprint.species && current.species !== fingerprint.species) return false;
  if (fingerprint.gender && current.gender && current.gender !== fingerprint.gender) return false;
  if (fingerprint.isPrime !== current.isPrime) return false;

  if (fingerprint.growth !== null && current.growth !== null &&
      Math.abs(current.growth - fingerprint.growth) > 0.025) {
    return false;
  }

  if (fingerprint.mutations.length && current.mutations.length &&
      fingerprint.mutations.join("|") !== current.mutations.join("|")) {
    return false;
  }

  return true;
}

function markStoreTransition(steamId, startedAt, character) {
  const fingerprint = characterFingerprint(character);
  if (!fingerprint?.species) return;

  recentStoreTransitions.set(String(steamId), {
    startedAt: Number(startedAt) || Date.now(),
    fingerprint,
  });
}

function getStoreTransition(steamId) {
  return recentStoreTransitions.get(String(steamId)) || null;
}

function clearStoreTransition(steamId) {
  recentStoreTransitions.delete(String(steamId));
}

function mapAutomationError(error, fallback) {
  if (Number.isInteger(error?.status)) {
    return {
      status: error.status,
      body: {
        error: error.message || fallback,
        ...(error.payload?.request ? { request: error.payload.request } : {}),
      },
    };
  }
  if (error?.code === "AUTOMATION_TIMEOUT") {
    return {
      status: 504,
      body: { error: "The automation service did not respond in time. The request was not automatically retried." },
    };
  }
  return { status: 502, body: { error: error?.message || fallback } };
}

function requireSteam(req, res) {
  if (!req.user) {
    res.status(401).json({ error: "Not logged in" });
    return null;
  }
  if (!req.user.steam_id) {
    res.status(400).json({ error: "Your Steam account is not linked. Please sign in with Steam first." });
    return null;
  }
  return String(req.user.steam_id);
}

function activeCharacterResponse(character) {
  return {
    active: true,
    character: {
      name: character.name || null,
      species: character.species || null,
      gender: character.gender || null,
      growth: Number.isFinite(character.growth) ? character.growth : null,
      health: Number.isFinite(character.health) ? character.health : null,
      stamina: Number.isFinite(character.stamina) ? character.stamina : null,
      hunger: Number.isFinite(character.hunger) ? character.hunger : null,
      thirst: Number.isFinite(character.thirst) ? character.thirst : null,
      isPrime: character.isPrime === true,
      mutations: Array.isArray(character.mutations) ? character.mutations : [],
      location: character.location || null,
    },
  };
}

async function captureLiveCharacter(steamId) {
  try {
    const snapshot = await automation.getServerSnapshot();
    if (!snapshot?.online) return null;
    return (snapshot.characters || []).find((entry) => String(entry.steamId) === String(steamId)) || null;
  } catch {
    return null;
  }
}

function speciesKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^bp_/, "")
    .replace(/_c$/, "")
    .replace(/[^a-z0-9]/g, "");
}

function capturedAtMs(dino) {
  const raw = Number(dino?.capturedAt);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return raw > 100000000000 ? raw : raw * 1000;
}

function decorateStoredDinos(dinos) {
  return (Array.isArray(dinos) ? dinos : []).map((dino) => ({
    ...dino,
    lifecycleState: "parked",
    stateSource: "dinostorage",
  }));
}

function rememberStorageSnapshot(steamId, dinos) {
  const decorated = decorateStoredDinos(dinos);
  recentStorageSnapshots.set(String(steamId), {
    dinos: decorated,
    capturedAt: Date.now(),
  });
  return decorated;
}

function rememberedStorageSnapshot(steamId) {
  return recentStorageSnapshots.get(String(steamId)) || null;
}

function classifyLifecycleHistory(tracker, storedDinos) {
  if (!tracker || !Array.isArray(tracker.history)) return tracker;
  const history = tracker.history;
  const stored = Array.isArray(storedDinos) ? storedDinos : [];
  const parkedMatchWindowMs = 5 * 60 * 1000;

  const classified = history.map((life, index) => {
    if (!life?.endedAt) {
      return {
        ...life,
        lifecycleState: "active",
        stateSource: "live-tracker",
      };
    }

    const lifeSpecies = speciesKey(life.species);
    const lastSeenMs = Date.parse(life.lastSeenAt || life.endedAt || "");
    const parkedDino = stored.find((dino) => {
      if (!lifeSpecies || speciesKey(dino.species) !== lifeSpecies) return false;
      const capturedMs = capturedAtMs(dino);
      return Number.isFinite(lastSeenMs) && Number.isFinite(capturedMs) &&
        Math.abs(capturedMs - lastSeenMs) <= parkedMatchWindowMs;
    });

    if (parkedDino) {
      return {
        ...life,
        lifecycleState: "parked",
        stateSource: "dinostorage",
        parkedSlot: parkedDino.slot || null,
      };
    }

    const newerLife = index > 0 ? history[index - 1] : null;
    const sameSpeciesReset = life.endReason === "species-or-growth-reset" &&
      newerLife && speciesKey(newerLife.species) === lifeSpecies;
    const finalGrowth = normalizedGrowth(life.growth);

    if (sameSpeciesReset && finalGrowth !== null && finalGrowth >= 0.985) {
      return {
        ...life,
        lifecycleState: "entombed",
        stateSource: "growth-reset-inference",
        stateConfidence: "inferred",
      };
    }

    return {
      ...life,
      lifecycleState: "dead",
      stateSource: "lifecycle-tracker",
    };
  });

  return {
    ...tracker,
    history: classified,
    lifecycleStates: {
      active: classified.filter((life) => life.lifecycleState === "active").length,
      parked: classified.filter((life) => life.lifecycleState === "parked").length,
      entombed: classified.filter((life) => life.lifecycleState === "entombed").length,
      dead: classified.filter((life) => life.lifecycleState === "dead").length,
    },
  };
}

router.get("/", requireAuth, async (req, res) => {
  if (!req.user.steam_id) return res.json([]);
  const steamId = String(req.user.steam_id);
  try {
    const result = await automation.listStoredDinos(steamId);
    return res.json(rememberStorageSnapshot(steamId, result.dinos || []));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read DinoStorage.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/active-character", requireAuth, async (req, res) => {
  if (!req.user.steam_id) return res.json({ active: false, reason: "steam_not_linked" });

  const steamId = String(req.user.steam_id);
  const storeLock = getActiveStoreLock(steamId);
  if (storeLock) {
    const retryAfterMs = Math.max(0, storeLock.expiresAt - Date.now());
    return res.json({
      active: false,
      reason: "store_pending",
      storePending: true,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    });
  }

  try {
    const snapshot = await automation.getServerSnapshot();
    if (!snapshot?.online) {
      return res.json({ active: false, reason: "server_offline" });
    }

    const transition = getStoreTransition(steamId);
    const character = (snapshot.characters || []).find((entry) => String(entry.steamId) === steamId);

    if (!character) {
      if (transition) clearStoreTransition(steamId);
      return res.json({ active: false, reason: "not_in_game" });
    }

    if (transition && sameCharacterAsFingerprint(character, transition.fingerprint)) {
      return res.json({
        active: false,
        reason: "stored_character_suppressed",
        storePending: false,
        snapshotCheckedAt: snapshot.checkedAt || null,
      });
    }

    if (transition) clearStoreTransition(steamId);
    return res.json(activeCharacterResponse(character));
  } catch (error) {
    const mapped = mapAutomationError(error, "Live character state unavailable.");
    return res.status(mapped.status).json(mapped.body);
  }
});

// This is intentionally a manual website action, not an Entomb or RCON
// command. Only the authenticated Steam player can reset their own active life.
router.post("/prime-tracker/reset-zones", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  if (!/^\d{17}$/.test(steamId)) {
    return res.status(403).json({ error: "Sign in with a linked Steam account to reset zones." });
  }
  let allowedOrigin;
  try {
    allowedOrigin = process.env.PUBLIC_SITE_URL
      ? new URL(process.env.PUBLIC_SITE_URL).origin
      : req.protocol + "://" + req.get("Host");
  } catch {
    return res.status(503).json({ error: "The website origin is not configured." });
  }
  if (!req.get("Origin") || req.get("Origin") !== allowedOrigin) {
    return res.status(403).json({ error: "Reset zones through the Hollow Valley website only." });
  }
  if (!req.is("application/json")) {
    return res.status(415).json({ error: "A JSON reset request is required." });
  }
  try {
    const result = await automation.resetPrimeZones({
      steamId,
      lifeId: req.body?.lifeId,
      requestId: req.body?.requestId,
      confirm: req.body?.confirm,
    });
    return res.json({
      ok: true,
      duplicate: result.duplicate === true,
      lifeId: result.lifeId,
      resetAt: result.resetAt,
      clearedZones: result.clearedZones,
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not reset Prime Tracker zones.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/prime-tracker", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  try {
    const tracker = await automation.getPrimeTracker(steamId);
    const snapshot = rememberedStorageSnapshot(steamId);
    const classified = classifyLifecycleHistory(tracker, snapshot?.dinos || []);
    return res.json({
      ...classified,
      storageEvidence: {
        source: snapshot ? "last-known-website-snapshot" : "none",
        available: Boolean(snapshot),
        capturedAt: snapshot ? new Date(snapshot.capturedAt).toISOString() : null,
      },
    });
  } catch (error) {
    const mapped = mapAutomationError(error, "Prime tracker unavailable.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/requests/:id", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  try {
    return res.json(await automation.getRequestStatus(req.params.id, steamId));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read automation request status.");
    return res.status(mapped.status).json(mapped.body);
  }
});

async function runDinoAction(req, res, action, slot) {
  const steamId = requireSteam(req, res);
  if (!steamId) return;

  let storeLock = null;
  let storeCharacter = null;
  if (action === "store") {
    const lockResult = acquireStoreLock(steamId);
    if (!lockResult.acquired) {
      const retryAfterMs = Math.max(0, lockResult.lock.expiresAt - Date.now());
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      res.set("Retry-After", String(retryAfterSeconds));
      return res.status(409).json({
        error: "This dinosaur is already being stored. Please wait for the first Store Dino request to finish.",
        code: "DINOSTORAGE_STORE_LOCKED",
        retryAfterSeconds,
      });
    }
    storeLock = lockResult.lock;
    storeCharacter = await captureLiveCharacter(steamId);
  }

  try {
    const result = await automation.requestDinoAction(action, { steamId, slot });
    if (action === "store" && storeLock) {
      markStoreTransition(steamId, storeLock.startedAt, storeCharacter);
    }
    if (action === "redeem") {
      clearStoreTransition(steamId);
    }

    const request = result.request || null;
    const message = request?.message || `DinoStorage ${action} accepted for processing.`;
    return res.status(202).json({
      ok: true,
      action,
      slot,
      message,
      result: {
        ok: false,
        accepted: true,
        queued: true,
        confirmed: false,
        completionConfirmed: false,
        requestId: request?.id || null,
        action,
        slot,
        message,
      },
    });
  } catch (error) {
    if (action === "store" && storeLock) {
      releaseStoreLock(steamId, storeLock);
      clearStoreTransition(steamId);
    }
    const mapped = mapAutomationError(error, `DinoStorage ${action} failed.`);
    return res.status(mapped.status).json(mapped.body);
  }
}

router.post("/park-active", requireAuth, (req, res) =>
  runDinoAction(req, res, "store", `dino-${randomUUID()}`));

router.get("/stored/:slot/mutations", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  let slot;
  try { slot = validateSlot(req.params.slot); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    return res.json(await automation.getParkedDinoMutations(steamId, slot));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not read parked dino mutations.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.get("/stored/:slot/mutations/requests/:requestId", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  let slot;
  try { slot = validateSlot(req.params.slot); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  try {
    res.set("Cache-Control", "private, no-store");
    return res.json(await automation.getParkedDinoMutationEditStatus({
      steamId,
      slot,
      requestId: req.params.requestId,
    }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not check parked mutation edit.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.put("/stored/:slot/mutations", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  let slot;
  try { slot = validateSlot(req.params.slot); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    return res.json(await automation.updateParkedDinoMutations({
      steamId,
      slot,
      mutations: req.body?.mutations || {},
    }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not update parked dino mutations.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/stored/:slot/redeem", requireAuth, async (req, res) => {
  let slot;
  try {
    slot = validateSlot(req.params.slot);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  // Dino ladder: a locked species stays in storage until it's unlocked.
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  if (dinoLadder.limits(steamId)) {
    try {
      const stored = (await automation.listStoredDinos(steamId)).dinos || [];
      const dino = stored.find((d) => String(d.slot) === slot);
      if (!dino) return res.status(404).json({ error: "That stored dinosaur wasn't found." });
      dinoLadder.assertCanRedeem(steamId, dino.species || dino.speciesName);
    } catch (error) {
      const mapped = mapAutomationError(error, "Could not check the dino ladder.");
      return res.status(mapped.status).json(mapped.body);
    }
  }
  return runDinoAction(req, res, "redeem", slot);
});

router.post("/stored/:slot/delete", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  let slot;
  try { slot = validateSlot(req.params.slot); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    return res.json(await automation.deleteStoredDino({ steamId, slot }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not delete parked dinosaur.");
    return res.status(mapped.status).json(mapped.body);
  }
});

router.post("/stored/:slot/scrap", requireAuth, async (req, res) => {
  const steamId = requireSteam(req, res);
  if (!steamId) return;
  let slot;
  try { slot = validateSlot(req.params.slot); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    return res.json(await automation.scrapStoredDino({ steamId, slot }));
  } catch (error) {
    const mapped = mapAutomationError(error, "Could not scrap parked dinosaur.");
    return res.status(mapped.status).json(mapped.body);
  }
});

module.exports = router;
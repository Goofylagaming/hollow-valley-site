"use strict";

// Owner-only BinaryLane management state. All data is held on the website's
// existing persistent SQLite disk. No RCON or Windows connection is opened here.
const { randomUUID, randomBytes } = require("node:crypto");
const { db } = require("../db");

const TASKS = Object.freeze({
  watchdog: "Hollow Valley Watchdog Handoff",
  scheduled_restart: "Hollow Valley 12 Hour Restart",
  autosave: "Hollow Valley Auto Save",
  scanner: "Hollow Valley Player Scanner",
  command_bridge: "Hollow Valley Command Bridge Agent",
  combat_forwarder: "HollowValleyCombatForwarder",
  legacy_combat_forwarder: "Hollow Valley Chat Combat Forwarder",
});
const ACTION_TARGETS = new Set(["command_bridge", "combat_forwarder"]);
const LOG_KEYS = ["restart", "forwarder", "bridge", "console"];
const HEARTBEAT_MAX_AGE_MS = 90_000;
const JOB_TTL_MS = 90_000;
const LEASE_TIMEOUT_MS = 90_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS hv_management_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    received_at_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hv_management_jobs (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued','running','succeeded','failed','expired','unknown')),
    owner_steam_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    claimed_at_ms INTEGER,
    lease_token TEXT,
    finished_at_ms INTEGER,
    result_message TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_hv_management_jobs_state_time
    ON hv_management_jobs (state, created_at_ms);
`);

// Console actions carry validated parameters. Older databases gain the column in place.
if (!db.prepare("PRAGMA table_info(hv_management_jobs)").all().some((c) => c.name === "params_json")) {
  db.exec("ALTER TABLE hv_management_jobs ADD COLUMN params_json TEXT");
}

const STEAM_ID = /^\d{17}$/;
const INI_KEY = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
const INI_SECTION = /^[A-Za-z0-9_./ -]{1,120}$/;
const INI_SECRET = /password|secret|token|webhook|apikey/i;
function consoleText(value, label, max = 200) {
  const text = String(value == null ? "" : value).trim();
  if (!text) reject(`${label} is required.`);
  if (text.length > max) reject(`${label} must be ${max} characters or fewer.`);
  if (/[\x00-\x1f\x7f]/.test(text)) reject(`${label} cannot contain line breaks or control characters.`);
  return text;
}
function consoleSteamId(value) {
  const id = String(value || "").trim();
  if (!STEAM_ID.test(id)) reject("A valid 17-digit Steam ID is required.");
  return id;
}
function consoleNumber(value, label, min, max, { integer = false, step = null } = {}) {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    reject(`${label} must be ${integer ? "a whole number " : ""}between ${min} and ${max}.`);
  }
  if (step && Math.abs(Math.round(n / step) * step - n) > 1e-9) reject(`${label} must be in steps of ${step}.`);
  return n;
}

// EventAI species keys, and the species and packs its anchorspawn accepts. EventAI
// itself refuses a species that is switched off (see ai_species).
const AI_SPECIES = Object.freeze(["rex", "deino", "omni", "carno", "allo", "austro", "beipi", "cerato", "diablo", "dryo", "galli",
  "herrera", "hypsi", "kentro", "maia", "ovi", "pachy", "ptera", "stego", "teno", "trike", "troodon"]);
const AI_SPAWN_SPECIES = Object.freeze([...AI_SPECIES, "rexpack", "raptors", "carnopack", "mix", "herbs"]);

// Big herbivores a loot drop can leave as a carcass (BodyDrop species names).
const LOOT_CARCASS_SPECIES = Object.freeze(["Triceratops", "Stegosaurus", "Maiasaura", "Tenontosaurus", "Diabloceratops", "Pachycephalosaurus"]);

// The only things the console can ask the VPS agent to do. The agent keeps its
// own matching allowlist and re-validates every parameter before acting.
const CONSOLE_ACTIONS = Object.freeze({
  restart: { label: "Restart with warnings", confirm: "RESTART", cooldownMs: 15 * 60_000, params: () => ({}) },
  restart_now: { label: "Restart now (server empty)", confirm: "RESTART NOW", cooldownMs: 5 * 60_000, params: () => ({}) },
  save: { label: "Save world", cooldownMs: 10_000, params: () => ({}) },
  announce: { label: "Server message", cooldownMs: 3_000,
    params: (p) => ({ message: consoleText(p.message, "Message", 200) }) },
  wipe_corpses: { label: "Wipe corpses", confirm: "WIPE CORPSES", cooldownMs: 60_000, params: () => ({}) },
  direct_message: { label: "Private message", cooldownMs: 2_000,
    params: (p) => ({ steamId: consoleSteamId(p.steamId), message: consoleText(p.message, "Message", 200) }) },
  kick: { label: "Kick player", confirm: "KICK", cooldownMs: 2_000,
    params: (p) => ({ steamId: consoleSteamId(p.steamId), reason: consoleText(p.reason || "Kicked by an admin", "Reason", 100).replace(/,/g, " ") }) },
  set_growth: { label: "Growth multiplier", cooldownMs: 10_000,
    params: (p) => ({ value: consoleNumber(p.value, "Growth multiplier", 1, 5, { step: 0.5 }) }) },
  set_ai_density: { label: "AI density", cooldownMs: 10_000,
    // liveOnly (agent v0.9.5+) changes the running game and leaves Game.ini alone.
    params: (p) => ({ value: consoleNumber(p.value, "AI density", 0, 2, { step: 0.1 }), ...(p.liveOnly === true ? { liveOnly: true } : {}) }) },
  set_ai_spawning: { label: "AI spawning", cooldownMs: 10_000,
    params: (p) => {
      if (typeof p.enabled !== "boolean") reject("Choose AI on or off.");
      return { enabled: p.enabled };
    } },
  set_ai_spawn_interval: { label: "AI spawn interval", cooldownMs: 10_000,
    params: (p) => ({ seconds: consoleNumber(p.seconds, "AI spawn interval", 10, 600, { integer: true }) }) },
  disable_ai_classes: { label: "Blocked AI species", cooldownMs: 10_000,
    params: (p) => {
      const list = Array.isArray(p.classes) ? p.classes : [];
      if (list.length > 20) reject("Choose at most 20 AI species.");
      const classes = [...new Set(list.map((c) => String(c || "").trim()))];
      for (const c of classes) if (!/^[A-Za-z]{2,32}$/.test(c)) reject("AI species names use letters only.");
      return { classes };
    } },
  wild_ai: { label: "Wild Omniraptor packs", cooldownMs: 2_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (mode === "on" || mode === "off" || mode === "status") return { mode };
      if (mode === "budget") return { mode, value: consoleNumber(p.value, "Pack budget", 1, 12, { integer: true }) };
      if (mode === "flank") {
        if (typeof p.enabled !== "boolean") reject("Choose flanking on or off.");
        return { mode, enabled: p.enabled };
      }
      return reject("Unsupported wild AI setting.");
    } },
  // Physical loot drops: BodyDrop's existing "spawn <Species> x y z growth"
  // verb leaves a carcass at the drop spot (agent v0.9.3+). x/y are world units.
  loot_carcass: { label: "Loot drop carcass", cooldownMs: 5_000,
    params: (p) => {
      const species = String(p.species || "");
      if (!LOOT_CARCASS_SPECIES.includes(species)) reject("Carcass species is not in the allowlist.");
      return {
        x: Math.round(consoleNumber(p.x, "X", -1e7, 1e7)),
        y: Math.round(consoleNumber(p.y, "Y", -1e7, 1e7)),
        species,
        growth: consoleNumber(p.growth ?? 1, "Growth", 0.5, 1, { step: 0.05 }),
      };
    } },
  // EventAI 0.2.32+ "lootguard": one wild AI pack guarding the drop (agent v0.9.3+). x/y are world units.
  loot_guard: { label: "Loot drop guards", cooldownMs: 5_000,
    params: (p) => ({
      x: Math.round(consoleNumber(p.x, "X", -1e7, 1e7)),
      y: Math.round(consoleNumber(p.y, "Y", -1e7, 1e7)),
    }) },
  aievent_start: { label: "Start AI event", cooldownMs: 10_000,
    params: (p) => ({
      minutes: consoleNumber(p.minutes, "Event length", 5, 10, { integer: true }),
      interval: consoleNumber(p.interval, "Seconds between waves", 10, 60, { integer: true }),
      perWave: consoleNumber(p.perWave, "Rexes per wave", 1, 4, { integer: true }),
      cap: consoleNumber(p.cap, "Max alive", 8, 16, { integer: true }),
      anchorSteamId: consoleSteamId(p.anchorSteamId),
    }) },
  ai_spawn: { label: "Spawn AI at a saved point", cooldownMs: 5_000,
    params: (p) => {
      const species = String(p.species || "");
      if (!AI_SPAWN_SPECIES.includes(species)) reject("Choose a species or pack from the list.");
      const anchor = String(p.anchor || "").trim();
      if (!/^[A-Za-z0-9]{1,20}$/.test(anchor)) reject("Choose a saved spawn point.");
      return {
        species, anchor,
        count: consoleNumber(p.count, "How many", 1, 6, { integer: true }),
        growth: consoleNumber(p.growth, "Growth", 25, 100, { integer: true }),
      };
    } },
  // EventAI pack 9.3: one boss Rex (double health, max one alive) on an online player or at a saved point.
  ai_boss: { label: "Spawn boss Rex", cooldownMs: 10_000,
    params: (p) => {
      const where = String(p.where || "");
      if (where === "player") return { where, steamId: consoleSteamId(p.steamId) };
      if (where === "point") {
        const anchor = String(p.anchor || "").trim();
        if (!/^[A-Za-z0-9]{1,20}$/.test(anchor)) reject("Choose a saved spawn point.");
        return { where, anchor };
      }
      return reject("Choose a player or a saved point for the boss Rex.");
    } },
  // EventAI pack 9.1: Deinos may spawn on land when no saved water point is near (runtime, resets on restart).
  deino_land: { label: "Deino land spawns", cooldownMs: 2_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (mode === "on" || mode === "off" || mode === "status") return { mode };
      return reject("Choose on, off or status.");
    } },
  // EventAI pack 9.5: random wild packs (3-4 Rex/raptors near a random player every 10 min).
  // Protected SmartQueue verb, runtime only: off again after every restart.
  // "now" sends one pack straight away, near steamId or a random player, even while packs are off.
  wild_groups: { label: "Random wild packs", cooldownMs: 2_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (mode === "on" || mode === "off" || mode === "status") return { mode };
      if (mode === "now") return p.steamId ? { mode, steamId: consoleSteamId(p.steamId) } : { mode };
      return reject("Choose on, off, now or status.");
    } },
  // !aispecies: which species may join packs and spawns. Runtime only, resets on restart.
  ai_species: { label: "AI species", cooldownMs: 1_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (!["list", "on", "off", "probe", "ctrl"].includes(mode)) reject("Choose list, on, off, probe or controller.");
      const species = String(p.species || "");
      if (species && !AI_SPECIES.includes(species)) reject("Choose a species from the list.");
      if (!species && mode !== "list" && mode !== "probe") reject("Choose a species from the list.");
      const out = species ? { mode, species } : { mode };
      if (mode === "ctrl") {
        out.controller = String(p.controller || "");
        if (!/^(auto|[1-9])$/.test(out.controller)) reject("Controller must be auto or 1 to 9.");
      }
      return out;
    } },
  // EventAI pack 9.7+: !aianchor add (at an online player) and clear.
  spawn_point: { label: "AI spawn points", cooldownMs: 1_000,
    params: (p) => {
      const mode = String(p.mode || "");
      const name = String(p.name || "").trim();
      if (!/^[A-Za-z0-9]{1,20}$/.test(name) || /^(near|all|list|add|clear|mix)$/i.test(name)) reject("Point names are 1 to 20 letters and numbers.");
      if (mode === "add") return { mode, name, steamId: consoleSteamId(p.steamId) };
      if (mode === "clear") return { mode, name };
      return reject("Choose add or clear.");
    } },
  // EventAI pack 9.7+: !aievent status, stop and list.
  ai_packs: { label: "AI packs", cooldownMs: 1_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (["status", "stop", "list"].includes(mode)) return { mode };
      return reject("Choose status, stop or list.");
    } },
  // EventAI pack 9.7+: !aitest next to an approved admin (the mod checks the admin list).
  ai_test: { label: "AI ability test", cooldownMs: 3_000,
    params: (p) => {
      const mode = String(p.mode || "");
      const steamId = consoleSteamId(p.steamId);
      if (mode === "list") return { mode, steamId };
      if (mode === "spawn") {
        const species = String(p.species || "");
        if (!AI_SPECIES.includes(species)) reject("Choose a species from the list.");
        return { mode, steamId, species, growth: consoleNumber(p.growth, "Growth", 25, 100, { integer: true }) };
      }
      if (mode === "ability") {
        const ability = String(p.ability || "").trim();
        if (!/^[A-Za-z0-9_]{3,40}$/.test(ability) || /^(list|spawn)$/i.test(ability)) reject("Ability names use letters, numbers and _ only.");
        return { mode, steamId, ability };
      }
      return reject("Choose list, spawn or ability.");
    } },
  // !deinowater (saves a swimming player's position) and !deinoanchors.
  deino_water: { label: "Deino water points", cooldownMs: 2_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (mode === "list") return { mode };
      if (mode === "add") return { mode, steamId: consoleSteamId(p.steamId) };
      return reject("Choose add or list.");
    } },
  // EventAI pack 9.6: herd migration random event. Same verbs as !herd in game; on again after every restart.
  herd_event: { label: "Herd migration", cooldownMs: 2_000,
    params: (p) => {
      const mode = String(p.mode || "");
      if (["start", "stop", "on", "off", "status"].includes(mode)) return { mode };
      return reject("Choose start, stop, on, off or status.");
    } },
  aievent_status: { label: "AI event status", cooldownMs: 2_000, params: () => ({}) },
  aievent_stop: { label: "Stop AI event", cooldownMs: 2_000, params: () => ({}) },
  aievent_killall: { label: "Kill all event AI", confirm: "KILL ALL", cooldownMs: 5_000, params: () => ({}) },
  // #40 full settings editor (agent v0.9): change, add or remove Game.ini
  // lines. The agent backs Game.ini up first and refuses secret keys.
  set_game_ini: { label: "Edit Game.ini", confirm: "SAVE SETTINGS", cooldownMs: 5_000, params: (p) => {
    const hash = String(p.expectHash || "");
    if (!/^[0-9a-f]{64}$/i.test(hash)) reject("Reload the settings before saving.");
    const list = Array.isArray(p.changes) ? p.changes : [];
    if (!list.length || list.length > 40) reject("Make 1 to 40 changes at a time.");
    const changes = list.map((c) => {
      const section = String(c?.section || "");
      const key = String(c?.key || "");
      if (!INI_SECTION.test(section)) reject("Invalid section name.");
      if (!INI_KEY.test(key)) reject(`Invalid setting name: ${key.slice(0, 40)}`);
      if (INI_SECRET.test(key)) reject(`${key} is a secret and can only be changed on the VPS.`);
      const occurrence = Number(c?.occurrence ?? 0);
      if (!Number.isInteger(occurrence) || occurrence < -1 || occurrence > 500) reject("Invalid line number.");
      if (c?.remove === true) {
        if (occurrence < 0) reject("Choose an existing line to remove.");
        return { section, key, occurrence, remove: true };
      }
      const value = String(c?.value ?? "");
      if (value.length > 300 || /[\x00-\x1f\x7f]/.test(value)) reject(`${key}: value must be one line of at most 300 characters.`);
      if (value === "[hidden]") reject(`${key}: "[hidden]" is not a real value.`);
      return { section, key, occurrence, value };
    });
    // Order matters to the agent, which applies them one by one: edits, then
    // new lines (added at the end of their section), then removals from the
    // last line up, so no change moves a line another change points at.
    const ordered = [
      ...changes.filter((c) => !c.remove && c.occurrence >= 0),
      ...changes.filter((c) => c.occurrence === -1),
      ...changes.filter((c) => c.remove).sort((a, b) => b.occurrence - a.occurrence),
    ];
    return { expectHash: hash.toLowerCase(), changes: ordered };
  } },
  restore_game_ini: { label: "Undo Game.ini change", confirm: "UNDO", cooldownMs: 5_000, params: (p) => {
    const backup = String(p.backup || "");
    if (!/^Game\.ini\.\d{8}-\d{6}\.bak$/.test(backup)) reject("Choose a Game.ini backup.");
    return { backup };
  } },
  // #41: starts the VPS "Hollow Valley Save Backup" task (agent v0.6). Restores stay a manual VPS step.
  backup_saves: { label: "Back up game saves", cooldownMs: 5 * 60_000, params: () => ({}) },
  // #52: the supporter VIPs= list for queue skip (agent v0.7). Applies at the next game restart.
  sync_vips: { label: "Sync supporter queue skip", cooldownMs: 60_000, params: (p) => {
    const ids = Array.isArray(p.steamIds) ? p.steamIds.map(String) : null;
    if (!ids || ids.length > 500 || ids.some((id) => !STEAM_ID.test(id)) || new Set(ids).size !== ids.length) {
      reject("Queue skip list must be up to 500 different SteamID64s.");
    }
    return { steamIds: [...ids].sort() };
  } },
});

function enabled() {
  return process.env.HV_MANAGEMENT_ENABLED === "1";
}
function writesEnabled() {
  return enabled() && process.env.HV_MANAGEMENT_WRITES_ENABLED === "1";
}
function tokenConfigured() {
  return enabled() && String(process.env.HV_MANAGEMENT_AGENT_TOKEN || "").length >= 32;
}
function clampText(v, max = 240) {
  return String(v == null ? "" : v).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, max);
}
function scrubLogLine(value) {
  const line = clampText(value, 300);
  return line
    .replace(/\bBearer\s+[^\s]+/gi, "Bearer [REDACTED]")
    .replace(/\b(token|password|secret|authorization)\s*[:=]\s*.*$/gi, "$1=[REDACTED]");
}
function normalizeHeartbeat(source = {}) {
  const game = source && typeof source.server === "object" ? source.server : {};
  const tasks = source && typeof source.tasks === "object" && !Array.isArray(source.tasks)
    ? source.tasks : {};
  const logs = source && typeof source.logs === "object" ? source.logs : {};
  const pid = Number(game.pid);
  const count = Number(game.processCount);
  const safeTasks = Object.fromEntries(Object.keys(TASKS).map((key) => {
    const state = String(tasks[key] || "Unknown");
    return [key, ["Running", "Ready", "Disabled", "Queued", "Unknown", "Missing"].includes(state) ? state : "Unknown"];
  }));
  return {
    server: {
      pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
      processCount: Number.isSafeInteger(count) && count >= 0 && count <= 50 ? count : null,
      startedAt: clampText(game.startedAt, 48),
      rconOwnedByGame: game.rconOwnedByGame === true,
    },
    tasks: safeTasks,
    logs: Object.fromEntries(LOG_KEYS.map((key) =>
      [key, (Array.isArray(logs[key]) ? logs[key] : []).slice(-12).map(scrubLogLine)])),
    agentVersion: clampText(source.agentVersion, 40),
    allowTaskWrites: source.allowTaskWrites === true,
    consoleActions: source.consoleActions === true,
    staffActions: source.staffActions === true,
    worldActions: source.worldActions === true,
    liveAiDensity: source.liveAiDensity === true,
    performance: normalizePerformance(source.performance),
    settings: normalizeSettings(source.settings),
    gameIni: normalizeGameIni(source.gameIni),
    eventAi: normalizeEventAi(source.eventAi),
    backups: normalizeBackups(source.backups),
  };
}
function finiteOr(value, min, max) {
  const n = Number(value);
  return value !== null && value !== "" && Number.isFinite(n) && n >= min && n <= max ? n : null;
}
// Memory of the game process and the PC, and the ServerFps mod's last summary (agent v0.9.5).
function normalizePerformance(raw) {
  if (!raw || typeof raw !== "object") return null;
  const fpsAt = Date.parse(raw.fpsAt);
  return {
    gameMemoryMb: finiteOr(raw.gameMemoryMb, 0, 1e7),
    freeMemoryMb: finiteOr(raw.freeMemoryMb, 0, 1e7),
    totalMemoryMb: finiteOr(raw.totalMemoryMb, 1, 1e7),
    avgFps: finiteOr(raw.avgFps, 0, 1000),
    minFps: finiteOr(raw.minFps, 0, 1000),
    fpsAt: Number.isFinite(fpsAt) ? new Date(fpsAt).toISOString() : null,
  };
}
function normalizeSettings(raw) {
  if (!raw || typeof raw !== "object") return null;
  const classes = Array.isArray(raw.disabledAiClasses) ? raw.disabledAiClasses : [];
  return {
    growthMultiplier: finiteOr(raw.growthMultiplier, 0, 100),
    spawnAi: typeof raw.spawnAi === "boolean" ? raw.spawnAi : null,
    aiDensity: finiteOr(raw.aiDensity, 0, 100),
    aiSpawnInterval: finiteOr(raw.aiSpawnInterval, 0, 100000),
    disabledAiClasses: classes.map((c) => clampText(c, 32)).filter((c) => /^[A-Za-z]{2,32}$/.test(c)).slice(0, 40),
    maxPlayers: finiteOr(raw.maxPlayers, 0, 1000),
    serverName: clampText(raw.serverName, 120),
  };
}
// #40: the agent (v0.9) reports every Game.ini line, with secret values
// (passwords, tokens, webhooks) already replaced by "[hidden]".
function normalizeGameIni(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.lines)) return null;
  const lines = [];
  for (const l of raw.lines.slice(0, 600)) {
    const section = String(l?.section || "");
    const key = String(l?.key || "");
    if (!INI_SECTION.test(section) || !INI_KEY.test(key)) continue;
    const value = INI_SECRET.test(key) ? "[hidden]" : clampText(l?.value, 300).replace(/[\r\n]/g, " ");
    lines.push({ section, key, value });
  }
  return {
    hash: /^[0-9a-f]{64}$/i.test(String(raw.hash || "")) ? String(raw.hash).toLowerCase() : null,
    lines,
    backups: (Array.isArray(raw.backups) ? raw.backups : []).map(String).filter((b) => /^Game\.ini\.\d{8}-\d{6}\.bak$/.test(b)).slice(0, 30),
  };
}
function normalizeBackups(raw) {
  if (!raw || typeof raw !== "object") return null;
  const task = String(raw.task || "Unknown");
  return {
    task: ["Running", "Ready", "Disabled", "Queued", "Unknown", "Missing"].includes(task) ? task : "Unknown",
    ok: typeof raw.ok === "boolean" ? raw.ok : null,
    at: Number.isFinite(Date.parse(raw.at)) ? new Date(Date.parse(raw.at)).toISOString() : null,
    latest: /^\d{8}-\d{6}$/.test(String(raw.latest || "")) ? String(raw.latest) : null,
    files: finiteOr(raw.files, 0, 1e7),
    bytes: finiteOr(raw.bytes, 0, 1e13),
    count: finiteOr(raw.count, 0, 10000),
    damaged: finiteOr(raw.damaged, 0, 1e6),
    lastGood: /^\d{8}-\d{6}$/.test(String(raw.lastGood || "")) ? String(raw.lastGood) : null,
    message: scrubLogLine(raw.message || ""),
  };
}
function normalizeEventAi(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    modEnabled: raw.modEnabled === true,
    wildEnabled: typeof raw.wildEnabled === "boolean" ? raw.wildEnabled : null,
    wildBudget: finiteOr(raw.wildBudget, 0, 100),
    wildFlank: typeof raw.wildFlank === "boolean" ? raw.wildFlank : null,
    lastAction: (Array.isArray(raw.lastAction) ? raw.lastAction : []).slice(-6).map(scrubLogLine),
    anchors: [...new Set((Array.isArray(raw.anchors) ? raw.anchors : []).map((a) => String(a || ""))
      .filter((a) => /^[A-Za-z0-9]{1,20}$/.test(a)))].slice(0, 50),
  };
}

function receiveHeartbeat(raw) {
  const snapshot = normalizeHeartbeat(raw);
  db.prepare(`
    INSERT INTO hv_management_status (id, received_at_ms, payload_json)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      received_at_ms = excluded.received_at_ms,
      payload_json = excluded.payload_json
  `).run(Date.now(), JSON.stringify(snapshot));
  return snapshot;
}

function heartbeat() {
  const row = db.prepare("SELECT received_at_ms, payload_json FROM hv_management_status WHERE id = 1").get();
  if (!row) return { connected: false, receivedAt: null, snapshot: null };
  const ageMs = Math.max(0, Date.now() - row.received_at_ms);
  return {
    connected: tokenConfigured() && ageMs <= HEARTBEAT_MAX_AGE_MS,
    receivedAt: new Date(row.received_at_ms).toISOString(),
    ageSeconds: Math.floor(ageMs / 1000),
    snapshot: JSON.parse(row.payload_json),
  };
}
function expireStaleJobs() {
  const now = Date.now();
  db.prepare("UPDATE hv_management_jobs SET state='expired', finished_at_ms=? WHERE state='queued' AND expires_at_ms <= ?").run(now, now);
  // Fail closed: never automatically retry a job whose result was lost.
  db.prepare("UPDATE hv_management_jobs SET state='unknown', finished_at_ms=?, result_message='Agent result was not confirmed; manual inspection required.' WHERE state='running' AND claimed_at_ms < ?")
    .run(now, now - LEASE_TIMEOUT_MS);
}
function publicJob(row) {
  if (!row) return null;
  return {
    id: row.id, action: row.action, target: row.target, state: row.state,
    label: CONSOLE_ACTIONS[row.action]?.label || null,
    params: row.params_json ? JSON.parse(row.params_json) : null,
    requestedBy: row.owner_steam_id,
    createdAt: new Date(row.created_at_ms).toISOString(),
    expiresAt: new Date(row.expires_at_ms).toISOString(),
    finishedAt: row.finished_at_ms ? new Date(row.finished_at_ms).toISOString() : null,
    result: row.result_message || null,
  };
}
function ownerOverview() {
  expireStaleJobs();
  const jobs = db.prepare("SELECT * FROM hv_management_jobs ORDER BY created_at_ms DESC LIMIT 30").all().map(publicJob);
  const live = heartbeat();
  return {
    featureEnabled: enabled(),
    agentConfigured: tokenConfigured(),
    writeGates: {
      render: writesEnabled(),
      local: live.connected && live.snapshot?.allowTaskWrites === true,
    },
    writesEnabled: writesEnabled() && tokenConfigured() && live.connected && live.snapshot?.allowTaskWrites === true,
    ...live,
    taskNames: TASKS,
    writableTargets: [...ACTION_TARGETS],
    consoleActions: Object.fromEntries(Object.entries(CONSOLE_ACTIONS)
      .map(([key, a]) => [key, { label: a.label, confirm: a.confirm || null }])),
    consoleReady: writesEnabled() && tokenConfigured() && live.connected
      && live.snapshot?.allowTaskWrites === true && live.snapshot?.consoleActions === true,
    jobs,
  };
}
function reject(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function queueAction({ action, target, ownerSteamId, confirmation }) {
  if (!writesEnabled() || !tokenConfigured()) reject("Management writes are not enabled.", 503);
  if (action !== "enable_start" || !ACTION_TARGETS.has(target)) reject("Unsupported management action.");
  if (confirmation !== `ENABLE ${target}`) reject("The confirmation text does not match.");
  if (!/^\d{17}$/.test(String(ownerSteamId || ""))) reject("Owner authentication required.", 403);

  const health = heartbeat();
  if (!health.connected) reject("BinaryLane agent is offline or its heartbeat is stale.", 409);
  if (health.snapshot?.allowTaskWrites !== true) reject("The local BinaryLane write gate is disabled.", 409);
  if (health.snapshot?.server?.processCount !== 1) reject("Expected exactly one running game server.", 409);
  if (target === "combat_forwarder"
    && health.snapshot?.tasks?.legacy_combat_forwarder !== "Disabled"
    && health.snapshot?.tasks?.legacy_combat_forwarder !== "Missing") {
    reject("Legacy chat forwarder must be disabled before starting this forwarder.", 409);
  }

  expireStaleJobs();
  const pending = db.prepare("SELECT id FROM hv_management_jobs WHERE target=? AND state IN ('queued','running') LIMIT 1").get(target);
  if (pending) reject("A management request for this task is still pending.", 409);
  const recent = db.prepare("SELECT id FROM hv_management_jobs WHERE target=? AND created_at_ms >= ? LIMIT 1")
    .get(target, Date.now() - 60_000);
  if (recent) reject("This task was requested recently; check its result before retrying.", 429);

  const now = Date.now();
  const id = randomUUID();
  db.prepare(`INSERT INTO hv_management_jobs
    (id, action, target, state, owner_steam_id, created_at_ms, expires_at_ms)
    VALUES (?,?,?,'queued',?,?,?)`)
    .run(id, action, target, ownerSteamId, now, now + JOB_TTL_MS);
  return publicJob(db.prepare("SELECT * FROM hv_management_jobs WHERE id=?").get(id));
}
function queueConsoleAction({ action, params, ownerSteamId, confirmation, system = false }) {
  if (!writesEnabled() || !tokenConfigured()) reject("Console actions are not enabled.", 503);
  const spec = Object.prototype.hasOwnProperty.call(CONSOLE_ACTIONS, action) ? CONSOLE_ACTIONS[action] : null;
  if (!spec) reject("Unsupported console action.");
  // "system" jobs come from the website itself (ban enforcement), never a browser.
  if (system) ownerSteamId = "system";
  else if (!STEAM_ID.test(String(ownerSteamId || ""))) reject("Owner authentication required.", 403);
  if (!system && spec.confirm && confirmation !== spec.confirm) reject(`Type ${spec.confirm} to confirm.`);
  const cleanParams = spec.params(params && typeof params === "object" ? params : {});

  const health = heartbeat();
  if (!health.connected) reject("The VPS agent is offline or its heartbeat is stale.", 409);
  if (health.snapshot?.allowTaskWrites !== true) reject("The VPS agent is in read-only mode.", 409);
  if (health.snapshot?.consoleActions !== true) reject("Update the VPS agent to v0.3 to use console actions.", 409);
  if (health.snapshot?.server?.processCount !== 1) reject("The game server is not running (expected exactly one process).", 409);

  expireStaleJobs();
  const pending = db.prepare("SELECT id FROM hv_management_jobs WHERE action=? AND state IN ('queued','running') LIMIT 1").get(action);
  if (pending) reject(`${spec.label} is still pending. Wait for its result.`, 409);
  if ((action === "restart" || action === "restart_now") && health.snapshot?.tasks?.scheduled_restart === "Running") {
    reject("A restart is already counting down.", 409);
  }
  const recent = db.prepare("SELECT id FROM hv_management_jobs WHERE action=? AND created_at_ms >= ? AND state != 'expired' LIMIT 1")
    .get(action, Date.now() - spec.cooldownMs);
  if (recent) reject(`${spec.label} was requested moments ago. Check its result before retrying.`, 429);

  const now = Date.now();
  const id = randomUUID();
  db.prepare(`INSERT INTO hv_management_jobs
    (id, action, target, state, owner_steam_id, created_at_ms, expires_at_ms, params_json)
    VALUES (?,?,'console','queued',?,?,?,?)`)
    .run(id, action, ownerSteamId, now, now + JOB_TTL_MS, JSON.stringify(cleanParams));
  return publicJob(db.prepare("SELECT * FROM hv_management_jobs WHERE id=?").get(id));
}
// In-game staff commands (staffGameCommands.js). Unlike owner console actions
// these are not limited to one pending job per action, because several staff
// replies can be in flight at once; a queue cap stops floods instead.
const STAFF_ACTIONS = Object.freeze({
  direct_message: CONSOLE_ACTIONS.direct_message.params,
  announce: CONSOLE_ACTIONS.announce.params,
  kick: CONSOLE_ACTIONS.kick.params,
  staff_teleport: (p) => {
    const steamId = consoleSteamId(p.steamId);
    const targetSteamId = consoleSteamId(p.targetSteamId);
    if (steamId === targetSteamId) reject("Cannot teleport to yourself.");
    return { steamId, targetSteamId };
  },
  staff_unstuck: (p) => ({ steamId: consoleSteamId(p.steamId) }),
  staff_slay: (p) => ({ steamId: consoleSteamId(p.steamId) }),
  // Roadmap 2 world rules (agent v0.9 + AdminActions v010 / DinoStorage):
  // move a dinosaur to a spot staff saved in game (#35 spawn choice, #46 arena),
  // and set the Prime flags on a live dinosaur (#45 Prime goals).
  teleport_point: (p) => ({
    steamId: consoleSteamId(p.steamId),
    x: Math.round(consoleNumber(p.x, "X", -1e7, 1e7)),
    y: Math.round(consoleNumber(p.y, "Y", -1e7, 1e7)),
    z: Math.round(consoleNumber(p.z, "Z", -1e6, 1e6)),
  }),
  grant_prime: (p) => ({ steamId: consoleSteamId(p.steamId) }),
});
const WORLD_ACTIONS = new Set(["teleport_point", "grant_prime"]);
const STAFF_QUEUE_CAP = 40;
function queueStaffJob(action, params, actorSteamId) {
  if (!writesEnabled() || !tokenConfigured()) reject("Server actions are not enabled.", 503);
  const validate = Object.prototype.hasOwnProperty.call(STAFF_ACTIONS, action) ? STAFF_ACTIONS[action] : null;
  if (!validate) reject("Unsupported staff action.");
  if (actorSteamId !== "system" && !STEAM_ID.test(String(actorSteamId || ""))) reject("Staff Steam ID required.", 403);
  const cleanParams = validate(params && typeof params === "object" ? params : {});
  const health = heartbeat();
  if (!health.connected || health.snapshot?.allowTaskWrites !== true || health.snapshot?.consoleActions !== true) {
    reject("The VPS agent is offline or read-only.", 409);
  }
  if (action.startsWith("staff_") && health.snapshot?.staffActions !== true) {
    reject("Update the VPS agent to v0.8 to use staff commands.", 409);
  }
  if (WORLD_ACTIONS.has(action) && health.snapshot?.worldActions !== true) {
    reject("Update the VPS agent to v0.9 to use world rule actions.", 409);
  }
  expireStaleJobs();
  const queued = db.prepare("SELECT COUNT(*) AS n FROM hv_management_jobs WHERE state IN ('queued','running')").get().n;
  if (queued >= STAFF_QUEUE_CAP) reject("The server action queue is full.", 429);
  const now = Date.now();
  const id = randomUUID();
  db.prepare(`INSERT INTO hv_management_jobs
    (id, action, target, state, owner_steam_id, created_at_ms, expires_at_ms, params_json)
    VALUES (?,?,'console','queued',?,?,?,?)`)
    .run(id, action, String(actorSteamId), now, now + JOB_TTL_MS, JSON.stringify(cleanParams));
  return publicJob(db.prepare("SELECT * FROM hv_management_jobs WHERE id=?").get(id));
}
// Jobs the website raises by itself (world rules #35-#46): same checks and
// queue cap as staff jobs, recorded as "system".
function queueSystemJob(action, params) {
  return queueStaffJob(action, params, "system");
}
// Kick a banned player. Only called by the ban enforcer inside the website.
function queueSystemKick(steamId, reason) {
  return queueConsoleAction({ action: "kick", params: { steamId, reason }, system: true });
}
function getJob(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) reject("Unknown job.", 404);
  expireStaleJobs();
  const row = db.prepare("SELECT * FROM hv_management_jobs WHERE id=?").get(id);
  if (!row) reject("Unknown job.", 404);
  return publicJob(row);
}
function leaseNextJob() {
  if (!writesEnabled() || !tokenConfigured()) return null;
  const live = heartbeat();
  if (!live.connected || live.snapshot?.allowTaskWrites !== true) return null;
  expireStaleJobs();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM hv_management_jobs WHERE state='queued' ORDER BY created_at_ms ASC LIMIT 1").get();
    if (!row) {
      db.exec("COMMIT");
      return null;
    }
    const leaseToken = randomBytes(24).toString("hex");
    const result = db.prepare("UPDATE hv_management_jobs SET state='running', claimed_at_ms=?, lease_token=? WHERE id=? AND state='queued'")
      .run(Date.now(), leaseToken, row.id);
    db.exec("COMMIT");
    if (!result.changes) return null;
    return { id: row.id, action: row.action, target: row.target, leaseToken,
      params: row.params_json ? JSON.parse(row.params_json) : {} };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function completeJob({ id, leaseToken, state, message }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))
    || !/^[0-9a-f]{48}$/i.test(String(leaseToken || ""))
    || !["succeeded", "failed"].includes(state)) reject("Invalid result submission.");
  const result = db.prepare(`UPDATE hv_management_jobs SET
    state=?, result_message=?, finished_at_ms=?, lease_token=NULL
    WHERE id=? AND lease_token=? AND state='running'`)
    .run(state, clampText(message, 500), Date.now(), id, leaseToken);
  if (result.changes !== 1) reject("Job lease not found or already completed.", 409);
  return true;
}

module.exports = {
  TASKS, ACTION_TARGETS, enabled, tokenConfigured, writesEnabled,
  CONSOLE_ACTIONS, queueConsoleAction, queueSystemKick, getJob, STAFF_ACTIONS, queueStaffJob, queueSystemJob,
  receiveHeartbeat, heartbeat, ownerOverview, queueAction, leaseNextJob, completeJob,
  normalizeHeartbeat,
};

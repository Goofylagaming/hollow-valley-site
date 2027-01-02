"use strict";

// Dino ladder: start small and work up to the apexes.
//
// Every species sits in a tier. Tier 1 is open to everyone. Growing tier 1
// dinosaurs to adult opens tier 2, and growing tier 2 dinosaurs opens tier 3.
// Staff choose the mode with buttons in the console (World rules):
//   off        -> nobody is limited (events);
//   optin      -> only players who joined the ladder on /world are limited;
//   compulsory -> everyone is limited.
//
// The Isle can only allow or block a species for the whole server, not per
// player, so a locked dinosaur can still be picked on the spawn screen. The
// website spots it in the live snapshot, warns the player privately, and slays
// it after the grace period. Nobody is slain unless a warning was queued.
//
// What is never slain: a dinosaur that was already alive when the rules began
// for that player, and anything first seen past MAX_NEW_GROWTH (brought out of
// storage or restored by staff). Storage is checked before the dinosaur comes
// out instead (assertCanRedeem), so a stored dinosaur is never lost.
//
// Progress is counted in every mode, but only on tiers the player has open, so
// an apex grown during an event doesn't skip the ladder.
//
// Unlock coins use the "ladder" reward key. Update the automation service before
// switching the ladder on, so a retried payout can never pay twice.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const SPECIES = require("../data/species.json");

db.exec(`
  CREATE TABLE IF NOT EXISTS ladder_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ladder_members (steam_id TEXT PRIMARY KEY, joined_at_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ladder_growth (
    steam_id TEXT NOT NULL,
    species TEXT NOT NULL,
    growth REAL NOT NULL,
    earned REAL NOT NULL DEFAULT 0,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY (steam_id, species)
  );
  CREATE TABLE IF NOT EXISTS ladder_grows (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    species TEXT NOT NULL,
    at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ladder_grows ON ladder_grows (steam_id);
  CREATE TABLE IF NOT EXISTS ladder_unlocks (
    steam_id TEXT NOT NULL,
    tier INTEGER NOT NULL,
    how TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    reward INTEGER NOT NULL DEFAULT 0,
    reward_status TEXT,
    PRIMARY KEY (steam_id, tier)
  );
  CREATE TABLE IF NOT EXISTS ladder_holds (
    life_id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    name TEXT,
    species TEXT NOT NULL,
    first_seen_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    remove_at_ms INTEGER NOT NULL,
    final_warned INTEGER NOT NULL DEFAULT 0,
    slays INTEGER NOT NULL DEFAULT 0,
    last_warn_ms INTEGER NOT NULL DEFAULT 0,
    last_slay_ms INTEGER,
    outcome TEXT
  );
`);

const name = "dinoLadder";
const MODES = ["off", "optin", "compulsory"];
const TOP_TIER = 3;
const ADULT = 0.99;          // same as the Prime "fully grown" goal
const OWN_GROWTH = 0.5;      // share of the dinosaur the player must have grown themselves
const MAX_NEW_GROWTH = 0.25; // a fresh spawn is first seen well under this
const DIED_DROP = 0.05;
const AWAY_MS = 60_000;
const AFTER_SLAY_MS = 60_000;
const PAYOUT_RETRY_MS = 10 * 60_000;

const DEFAULT_TIERS = {
  hypsilophodon: 1, dryosaurus: 1, beipiaosaurus: 1, pteranodon: 1, troodon: 1, herrerasaurus: 1, gallimimus: 1, pachycephalosaurus: 1,
  omniraptor: 2, dilophosaurus: 2, carnotaurus: 2, ceratosaurus: 2, tenontosaurus: 2, maiasaura: 2, diabloceratops: 2,
  allosaurus: 3, stegosaurus: 3, triceratops: 3, deinocheirus: 3, deinosuchus: 3, tyrannosaurus: 3,
};
const DEFAULTS = { mode: "off", modeSince: 0, need2: 1, need3: 2, graceMinutes: 3, reward2: 2000, reward3: 5000, tiers: {} };

function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
const key = (s) => String(s || "").trim().toLowerCase().replace(/^bp_/, "").replace(/_c$/, "").replace(/[^a-z]/g, "");

// ------------------------------------------------------------------ settings
function settings() {
  const out = { ...DEFAULTS };
  for (const r of db.prepare("SELECT key, value FROM ladder_settings").all()) if (r.key in DEFAULTS) out[r.key] = JSON.parse(r.value);
  return out;
}
function put(k, v) {
  db.prepare("INSERT INTO ladder_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, JSON.stringify(v));
}
function setMode(mode, now = Date.now()) {
  if (!MODES.includes(mode)) reject("Choose off, opt-in or compulsory.");
  const before = settings().mode;
  if (before === mode) return { mode, changed: false };
  put("mode", mode);
  put("modeSince", now);
  db.prepare("UPDATE ladder_holds SET outcome='cleared' WHERE outcome IS NULL").run();
  return { mode, changed: true };
}
const MODE_MESSAGES = {
  off: "The dino ladder is paused: play any dinosaur you like!",
  optin: "The dino ladder is now optional. Join it on hollowvalleyisle.com/world and work your way up to the apexes.",
  compulsory: "The dino ladder is on: start small and grow your way up to the apexes. Dinosaurs already alive are safe. See hollowvalleyisle.com/world",
};
function saveSettings(input) {
  const limits = { need2: [1, 10], need3: [1, 10], graceMinutes: [2, 15], reward2: [0, 100000], reward3: [0, 100000] };
  const clean = {};
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    if (input?.[k] === undefined) continue;
    const n = input[k] === "" || input[k] === null ? NaN : Number(input[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) reject(`Use a whole number from ${lo} to ${hi}.`);
    clean[k] = n;
  }
  for (const [k, v] of Object.entries(clean)) put(k, v);
  return settings();
}
function setTier(species, tier) {
  const k = key(species);
  if (!SPECIES.some((s) => key(s.name) === k)) reject("Choose a species from the list.");
  if (![1, 2, 3].includes(Number(tier))) reject("Choose tier 1, 2 or 3.");
  put("tiers", { ...settings().tiers, [k]: Number(tier) });
  return tierList();
}
// A species the list doesn't know (a new game update) is never limited.
function tierOf(species, s = settings()) { const k = key(species); return s.tiers[k] || DEFAULT_TIERS[k] || 1; }
function tierList(s = settings()) {
  return [1, 2, 3].map((tier) => ({
    tier, species: SPECIES.filter((x) => tierOf(x.name, s) === tier).map((x) => x.name),
    need: tier === 1 ? 0 : s[`need${tier}`], reward: tier === 1 ? 0 : s[`reward${tier}`],
  }));
}

// ------------------------------------------------------------------ players
function unlockedTier(steamId) {
  return db.prepare("SELECT MAX(tier) t FROM ladder_unlocks WHERE steam_id=? AND how<>'revoked'").get(String(steamId))?.t || 1;
}
function memberSince(steamId) { return db.prepare("SELECT joined_at_ms FROM ladder_members WHERE steam_id=?").get(String(steamId))?.joined_at_ms ?? null; }
// When the rules began for this player, or null when they don't apply.
function rulesSince(steamId, s = settings()) {
  if (s.mode === "compulsory") return s.modeSince;
  if (s.mode !== "optin") return null;
  const joined = memberSince(steamId);
  return joined === null ? null : Math.max(joined, s.modeSince);
}
function growsIn(steamId, tier, s = settings()) {
  return db.prepare("SELECT species FROM ladder_grows WHERE steam_id=?").all(String(steamId)).filter((g) => tierOf(g.species, s) === tier).length;
}
function grantTier(steamId, tier, how, { now = Date.now(), reward = 0 } = {}) {
  // A tier staff took away comes back without a second reward.
  const back = db.prepare("UPDATE ladder_unlocks SET how=?, at_ms=? WHERE steam_id=? AND tier=? AND how='revoked'").run(how, now, String(steamId), tier).changes > 0;
  if (back) return { tier, reward: 0 };
  return db.prepare("INSERT OR IGNORE INTO ladder_unlocks (steam_id, tier, how, at_ms, reward, reward_status) VALUES (?,?,?,?,?,?)")
    .run(String(steamId), tier, how, now, reward, reward > 0 ? "due" : null).changes > 0 ? { tier, reward } : null;
}
function join(user, now = Date.now()) {
  const steamId = String(user?.steam_id || "");
  if (!/^\d{17}$/.test(steamId)) reject("Link your Steam account first.", 403);
  if (settings().mode !== "optin") reject("You can only join while the ladder is opt-in.", 409);
  db.prepare("INSERT OR IGNORE INTO ladder_members (steam_id, joined_at_ms) VALUES (?,?)").run(steamId, now);
}
function leave(steamId) {
  if (settings().mode === "compulsory") reject("The ladder is on for everyone right now.", 409);
  db.prepare("DELETE FROM ladder_members WHERE steam_id=?").run(String(steamId));
  db.prepare("UPDATE ladder_holds SET outcome='cleared' WHERE steam_id=? AND outcome IS NULL").run(String(steamId));
}
// Staff set a player's tier by hand (1 takes the unlocks away again).
function setPlayerTier(steamId, tier, now = Date.now()) {
  const id = String(steamId || "").trim();
  if (!/^\d{17}$/.test(id)) reject("A valid 17-digit Steam ID is required.");
  if (![1, 2, 3].includes(Number(tier))) reject("Choose tier 1, 2 or 3.");
  for (let t = 2; t <= TOP_TIER; t++) {
    if (t <= Number(tier)) grantTier(id, t, "staff", { now });
    else db.prepare("UPDATE ladder_unlocks SET how='revoked', at_ms=? WHERE steam_id=? AND tier=?").run(now, id, t);
  }
  if (Number(tier) < TOP_TIER) for (const g of db.prepare("SELECT id, species FROM ladder_grows WHERE steam_id=?").all(id)) {
    if (tierOf(g.species) >= Number(tier)) db.prepare("DELETE FROM ladder_grows WHERE id=?").run(g.id);
  }
  return { steamId: id, tier: unlockedTier(id) };
}
function state(steamId = null) {
  const s = settings();
  const out = { mode: s.mode, graceMinutes: s.graceMinutes, tiers: tierList(s), me: null };
  if (steamId) {
    const unlocked = unlockedTier(steamId);
    const next = unlocked < TOP_TIER ? unlocked + 1 : null;
    const applies = rulesSince(steamId, s) !== null;
    out.me = {
      joined: memberSince(steamId) !== null, applies, unlocked,
      next: next ? { tier: next, done: Math.min(growsIn(steamId, unlocked, s), s[`need${next}`]), need: s[`need${next}`] } : null,
      locked: applies ? out.tiers.filter((t) => t.tier > unlocked).flatMap((t) => t.species) : [],
    };
  }
  return out;
}

// ------------------------------------------------------------------ storage
function limits(steamId) { return rulesSince(steamId) !== null; }
function assertCanRedeem(steamId, species, now = Date.now()) {
  const s = settings();
  if (rulesSince(steamId, s) === null) return;
  const tier = tierOf(species, s);
  if (tier > unlockedTier(steamId)) reject(`${species} is tier ${tier} on the dino ladder and you haven't unlocked it yet. It stays safe in storage. See your progress on the World page.`, 403);
  // A removal already on its way could hit the dinosaur coming out of storage.
  const due = db.prepare(`SELECT 1 FROM ladder_holds WHERE steam_id=? AND
    ((outcome IS NULL AND last_seen_ms>=? AND remove_at_ms<=?) OR last_slay_ms>=?)`).get(String(steamId), now - AWAY_MS, now + 45_000, now - 120_000);
  if (due) reject("Your locked dinosaur is being removed right now. Try again in two minutes.", 409);
}

// ------------------------------------------------------------------ growth
// Growth other than the player's own (bought, restored) arrives as a jump.
const maxStep = (gapMs) => 0.05 + 0.05 * Math.min(60, Math.max(0, gapMs) / 60_000);

// Dinosaurs grown before the ladder existed, from the lives already recorded.
function seedHistory(now) {
  if (db.prepare("SELECT 1 FROM ladder_settings WHERE key='seeded'").get()) return 0;
  const lives = db.prepare("SELECT * FROM world_lives WHERE last_growth>=? AND last_growth-first_growth>=?").all(ADULT, OWN_GROWTH);
  const best = new Map();
  const s = settings();
  for (const l of lives) {
    db.prepare("INSERT OR IGNORE INTO ladder_grows (id, steam_id, species, at_ms) VALUES (?,?,?,?)").run(l.id, l.steam_id, l.species || "", l.last_seen_ms);
    best.set(l.steam_id, Math.max(best.get(l.steam_id) || 1, tierOf(l.species, s)));
  }
  for (const [steamId, tier] of best) {
    for (let t = 2; t <= tier; t++) grantTier(steamId, t, "history", { now });
    openNext(steamId, s, now, "history");
  }
  put("seeded", now);
  return lives.length;
}
function openNext(steamId, s, now, how, pays = false) {
  const opened = [];
  for (let t = unlockedTier(steamId) + 1; t <= TOP_TIER; t++) {
    if (growsIn(steamId, t - 1, s) < s[`need${t}`]) break;
    const reward = pays ? s[`reward${t}`] : 0;
    const got = grantTier(steamId, t, how, { now, reward });
    if (got) opened.push(got);
  }
  return opened;
}
function trackGrowth(c, s, now, actions) {
  if (c.growth === null || !c.species) return;
  const species = key(c.species);
  const row = db.prepare("SELECT * FROM ladder_growth WHERE steam_id=? AND species=?").get(c.steamId, species);
  let earned;
  if (!row) earned = Math.max(0, c.growth - (c.life?.first_growth ?? c.growth));
  else {
    const delta = c.growth - row.growth;
    if (delta < -DIED_DROP) earned = 0;
    else earned = row.earned + (delta > 0 && delta <= maxStep(now - row.at_ms) ? delta : 0);
  }
  const grown = c.growth >= ADULT && earned >= OWN_GROWTH && tierOf(species, s) <= unlockedTier(c.steamId);
  db.prepare(`INSERT INTO ladder_growth (steam_id, species, growth, earned, at_ms) VALUES (?,?,?,?,?)
    ON CONFLICT(steam_id, species) DO UPDATE SET growth=excluded.growth, earned=excluded.earned, at_ms=excluded.at_ms`)
    .run(c.steamId, species, c.growth, grown ? 0 : earned, now);
  if (!grown) return;
  db.prepare("INSERT INTO ladder_grows (id, steam_id, species, at_ms) VALUES (?,?,?,?)").run(randomUUID(), c.steamId, species, now);
  const applies = rulesSince(c.steamId, s) !== null;
  const opened = openNext(c.steamId, s, now, "grown", applies);
  if (!applies) return;
  for (const o of opened) {
    actions?.message(c.steamId, `You've unlocked tier ${o.tier} on the dino ladder${o.reward ? ` and earned ${o.reward} Valley Coin` : ""}! See what you can play on hollowvalleyisle.com/world`);
  }
}

// ------------------------------------------------------------------ enforcement
function enforce(c, s, now, actions) {
  const hold = db.prepare("SELECT * FROM ladder_holds WHERE life_id=?").get(c.life.id);
  const since = rulesSince(c.steamId, s);
  const locked = since !== null && c.life.started_at_ms >= since && c.life.first_growth !== null && c.life.first_growth <= MAX_NEW_GROWTH
    && tierOf(c.species, s) > unlockedTier(c.steamId);
  if (!locked) {
    if (hold && !hold.outcome) db.prepare("UPDATE ladder_holds SET outcome='cleared' WHERE life_id=?").run(c.life.id);
    return null;
  }
  const warn = (minutes) => actions?.message(c.steamId, `${c.species} is locked for you on the dino ladder. Switch to a smaller dinosaur within ${minutes} min or this one is removed. Unlocks: hollowvalleyisle.com/world`);
  // First sighting, or a hold cleared by a rule change that applies again.
  if (!hold || hold.outcome === "cleared") {
    if (!warn(s.graceMinutes)) return null; // not warned: try again next sample
    db.prepare(`INSERT INTO ladder_holds (life_id, steam_id, name, species, first_seen_ms, last_seen_ms, remove_at_ms, last_warn_ms) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(life_id) DO UPDATE SET outcome=NULL, last_seen_ms=excluded.last_seen_ms, remove_at_ms=excluded.remove_at_ms, last_warn_ms=excluded.last_warn_ms, final_warned=0, slays=0, last_slay_ms=NULL`)
      .run(c.life.id, c.steamId, c.name, c.species, now, now, now + s.graceMinutes * 60_000, now);
    return "warned";
  }
  if (hold.outcome) return null;
  // They logged out and came back: warn again, with at least a minute left.
  if (now - hold.last_seen_ms > AWAY_MS) {
    if (!warn(1)) return null;
    db.prepare("UPDATE ladder_holds SET last_seen_ms=?, remove_at_ms=MAX(remove_at_ms, ?), final_warned=1, last_warn_ms=? WHERE life_id=?").run(now, now + 60_000, now, c.life.id);
    return "warned";
  }
  db.prepare("UPDATE ladder_holds SET last_seen_ms=? WHERE life_id=?").run(now, c.life.id);
  // Still here after a removal: either it didn't work, or they picked the same
  // species again straight away. Warn and give the full time again.
  if (hold.last_slay_ms > hold.last_warn_ms) {
    if (now - hold.last_slay_ms < AFTER_SLAY_MS || !warn(s.graceMinutes)) return null;
    db.prepare("UPDATE ladder_holds SET remove_at_ms=?, final_warned=0, last_warn_ms=? WHERE life_id=?").run(now + s.graceMinutes * 60_000, now, c.life.id);
    return "warned";
  }
  if (now < hold.remove_at_ms) {
    if (!hold.final_warned && hold.remove_at_ms - now <= 60_000 && warn(1)) db.prepare("UPDATE ladder_holds SET final_warned=1 WHERE life_id=?").run(c.life.id);
    return null;
  }
  if (!actions?.slay(c.steamId)) return null; // agent offline: try again next sample
  db.prepare("UPDATE ladder_holds SET slays=slays+1, last_slay_ms=? WHERE life_id=?").run(now, c.life.id);
  return "slain";
}

let lastPayout = 0;
async function payRewards(credit, now = Date.now()) {
  if (typeof credit !== "function") return;
  const due = db.prepare("SELECT * FROM ladder_unlocks WHERE reward>0 AND reward_status IN ('due','failed') LIMIT 20").all();
  if (!due.length || (now - lastPayout < PAYOUT_RETRY_MS && !due.some((r) => r.reward_status === "due"))) return;
  lastPayout = now;
  for (const r of due) {
    let status = "paid";
    try { await credit({ steamId: r.steam_id, amount: r.reward, rewardKey: `ladder:${r.tier}:${r.steam_id}` }); }
    catch (error) { status = "failed"; console.warn("[ladder] reward:", error.message); }
    db.prepare("UPDATE ladder_unlocks SET reward_status=? WHERE steam_id=? AND tier=?").run(status, r.steam_id, r.tier);
  }
}

async function observe(ctx) {
  const s = settings();
  const { now, actions } = ctx;
  seedHistory(now);
  const warned = []; const slain = [];
  for (const c of ctx.chars) {
    if (!c.life || !c.species) continue;
    trackGrowth(c, s, now, actions);
    const did = enforce(c, s, now, actions);
    if (did === "warned") warned.push(c.steamId);
    if (did === "slain") slain.push(c.steamId);
  }
  // A dinosaur that is gone was switched by the player, or removed by us.
  db.prepare(`UPDATE ladder_holds SET outcome=CASE WHEN slays>0 THEN 'removed' ELSE 'switched' END
    WHERE outcome IS NULL AND life_id IN (SELECT id FROM world_lives WHERE ended_at_ms IS NOT NULL)`).run();
  await payRewards(actions?.credit, now);
  return { warned, slain };
}

function staffList(limit = 30) {
  return {
    members: db.prepare("SELECT COUNT(*) n FROM ladder_members").get().n,
    unlocked: [2, 3].map((t) => ({ tier: t, players: db.prepare("SELECT COUNT(*) n FROM ladder_unlocks WHERE tier=? AND how<>'revoked'").get(t).n })),
    unpaid: db.prepare("SELECT COUNT(*) n FROM ladder_unlocks WHERE reward_status='failed'").get().n,
    holds: db.prepare("SELECT * FROM ladder_holds ORDER BY first_seen_ms DESC LIMIT ?").all(limit).map((h) => ({
      steamId: h.steam_id, name: h.name, species: h.species, at: new Date(h.first_seen_ms).toISOString(),
      outcome: h.outcome || (h.slays ? "removed" : "warned"), removals: h.slays,
    })),
  };
}

module.exports = { name, MODES, MODE_MESSAGES, settings, setMode, saveSettings, setTier, tierOf, tierList, state, join, leave, setPlayerTier,
  unlockedTier, limits, assertCanRedeem, observe, staffList };

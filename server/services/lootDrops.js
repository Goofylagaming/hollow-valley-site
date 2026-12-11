"use strict";

// Map loot drops (roadmap #51).
//
// A drop is a prize at a spot on the map. Staff with events.loot place one
// (at a named region or exact Lat/Long), or LOOT_DROPS_AUTO_MINUTES places one
// at a random region on a timer. The live map and /api/loot-drops show where
// it is. The first dinosaur seen within LOOT_DROP_RADIUS (Lat/Long units,
// 1 = 1000 world units, default 3) of the spot claims it, and its owner gets
// the drop's Valley Coin once (reward key loot:<dropId>).
//
// Positions come from the server status snapshot the live map already uses.
// Unclaimed drops expire after LOOT_DROP_MINUTES (default 30).
//
// Off unless LOOT_DROPS_ENABLED=1.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const { REGIONS, toLatLong, fromRconLocation, project, gridCell } = require("../evrimaMap");

db.exec(`
  CREATE TABLE IF NOT EXISTS loot_drops (
    id TEXT PRIMARY KEY,
    region TEXT,
    lat REAL NOT NULL,
    long REAL NOT NULL,
    coins INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active','claimed','expired','cancelled')),
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    claimed_by TEXT,
    claimed_name TEXT,
    claimed_species TEXT,
    claimed_at_ms INTEGER,
    reward_status TEXT CHECK (reward_status IN ('pending','paid','failed')),
    reward_error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_loot_drops_status ON loot_drops (status, created_at_ms DESC);
`);

function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

function config(env = process.env) {
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  return {
    enabled: env.LOOT_DROPS_ENABLED === "1",
    radius: num(env.LOOT_DROP_RADIUS, 3, 0.5, 20),
    minutes: num(env.LOOT_DROP_MINUTES, 30, 5, 240),
    coins: Math.round(num(env.LOOT_DROP_COINS, 500, 10, 10000)),
    autoMinutes: num(env.LOOT_DROPS_AUTO_MINUTES, 0, 0, 1440),
    maxActive: Math.round(num(env.LOOT_DROPS_MAX_ACTIVE, 3, 1, 10)),
    announce: env.LOOT_DROPS_ANNOUNCE === "1",
    // LOOT_DROP_CARCASS=1: also leave a real carcass at the spot (VPS agent + BodyDrop).
    carcass: env.LOOT_DROP_CARCASS === "1",
    // LOOT_DROP_GUARDS=1: also spawn a wild AI pack guarding the spot (EventAI lootguard).
    guards: env.LOOT_DROP_GUARDS === "1",
  };
}

function publicDrop(row) {
  return {
    id: row.id,
    region: row.region,
    coords: { lat: row.lat, long: row.long },
    position: project(row.lat * 1000, row.long * 1000),
    coins: row.coins,
    status: row.status,
    expiresAt: new Date(row.expires_at_ms).toISOString(),
    claimedBy: row.status === "claimed" ? row.claimed_name : null,
    claimedSpecies: row.status === "claimed" ? row.claimed_species : null,
    claimedAt: row.claimed_at_ms ? new Date(row.claimed_at_ms).toISOString() : null,
  };
}

function expire(now = Date.now()) {
  db.prepare("UPDATE loot_drops SET status='expired' WHERE status='active' AND expires_at_ms<=?").run(now);
}

function list({ now = Date.now() } = {}) {
  expire(now);
  const active = db.prepare("SELECT * FROM loot_drops WHERE status='active' ORDER BY created_at_ms").all();
  const recent = db.prepare("SELECT * FROM loot_drops WHERE status='claimed' ORDER BY claimed_at_ms DESC LIMIT 10").all();
  return { active: active.map(publicDrop), recentClaims: recent.map(publicDrop) };
}

function place({ region = null, lat = null, long = null, coins = null, by, random = Math.random }, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) reject("Loot drops are switched off.", 404);
  expire(now);
  const active = db.prepare("SELECT COUNT(*) AS n FROM loot_drops WHERE status='active'").get().n;
  if (active >= cfg.maxActive) reject(`There are already ${active} active drops.`, 409);
  let spot;
  if (lat != null || long != null) {
    const a = Number(lat); const b = Number(long);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 600 || Math.abs(b) > 600) reject("Lat/Long must be numbers between -600 and 600.");
    spot = { region: null, lat: a, long: b };
  } else {
    const anchor = region ? REGIONS.find(([name]) => name.toLowerCase() === String(region).toLowerCase()) : REGIONS[Math.floor(random() * REGIONS.length)];
    if (!anchor) reject("Unknown region.");
    // Scatter around the region's anchor so the spot isn't the same every time.
    spot = { region: anchor[0], lat: anchor[1] + Math.round((random() - 0.5) * 8), long: anchor[2] + Math.round((random() - 0.5) * 8) };
  }
  const amount = coins == null ? cfg.coins : Number(coins);
  if (!Number.isSafeInteger(amount) || amount < 10 || amount > 10000) reject("Coins must be 10 to 10,000.");
  const id = randomUUID();
  db.prepare(`INSERT INTO loot_drops (id, region, lat, long, coins, status, created_by, created_at_ms, expires_at_ms)
    VALUES (?,?,?,?,?,'active',?,?,?)`).run(id, spot.region, spot.lat, spot.long, amount, String(by || "system"), now, now + cfg.minutes * 60_000);
  return publicDrop(db.prepare("SELECT * FROM loot_drops WHERE id=?").get(id));
}

function cancel(id) {
  const r = db.prepare("UPDATE loot_drops SET status='cancelled' WHERE id=? AND status='active'").run(String(id));
  if (!r.changes) reject("That drop isn't active.", 404);
}

// One pass: expire old drops, then give each active drop to the closest
// dinosaur inside the radius. Returns the drops claimed this pass.
async function tick({ characters = [], now = Date.now(), env = process.env, credit } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return [];
  expire(now);
  const claimed = [];
  const spots = (Array.isArray(characters) ? characters : []).map((c) => {
    const { x, y } = fromRconLocation(c?.location);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !/^\d{17}$/.test(String(c?.steamId || ""))) return null;
    return { steamId: String(c.steamId), name: String(c.name || "A survivor").slice(0, 40), species: String(c.species || "").slice(0, 40), lat: x / 1000, long: y / 1000 };
  }).filter(Boolean);
  for (const drop of db.prepare("SELECT * FROM loot_drops WHERE status='active' ORDER BY created_at_ms").all()) {
    let best = null;
    for (const s of spots) {
      const d = Math.hypot(s.lat - drop.lat, s.long - drop.long);
      if (d <= cfg.radius && (!best || d < best.d)) best = { ...s, d };
    }
    if (!best) continue;
    const won = db.prepare(`UPDATE loot_drops SET status='claimed', claimed_by=?, claimed_name=?, claimed_species=?, claimed_at_ms=?, reward_status='pending'
      WHERE id=? AND status='active'`).run(best.steamId, best.name, best.species, now, drop.id);
    if (!won.changes) continue;
    claimed.push({ id: drop.id, steamId: best.steamId, name: best.name, coins: drop.coins });
  }
  await payPending(credit);
  return claimed;
}

// Pay claimed drops (and retry failed ones): the reward key makes a repeat safe.
async function payPending(credit) {
  if (typeof credit !== "function") return;
  for (const row of db.prepare("SELECT * FROM loot_drops WHERE status='claimed' AND reward_status IN ('pending','failed') LIMIT 20").all()) {
    try {
      await credit({ steamId: row.claimed_by, amount: row.coins, rewardKey: `loot:${row.id}` });
      db.prepare("UPDATE loot_drops SET reward_status='paid', reward_error=NULL WHERE id=?").run(row.id);
    } catch (error) {
      db.prepare("UPDATE loot_drops SET reward_status='failed', reward_error=? WHERE id=?").run(String(error.message).slice(0, 200), row.id);
    }
  }
}

// In-game text for a new drop. Players can read Lat/Long on the in-game map,
// so give the exact spot, not just the region name.
function dropMessage(drop, cfg = config()) {
  const lat = Math.round(drop.coords.lat), long = Math.round(drop.coords.long);
  const cell = gridCell(lat * 1000, long * 1000);
  const where = drop.region ? ` near ${drop.region}` : "";
  return `LOOT DROP at ${cell ? cell + " " : ""}(Lat ${lat}, Long ${long})${where}! ` +
    `${drop.coins} Valley Coin to the first dinosaur there. ${Math.round(cfg.minutes)} min to claim.`;
}

const CARCASS_SPECIES = ["Triceratops", "Stegosaurus", "Maiasaura", "Tenontosaurus", "Diabloceratops", "Pachycephalosaurus"];

// The console job that puts a carcass at a drop. Lat/Long are world units / 1000.
function carcassJob(drop, random = Math.random) {
  return {
    action: "loot_carcass",
    params: {
      x: Math.round(drop.coords.lat * 1000),
      y: Math.round(drop.coords.long * 1000),
      species: CARCASS_SPECIES[Math.floor(random() * CARCASS_SPECIES.length)],
      growth: 1,
    },
    system: true,
  };
}

function guardJob(drop) {
  return { action: "loot_guard", params: { x: Math.round(drop.coords.lat * 1000), y: Math.round(drop.coords.long * 1000) }, system: true };
}

function start({ credit, announce, queueAction, intervalMs = 15_000, env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled) return null;
  const status = require("./serverStatus");
  let lastAuto = Date.now();
  const timer = setInterval(async () => {
    try {
      const state = status.getState();
      // Only drop loot when someone is on to chase it: a drop placed on an
      // empty server just expires unseen.
      const playersOn = Array.isArray(state.players) ? state.players.length : 0;
      if (cfg.autoMinutes > 0 && state.online && playersOn > 0 && Date.now() - lastAuto >= cfg.autoMinutes * 60_000) {
        lastAuto = Date.now();
        try {
          const drop = place({ by: "system" }, { env });
          if (cfg.announce && announce) announce(dropMessage(drop, cfg));
          if (cfg.carcass && queueAction) {
            try { queueAction(carcassJob(drop)); } catch (error) { console.warn("[loot] carcass:", error.message); }
          }
          if (cfg.guards && queueAction) {
            try { queueAction(guardJob(drop)); } catch (error) { console.warn("[loot] guards:", error.message); }
          }
        } catch (error) { if (error.status !== 409) console.warn("[loot]", error.message); }
      }
      const won = await tick({ characters: state.characters, env, credit });
      if (cfg.announce && announce) for (const w of won) announce(`${w.name} grabbed the loot drop for ${w.coins} Valley Coin!`);
    } catch (error) { console.warn("[loot]", error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { config, list, place, cancel, tick, start, publicDrop, dropMessage, carcassJob, guardJob, CARCASS_SPECIES };

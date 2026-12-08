"use strict";

// Zones (roadmap #43). ZONES_ENABLED=1.
//
// Staff draw circles on the map (centre in Live Map Lat/Long, radius in
// metres). Each zone has a kind:
//  - safe: no fighting. Players get a private note when they enter. A hit in
//    the zone where another player was close (from the #39 damage log) is
//    flagged for staff, with both names.
//  - sanctuary: a resting area. Same as safe, and carnivores (any species in
//    ZONE_CARNIVORES) get told to move on when they enter.
// Every zone can also have a camping limit in minutes: after that long inside,
// a player is warned, and if still there ZONE_CAMP_GRACE_MINUTES (default 5)
// later, staff get a camping flag. Nobody is moved or killed automatically.
//
// Zones show on the Live Map and on /world.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");
const { project, nearestRegion, BOUNDS } = require("../evrimaMap");

db.exec(`
  CREATE TABLE IF NOT EXISTS world_zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('safe','sanctuary')),
    lat REAL NOT NULL,
    long REAL NOT NULL,
    radius_m REAL NOT NULL,
    camp_minutes INTEGER,
    rules TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS zone_presence (
    steam_id TEXT PRIMARY KEY,
    zone_id TEXT NOT NULL,
    since_ms INTEGER NOT NULL,
    warned INTEGER NOT NULL DEFAULT 0,
    flagged INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS zone_flags (
    id TEXT PRIMARY KEY,
    zone_id TEXT NOT NULL,
    zone_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fight','camping')),
    steam_id TEXT NOT NULL,
    name TEXT,
    other_steam_id TEXT,
    other_name TEXT,
    detail TEXT,
    at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    reviewed_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_zone_flags_time ON zone_flags (at_ms DESC);
`);

const name = "zones";
const DEFAULT_CARNIVORES = "Tyrannosaurus,Allosaurus,Carnotaurus,Ceratosaurus,Deinosuchus,Dilophosaurus,Herrerasaurus,Omniraptor,Pteranodon,Troodon,Velociraptor";
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.ZONES_ENABLED === "1",
    graceMinutes: num(env.ZONE_CAMP_GRACE_MINUTES, 5, 1, 60),
    carnivores: String(env.ZONE_CARNIVORES || DEFAULT_CARNIVORES).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  };
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

function publicZone(r) {
  return {
    id: r.id, name: r.name, kind: r.kind, coords: { lat: r.lat, long: r.long }, radiusM: r.radius_m,
    // Map position and size as fractions of the map image (the Live Map is 1000 x 1000 lat/long units wide).
    position: project(r.lat * 1000, r.long * 1000), radiusFraction: (r.radius_m * 100) / (BOUNDS.maxX - BOUNDS.minX),
    campMinutes: r.camp_minutes, rules: r.rules || "", region: nearestRegion(r.lat * 1000, r.long * 1000),
  };
}
function activeZones() { return db.prepare("SELECT * FROM world_zones WHERE active=1 ORDER BY name").all(); }
function list() { return activeZones().map(publicZone); }

function save({ id = null, name: label, kind, lat, long, radiusM, campMinutes = null, rules = "", by }) {
  const zname = String(label || "").replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (zname.length < 2 || zname.length > 40) reject("Name must be 2 to 40 characters.");
  if (!["safe", "sanctuary"].includes(kind)) reject("Choose safe or sanctuary.");
  const a = Number(lat); const b = Number(long); const r = Number(radiusM);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 600 || Math.abs(b) > 600) reject("Lat/Long must be numbers between -600 and 600.");
  if (!Number.isFinite(r) || r < 20 || r > 2000) reject("Radius must be 20 to 2,000 m.");
  const camp = campMinutes === null || campMinutes === "" ? null : Number(campMinutes);
  if (camp !== null && (!Number.isInteger(camp) || camp < 5 || camp > 600)) reject("Camping limit must be 5 to 600 minutes, or empty for none.");
  const text = String(rules || "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 300);
  if (id) {
    const ok = db.prepare("UPDATE world_zones SET name=?, kind=?, lat=?, long=?, radius_m=?, camp_minutes=?, rules=? WHERE id=? AND active=1").run(zname, kind, a, b, r, camp, text, String(id));
    if (!ok.changes) reject("That zone doesn't exist.", 404);
    return publicZone(db.prepare("SELECT * FROM world_zones WHERE id=?").get(String(id)));
  }
  if (activeZones().length >= 30) reject("There are already 30 zones.", 409);
  const zid = randomUUID();
  db.prepare("INSERT INTO world_zones (id, name, kind, lat, long, radius_m, camp_minutes, rules, created_by, created_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(zid, zname, kind, a, b, r, camp, text, String(by || "staff"), Date.now());
  return publicZone(db.prepare("SELECT * FROM world_zones WHERE id=?").get(zid));
}
function remove(id) {
  const r = db.prepare("UPDATE world_zones SET active=0 WHERE id=? AND active=1").run(String(id));
  if (!r.changes) reject("That zone doesn't exist.", 404);
  db.prepare("DELETE FROM zone_presence WHERE zone_id=?").run(String(id));
}

// The zone a normalized character stands in (smallest first if they overlap).
function zoneAt(c, zones = activeZones()) {
  if (!Number.isFinite(c?.lat) || !Number.isFinite(c?.long)) return null;
  let best = null;
  for (const z of zones) {
    const metres = Math.hypot(c.lat - z.lat, c.long - z.long) * 10;
    if (metres <= z.radius_m && (!best || z.radius_m < best.radius_m)) best = z;
  }
  return best;
}

function addFlag(z, kind, c, other, detail, now) {
  const recent = db.prepare("SELECT 1 FROM zone_flags WHERE zone_id=? AND kind=? AND steam_id=? AND at_ms>=?").get(z.id, kind, c.steamId, now - 10 * 60_000);
  if (recent) return false;
  db.prepare("INSERT INTO zone_flags (id, zone_id, zone_name, kind, steam_id, name, other_steam_id, other_name, detail, at_ms) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), z.id, z.name, kind, c.steamId, c.name, other?.steamId || null, other?.name || null, String(detail).slice(0, 200), now);
  return true;
}

function observe(ctx) {
  const cfg = config(ctx.env);
  if (!cfg.enabled) return { entered: [], flags: 0 };
  const zones = activeZones();
  const entered = [];
  let flags = 0;
  const here = new Set();
  for (const c of ctx.chars) {
    const z = zoneAt(c, zones);
    if (!z) continue;
    here.add(c.steamId);
    const row = db.prepare("SELECT * FROM zone_presence WHERE steam_id=?").get(c.steamId);
    if (!row || row.zone_id !== z.id) {
      db.prepare("INSERT INTO zone_presence (steam_id, zone_id, since_ms) VALUES (?,?,?) ON CONFLICT(steam_id) DO UPDATE SET zone_id=excluded.zone_id, since_ms=excluded.since_ms, warned=0, flagged=0")
        .run(c.steamId, z.id, ctx.now);
      entered.push({ steamId: c.steamId, zone: z.name });
      const carn = z.kind === "sanctuary" && c.species && cfg.carnivores.includes(c.species.toLowerCase());
      const camp = z.camp_minutes ? ` Stay at most ${z.camp_minutes} minutes.` : "";
      ctx.actions?.message(c.steamId, carn
        ? `You entered ${z.name}, a sanctuary. Carnivores please move on: no hunting here.${camp}`
        : `You entered ${z.name}, a ${z.kind} zone: no fighting.${camp}${z.rules ? " " + z.rules : ""}`.slice(0, 200));
      continue;
    }
    if (!z.camp_minutes) continue;
    const inside = ctx.now - row.since_ms;
    if (!row.warned && inside >= z.camp_minutes * 60_000) {
      ctx.actions?.message(c.steamId, `You've been in ${z.name} for ${z.camp_minutes} minutes. Please move on within ${cfg.graceMinutes} minutes.`);
      db.prepare("UPDATE zone_presence SET warned=1 WHERE steam_id=?").run(c.steamId);
    } else if (row.warned && !row.flagged && inside >= (z.camp_minutes + cfg.graceMinutes) * 60_000) {
      if (addFlag(z, "camping", c, null, `In ${z.name} for ${Math.round(inside / 60_000)} minutes as ${c.species || "?"}.`, ctx.now)) flags++;
      db.prepare("UPDATE zone_presence SET flagged=1 WHERE steam_id=?").run(c.steamId);
    }
  }
  const gone = db.prepare("SELECT steam_id FROM zone_presence").all().map((r) => r.steam_id).filter((id) => !here.has(id));
  for (const id of gone) db.prepare("DELETE FROM zone_presence WHERE steam_id=?").run(id);
  // Fights: hits the damage log saw this tick inside a zone, with a player close by.
  for (const hit of ctx.hits || []) {
    if (!hit.attacker || hit.attacker.m > 25) continue;
    const z = zoneAt(hit.victim, zones);
    if (!z) continue;
    if (addFlag(z, "fight", hit.victim, hit.attacker, `${hit.victim.name} lost ${Math.round(hit.lost)} health with ${hit.attacker.name} (${hit.attacker.species || "?"}) ${hit.attacker.m} m away.`, ctx.now)) flags++;
  }
  return { entered, flags };
}

function listFlags({ open = true, limit = 100 } = {}) {
  return db.prepare(`SELECT * FROM zone_flags ${open ? "WHERE reviewed_at_ms IS NULL" : ""} ORDER BY at_ms DESC LIMIT ?`).all(Math.min(500, limit)).map((r) => ({
    id: r.id, zone: r.zone_name, kind: r.kind, steamId: r.steam_id, name: r.name, otherSteamId: r.other_steam_id, otherName: r.other_name,
    detail: r.detail, at: new Date(r.at_ms).toISOString(), reviewed: Boolean(r.reviewed_at_ms),
  }));
}
function reviewFlag(id, by) {
  const r = db.prepare("UPDATE zone_flags SET reviewed_by=?, reviewed_at_ms=? WHERE id=? AND reviewed_at_ms IS NULL").run(String(by), Date.now(), String(id));
  if (!r.changes) reject("That flag is already reviewed or doesn't exist.", 404);
}

module.exports = { name, config, list, save, remove, zoneAt, observe, listFlags, reviewFlag, publicZone };

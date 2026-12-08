"use strict";

// Species caps and apex queue (roadmap #42). SPECIES_CAPS_ENABLED=1.
//
// Staff set a limit per species in the console (for example Tyrannosaurus 3).
// The Isle has no built-in per-species limit, so the website counts live
// dinosaurs from each sample and handles new dinosaurs only: anyone already
// playing a species when a cap is set or lowered keeps it.
//
// The apex queue: when a capped species is full, players join its queue on
// /world. When a slot frees, the first player in the queue gets a reservation
// for SPECIES_CAPS_RESERVE_MINUTES (default 20) and a private message if
// online. Reserved slots count as taken for everyone else.
//
// A brand new dinosaur of a full species without a reservation gets a private
// warning. With SPECIES_CAPS_ENFORCE=1 it is also slain after
// SPECIES_CAPS_GRACE_MINUTES (default 2) if the species is still full, so the
// player can pick something else. Without it, staff only see an over-cap list.
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS species_caps (
    species TEXT PRIMARY KEY,
    cap INTEGER NOT NULL CHECK (cap >= 0 AND cap <= 200),
    updated_by TEXT,
    updated_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS species_queue (
    species TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    name TEXT,
    joined_at_ms INTEGER NOT NULL,
    reserved_until_ms INTEGER,
    PRIMARY KEY (species, steam_id)
  );
  CREATE TABLE IF NOT EXISTS species_over_cap (
    life_id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    name TEXT,
    species TEXT NOT NULL,
    seen_at_ms INTEGER NOT NULL,
    slain_at_ms INTEGER,
    cleared_at_ms INTEGER
  );
`);

const name = "speciesCaps";
function num(v, d, lo, hi) { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : d; }
function config(env = process.env) {
  return {
    enabled: env.SPECIES_CAPS_ENABLED === "1",
    enforce: env.SPECIES_CAPS_ENFORCE === "1",
    reserveMinutes: num(env.SPECIES_CAPS_RESERVE_MINUTES, 20, 5, 120),
    graceMinutes: num(env.SPECIES_CAPS_GRACE_MINUTES, 2, 1, 30),
  };
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
const key = (s) => String(s || "").trim().toLowerCase();

function caps() { return db.prepare("SELECT * FROM species_caps ORDER BY species").all(); }
function capFor(species) { return db.prepare("SELECT * FROM species_caps WHERE lower(species)=?").get(key(species)) || null; }

function setCap(species, cap, by) {
  const s = String(species || "").replace(/[^A-Za-z ]/g, "").trim();
  if (s.length < 3 || s.length > 40) reject("Choose a species.");
  if (cap === null || cap === "") {
    db.prepare("DELETE FROM species_caps WHERE lower(species)=?").run(key(s));
    db.prepare("DELETE FROM species_queue WHERE lower(species)=?").run(key(s));
    return null;
  }
  const n = Number(cap);
  if (!Number.isInteger(n) || n < 0 || n > 200) reject("A cap is a whole number from 0 to 200.");
  db.prepare("INSERT INTO species_caps (species, cap, updated_by, updated_at_ms) VALUES (?,?,?,?) ON CONFLICT(species) DO UPDATE SET cap=excluded.cap, updated_by=excluded.updated_by, updated_at_ms=excluded.updated_at_ms")
    .run(s, n, String(by || "staff"), Date.now());
  return capFor(s);
}

function counts(chars) {
  const m = new Map();
  for (const c of chars || []) if (c?.species) m.set(key(c.species), (m.get(key(c.species)) || 0) + 1);
  return m;
}
function reservations(species, now) {
  return db.prepare("SELECT * FROM species_queue WHERE lower(species)=? AND reserved_until_ms>?").all(key(species), now);
}

// Public board: every capped species with live count, queue length and your place.
let lastCounts = new Map();
function board(steamId = null, now = Date.now()) {
  return caps().map((c) => {
    const queue = db.prepare("SELECT * FROM species_queue WHERE lower(species)=? ORDER BY joined_at_ms").all(key(c.species));
    const mine = steamId ? queue.findIndex((q) => q.steam_id === steamId) : -1;
    const reserved = queue.filter((q) => q.reserved_until_ms > now).length;
    const me = mine >= 0 ? queue[mine] : null;
    return {
      species: c.species, cap: c.cap, live: lastCounts.get(key(c.species)) || 0, reserved,
      queueLength: queue.length,
      myPlace: mine >= 0 ? mine + 1 : null,
      myReservationUntil: me?.reserved_until_ms > now ? new Date(me.reserved_until_ms).toISOString() : null,
    };
  });
}

function join(species, user, { env = process.env } = {}) {
  if (!config(env).enabled) reject("Species caps are switched off.", 404);
  const c = capFor(species);
  if (!c) reject("That species has no cap, so there's no queue. Just play it.", 404);
  const steamId = String(user?.steam_id || "");
  if (!/^\d{17}$/.test(steamId)) reject("Link your Steam account first.", 403);
  db.prepare("DELETE FROM species_queue WHERE steam_id=? AND lower(species)<>?").run(steamId, key(c.species));
  db.prepare("INSERT OR IGNORE INTO species_queue (species, steam_id, name, joined_at_ms) VALUES (?,?,?,?)")
    .run(c.species, steamId, String(user.username || "Player").slice(0, 40), Date.now());
  return board(steamId).find((b) => b.species === c.species);
}
function leave(steamId) {
  db.prepare("DELETE FROM species_queue WHERE steam_id=?").run(String(steamId));
}

function observe(ctx) {
  const cfg = config(ctx.env);
  lastCounts = counts(ctx.chars);
  if (!cfg.enabled) return { warned: [], slain: [], offered: [] };
  const now = ctx.now;
  const warned = []; const slain = []; const offered = [];
  // A reservation that ran out unused is dropped: the player can join again.
  db.prepare("DELETE FROM species_queue WHERE reserved_until_ms IS NOT NULL AND reserved_until_ms<=?").run(now);
  for (const c of caps()) {
    const live = lastCounts.get(key(c.species)) || 0;
    // New dinosaurs of this species.
    for (const ch of ctx.chars.filter((x) => x.newLife && key(x.species) === key(c.species))) {
      const mine = db.prepare("SELECT * FROM species_queue WHERE lower(species)=? AND steam_id=? AND reserved_until_ms>?").get(key(c.species), ch.steamId, now);
      if (mine) { db.prepare("DELETE FROM species_queue WHERE species=? AND steam_id=?").run(mine.species, ch.steamId); continue; }
      const othersReserved = reservations(c.species, now).filter((r) => r.steam_id !== ch.steamId).length;
      if (live + othersReserved <= c.cap) continue;
      db.prepare("INSERT OR IGNORE INTO species_over_cap (life_id, steam_id, name, species, seen_at_ms) VALUES (?,?,?,?,?)").run(ch.life.id, ch.steamId, ch.name, c.species, now);
      ctx.actions?.message(ch.steamId, cfg.enforce
        ? `${c.species} is full (${c.cap}). Pick another dinosaur or join the queue on hollowvalleyisle.com/world. This one is removed in ${cfg.graceMinutes} min if no slot frees.`
        : `${c.species} is full (${c.cap}). Please pick another dinosaur, or join the queue on hollowvalleyisle.com/world.`);
      warned.push(ch.steamId);
    }
    // Over-cap dinosaurs still waiting: slay after the grace period if still full.
    for (const o of db.prepare("SELECT * FROM species_over_cap WHERE lower(species)=? AND slain_at_ms IS NULL AND cleared_at_ms IS NULL").all(key(c.species))) {
      const ch = ctx.chars.find((x) => x.steamId === o.steam_id && x.life?.id === o.life_id);
      if (!ch) { db.prepare("UPDATE species_over_cap SET cleared_at_ms=? WHERE life_id=?").run(now, o.life_id); continue; }
      if (live + reservations(c.species, now).length <= c.cap) { db.prepare("UPDATE species_over_cap SET cleared_at_ms=? WHERE life_id=?").run(now, o.life_id); continue; }
      if (cfg.enforce && now - o.seen_at_ms >= cfg.graceMinutes * 60_000) {
        ctx.actions?.slay(o.steam_id);
        db.prepare("UPDATE species_over_cap SET slain_at_ms=? WHERE life_id=?").run(now, o.life_id);
        slain.push(o.steam_id);
      }
    }
    // Free slots go to the queue, oldest first.
    let free = c.cap - live - reservations(c.species, now).length;
    if (free > 0) {
      const waiting = db.prepare("SELECT * FROM species_queue WHERE lower(species)=? AND reserved_until_ms IS NULL ORDER BY joined_at_ms LIMIT ?").all(key(c.species), free);
      for (const q of waiting) {
        db.prepare("UPDATE species_queue SET reserved_until_ms=? WHERE species=? AND steam_id=?").run(now + cfg.reserveMinutes * 60_000, q.species, q.steam_id);
        if (ctx.players.includes(q.steam_id) || ctx.chars.some((x) => x.steamId === q.steam_id)) {
          ctx.actions?.message(q.steam_id, `A ${q.species} slot is yours for ${cfg.reserveMinutes} minutes. Start a new ${q.species} now.`);
        }
        offered.push(q.steam_id);
        free--;
      }
    }
  }
  return { warned, slain, offered };
}

function overCapList(limit = 50) {
  return db.prepare("SELECT * FROM species_over_cap ORDER BY seen_at_ms DESC LIMIT ?").all(limit).map((o) => ({
    steamId: o.steam_id, name: o.name, species: o.species, at: new Date(o.seen_at_ms).toISOString(),
    outcome: o.slain_at_ms ? "removed" : o.cleared_at_ms ? "cleared" : "waiting",
  }));
}

module.exports = { name, config, caps, setCap, board, join, leave, observe, overCapList, _counts: counts };

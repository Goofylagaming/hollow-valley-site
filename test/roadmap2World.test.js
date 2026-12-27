const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
const world = require("../server/services/worldWatch");
const afk = require("../server/services/afkCheats");
const damage = require("../server/services/damageLog");
const zones = require("../server/services/zones");
const caps = require("../server/services/speciesCaps");
const spawn = require("../server/services/spawnChoice");
const prime = require("../server/services/primeGoals");
const arena = require("../server/services/arenaNights");
const seasons = require("../server/services/seasons");
const invites = require("../server/services/inviteRewards");
const management = require("../server/services/serverManagement");
const access = require("../server/services/consoleAccess");

const A = "76561198000000201";
const B = "76561198000000202";
const C = "76561198000000203";
const STAFF = "76561198000000299";
// Game units: 100 = 1 m. Live Map lat = location.y / 1000, long = location.x / 1000.
const at = (lat, long, z = 0) => ({ x: long * 1000, y: lat * 1000, z });
const ch = (steamId, species, growth, location, extra = {}) => ({ steamId, name: "P" + steamId.slice(-3), species, growth, health: 1000, location, ...extra });

// A fake set of game actions that just records what was asked.
function recorder() {
  const calls = [];
  const rec = (kind) => (...args) => { calls.push([kind, ...args]); return { id: "job" }; };
  return { calls, actions: { message: rec("message"), announce: rec("announce"), kick: rec("kick"), slay: rec("slay"), teleport: rec("teleport"), grantPrime: rec("prime"),
    credit: async (args) => { calls.push(["credit", args]); return { ok: true }; } } };
}
async function run(chars, now, env, { players = null, features, actions } = {}) {
  return world.tick({ state: { online: true, characters: chars, players: players || chars.map((c) => ({ steamId: c.steamId })), playerCount: (players || chars).length }, now, env, actions, features });
}
function clean() {
  world._reset();
  for (const t of ["world_lives", "world_points", "world_teleports", "afk_state", "cheat_flags", "afk_kicks", "damage_log", "world_zones", "zone_presence", "zone_flags",
    "species_caps", "species_queue", "species_over_cap", "spawn_choices", "prime_goal_grants", "arena_nights", "arena_signups", "invite_codes", "invite_claims", "invite_activity"]) db.exec(`DELETE FROM ${t}`);
}

// ------------------------------------------------------------------ shared engine
test("world watch: tells a brand new dinosaur from one first seen grown, and counts online time on one life", async () => {
  clean();
  const t0 = Date.now();
  await run([ch(A, "Tenontosaurus", 0.6, at(1, 1)), ch(B, "Tenontosaurus", 0.02, at(5, 5))], t0, {}, { features: [] });
  assert.equal(world.openLife(A).known_start, 0);
  assert.equal(world.openLife(B).known_start, 1);
  await run([ch(A, "Tenontosaurus", 0.61, at(1, 1)), ch(B, "Tenontosaurus", 0.03, at(5, 5))], t0 + 10_000, {}, { features: [] });
  assert.equal(world.openLife(A).online_ms, 10_000);
  // Growth went back down: the old dinosaur died, this is a new one.
  const out = await run([ch(A, "Tenontosaurus", 0.01, at(1, 1))], t0 + 20_000, {}, { features: [{ name: "spy", observe: (ctx) => ctx.chars }] });
  assert.equal(out.results.spy[0].newLife, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM world_lives WHERE steam_id=?").get(A).n, 2);
});

test("saved points need the staff member's own live dinosaur and keep its real height", () => {
  clean();
  assert.throws(() => world.savePointHere({ kind: "spawn", name: "Meadow", staffSteamId: STAFF, characters: [] }), /live dinosaur/);
  const p = world.savePointHere({ kind: "spawn", name: "Meadow", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(-100, 200, 5432))] });
  assert.equal(p.coords.lat, -100);
  assert.equal(world.listPoints("spawn", { staff: true })[0].game.z, 5432);
  // Check the fields, not the text: a random point id can contain "5432".
  for (const point of world.listPoints()) {
    assert.equal(point.game, undefined, "public list has no game coordinates");
    assert.equal(JSON.stringify({ ...point, id: null }).includes("5432"), false, "public list has no game heights");
  }
  world.savePointHere({ kind: "arena", name: "Pit 1", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(0, 0))] });
  world.savePointHere({ kind: "arena", name: "Pit 2", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(0, 0))] });
  assert.deepEqual(world.listPoints("arena").map((x) => x.name), ["Pit 2"], "only one arena spot at a time");
});

// ------------------------------------------------------------------ #38
test("AFK: warn 5 minutes before, then kick an idle dinosaur; staff and moving players are left alone", async () => {
  clean();
  process.env.OWNER_STEAM_ID = STAFF;
  const env = { AFK_CHECKS_ENABLED: "1", AFK_IDLE_MINUTES: "10", AFK_SPAWN_MINUTES: "3" };
  const r = recorder();
  const t0 = Date.now();
  const still = (t, ext = []) => run([ch(A, "Rex", 0.5, at(1, 1)), ch(STAFF, "Rex", 0.5, at(9, 9)), ...ext], t, env, { features: [afk], actions: r.actions });
  await still(t0, [ch(B, "Rex", 0.5, at(3, 3))]);
  await still(t0 + 60_000, [ch(B, "Rex", 0.5, at(3.5, 3))]);
  await still(t0 + 5 * 60_000 + 1000, [ch(B, "Rex", 0.5, at(4, 3))]);
  assert.equal(r.calls.filter((c) => c[0] === "message").length, 1);
  await still(t0 + 10 * 60_000 + 2000, [ch(B, "Rex", 0.5, at(4.5, 3))]);
  assert.deepEqual(r.calls.filter((c) => c[0] === "kick").map((c) => c[1]), [A]);
  // Connected without a dinosaur (spawn screen) is kicked after AFK_SPAWN_MINUTES.
  clean(); const r2 = recorder();
  await run([], t0, env, { players: [{ steamId: C }], features: [afk], actions: r2.actions });
  await run([], t0 + 3 * 60_000 + 1, env, { players: [{ steamId: C }], features: [afk], actions: r2.actions });
  assert.deepEqual(r2.calls.filter((c) => c[0] === "kick").map((c) => c[1]), [C]);
  assert.deepEqual(afk.recentKicks().map((k) => k.kind), ["spawn"]);
});

test("cheat flags: a long jump is flagged unless the website moved them; flags never act", async () => {
  clean();
  const env = { CHEAT_FLAGS_ENABLED: "1" };
  const r = recorder();
  const t0 = Date.now();
  await run([ch(A, "Rex", 0.5, at(0, 0)), ch(B, "Rex", 0.5, at(0, 0))], t0, env, { features: [afk], actions: r.actions });
  world.noteTeleport(B, "spawn", t0);
  await run([ch(A, "Rex", 0.5, at(300, 0)), ch(B, "Rex", 0.5, at(300, 0))], t0 + 10_000, env, { features: [afk], actions: r.actions });
  const flags = afk.listFlags();
  assert.deepEqual(flags.map((f) => [f.steamId, f.kind]), [[A, "teleport"]]);
  assert.equal(r.calls.length, 0, "no automatic action");
  afk.reviewFlag(flags[0].id, STAFF, "lag");
  assert.equal(afk.listFlags().length, 0);
  // Speed: 50 m/s over 10 s.
  await run([ch(A, "Rex", 0.5, at(350, 0))], t0 + 20_000, env, { features: [afk], actions: r.actions });
  assert.equal(afk.listFlags()[0].kind, "speed");
});

// ------------------------------------------------------------------ #39 + #43
test("damage log: health drops get the nearest player as likely attacker; zones flag fights and greet entrants", async () => {
  clean();
  const env = { DAMAGE_LOG_ENABLED: "1", ZONES_ENABLED: "1" };
  zones.save({ name: "Lagoon Haven", kind: "safe", lat: 0, long: 0, radiusM: 200, by: STAFF });
  const r = recorder();
  const t0 = Date.now();
  const features = [damage, zones];
  await run([ch(A, "Tenontosaurus", 0.8, at(1, 1)), ch(B, "Allosaurus", 0.8, at(1, 2))], t0, env, { features, actions: r.actions });
  assert.equal(r.calls.filter((c) => c[0] === "message").length, 2, "both told they entered the safe zone");
  await run([ch(A, "Tenontosaurus", 0.8, at(1, 1), { health: 700 }), ch(B, "Allosaurus", 0.8, at(1, 2))], t0 + 5000, env, { features, actions: r.actions });
  const hits = damage.search({ steamId: A });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].likelyAttacker.steamId, B);
  assert.equal(hits[0].lostPercent, 30);
  assert.equal(hits[0].zone, "Lagoon Haven");
  assert.equal(zones.listFlags()[0].kind, "fight");
  assert.equal(damage.before(A, new Date(t0 + 6000).toISOString()).length, 1);
});

test("zones: camping limit warns, then flags for staff after the grace period", async () => {
  clean();
  const env = { ZONES_ENABLED: "1", ZONE_CAMP_GRACE_MINUTES: "2" };
  zones.save({ name: "Shallows Rest", kind: "sanctuary", lat: 10, long: 10, radiusM: 100, campMinutes: 5, by: STAFF });
  assert.throws(() => zones.save({ name: "x", kind: "safe", lat: 0, long: 0, radiusM: 100, by: STAFF }), /2 to 40/);
  const r = recorder();
  const t0 = Date.now();
  const here = (t) => run([ch(A, "Tyrannosaurus", 1, at(10, 10))], t, env, { features: [zones], actions: r.actions });
  await here(t0);
  assert.match(r.calls[0][2], /sanctuary\. Carnivores please move on/);
  await here(t0 + 5 * 60_000);
  assert.match(r.calls[1][2], /Please move on/);
  await here(t0 + 7 * 60_000 + 1);
  assert.equal(zones.listFlags()[0].kind, "camping");
});

// ------------------------------------------------------------------ #42
test("species caps: existing dinos keep their slot, a new one over the cap is warned then removed, the queue gets the freed slot", async () => {
  clean();
  const env = { SPECIES_CAPS_ENABLED: "1", SPECIES_CAPS_ENFORCE: "1", SPECIES_CAPS_GRACE_MINUTES: "2" };
  const r = recorder();
  const t0 = Date.now();
  await run([ch(A, "Tyrannosaurus", 0.9, at(0, 0)), ch(B, "Tyrannosaurus", 0.9, at(5, 5))], t0, env, { features: [caps], actions: r.actions });
  caps.setCap("Tyrannosaurus", 1, STAFF);
  assert.throws(() => caps.join("Tyrannosaurus", { steam_id: C, username: "C" }, { env: {} }), /switched off/);
  caps.join("Tyrannosaurus", { steam_id: C, username: "C" }, { env });
  // A brand new Rex while full: warned, then slain after the grace period.
  const three = (t, cg) => run([ch(A, "Tyrannosaurus", 0.9, at(0, 0)), ch(B, "Tyrannosaurus", 0.9, at(5, 5)), ch(C, "Tyrannosaurus", cg, at(9, 9))], t, env, { features: [caps], actions: r.actions });
  await three(t0 + 1000, 0.01);
  assert.equal(r.calls.filter((c) => c[0] === "message" && c[1] === C).length, 1);
  await three(t0 + 3 * 60_000, 0.02);
  assert.deepEqual(r.calls.filter((c) => c[0] === "slay").map((c) => c[1]), [C]);
  // Both grandfathered Rexes leave: C is first in the queue and gets the slot.
  await run([], t0 + 4 * 60_000, env, { players: [{ steamId: C }], features: [caps], actions: r.actions });
  assert.ok(caps.board(C)[0].myReservationUntil);
  assert.equal(caps.board(C)[0].reserved, 1);
});

// ------------------------------------------------------------------ #35
test("spawn choice: a new small dinosaur is moved once to the chosen spot, with a cooldown", async () => {
  clean();
  const env = { SPAWN_CHOICE_ENABLED: "1", SPAWN_CHOICE_COOLDOWN_MINUTES: "30" };
  const p = world.savePointHere({ kind: "spawn", name: "North Plains", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(-345, 353, 900))] });
  assert.throws(() => spawn.choose(A, p.id, { env: {} }), /switched off/);
  spawn.choose(A, p.id, { env });
  const r = recorder();
  const t0 = Date.now();
  await run([ch(A, "Hypsilophodon", 0.01, at(0, 0))], t0, env, { features: [spawn], actions: r.actions });
  await run([ch(A, "Hypsilophodon", 0.02, at(0, 0))], t0 + 10_000, env, { features: [spawn], actions: r.actions });
  const moves = r.calls.filter((c) => c[0] === "teleport");
  assert.equal(moves.length, 1);
  assert.equal(moves[0][2].z, 900);
  // Died and respawned within the cooldown: not moved again.
  await run([ch(A, "Dryosaurus", 0.01, at(0, 0))], t0 + 60_000, env, { features: [spawn], actions: r.actions });
  assert.equal(r.calls.filter((c) => c[0] === "teleport").length, 1);
  // A grown dinosaur first seen after a restart is never moved.
  clean(); spawn.choose(B, world.savePointHere({ kind: "spawn", name: "Delta", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(0, 0))] }).id, { env });
  await run([ch(B, "Stegosaurus", 0.7, at(0, 0))], t0, env, { features: [spawn], actions: r.actions });
  assert.equal(r.calls.filter((c) => c[0] === "teleport").length, 1);
});

// ------------------------------------------------------------------ #45
test("Prime goals: all three goals on one life grant Prime once", async () => {
  clean();
  const env = { PRIME_GOALS_ENABLED: "1", PRIME_GOAL_HOURS: "0.5", PRIME_GOAL_REGIONS: "2" };
  const r = recorder();
  const t0 = Date.now();
  const regions = [at(-345, 353), at(-131, 564)];
  let t = t0;
  for (let i = 0; i <= 200; i++) {
    t = t0 + i * 10_000;
    await run([ch(A, "Pachycephalosaurus", i > 100 ? 1 : 0.5, regions[i % 2])], t, env, { features: [prime], actions: r.actions });
  }
  assert.deepEqual(r.calls.filter((c) => c[0] === "prime").map((c) => c[1]), [A]);
  const s = prime.state(A, { env });
  assert.equal(s.current.allDone, true);
  assert.ok(s.current.grantedAt);
  await run([ch(A, "Pachycephalosaurus", 1, regions[0])], t + 10_000, env, { features: [prime], actions: r.actions });
  assert.equal(r.calls.filter((c) => c[0] === "prime").length, 1);
});

// ------------------------------------------------------------------ #46
test("Arena Nights: sign up, moved at the start, scored from the damage log, paid once", async () => {
  clean();
  const env = { ARENA_NIGHTS_ENABLED: "1", DAMAGE_LOG_ENABLED: "1" };
  arena.saveSettings({ weekday: 6, startTime: "20:00", minutes: 30, prize: 5000, participation: 250, radiusM: 150 });
  world.savePointHere({ kind: "arena", name: "The Pit", staffSteamId: STAFF, characters: [ch(STAFF, "Rex", 1, at(0, 0))] });
  const before = Date.parse("2026-12-12T09:00:00Z"); // Sat 19:00 Brisbane
  const next = arena.state(null, { env, now: before }).next;
  assert.equal(next.startsAt, "2026-12-12T10:00:00.000Z");
  arena.signUp({ steam_id: A, username: "Ann" }, { env, now: before });
  arena.signUp({ steam_id: B, username: "Bo" }, { env, now: before });
  const r = recorder();
  const features = [damage, arena];
  const start = Date.parse(next.startsAt);
  await run([ch(A, "Rex", 1, at(5, 5)), ch(B, "Rex", 1, at(100, 100))], start - 9 * 60_000, env, { features, actions: r.actions });
  assert.match(r.calls.find((c) => c[0] === "announce")[1], /10 minutes/);
  await run([ch(A, "Rex", 1, at(5, 5)), ch(B, "Rex", 1, at(100, 100))], start + 1000, env, { features, actions: r.actions });
  assert.deepEqual(r.calls.filter((c) => c[0] === "teleport").map((c) => c[1]).sort(), [A, B].sort());
  let t = start + 1000;
  for (let i = 1; i <= 40; i++) {
    t += 10_000;
    await run([ch(A, "Rex", 1, at(1, 1)), ch(B, "Rex", 1, at(1, 2), { health: 1000 - (i === 5 ? 200 : 0) })], t, env, { features, actions: r.actions });
  }
  await run([ch(A, "Rex", 1, at(1, 1)), ch(B, "Rex", 1, at(1, 2))], start + 31 * 60_000, env, { features, actions: r.actions });
  const credits = r.calls.filter((c) => c[0] === "credit").map((c) => c[1]);
  assert.deepEqual(credits.map((c) => [c.steamId, c.amount]).sort(), [[A, 5250], [B, 250]].sort());
  assert.match(credits[0].rewardKey, /^arena:/);
  assert.equal(arena.state(null, { env, now: start + 32 * 60_000 }).last.board[0].name, "Ann");
});

// ------------------------------------------------------------------ #44
test("seasons: a fixed weekly order, applied once per week with live growth and AI changes", async () => {
  db.exec("DELETE FROM season_applied");
  const monday = seasons.EPOCH_MS + 3 * seasons.WEEK_MS + 3600_000;
  const f = seasons.forecast(monday, 5, { env: {} });
  assert.equal(f.current.name, "Cold Snap");
  assert.deepEqual(f.upcoming.map((u) => u.name), ["Bloom", "Dry Season", "Storm Season", "Cold Snap"]);
  const queued = [];
  const announce = [];
  const env = { SEASONS_ENABLED: "1" };
  await seasons.applyIfDue({ now: monday, env, queue: (j) => queued.push(j), announce: (t) => announce.push(t) });
  assert.deepEqual(queued.map((j) => [j.action, j.params.value]), [["set_growth", 1.5], ["set_ai_density", 0.7]]);
  assert.equal(announce.length, 1);
  assert.equal(await seasons.applyIfDue({ now: monday + 3600_000, env, queue: (j) => queued.push(j) }), null);
  // An offline agent means it tries again later, without announcing.
  db.exec("DELETE FROM season_applied");
  const res = await seasons.applyIfDue({ now: monday, env, queue: () => { throw new Error("The VPS agent is offline"); }, announce: (t) => announce.push(t) });
  assert.match(res[0], /offline/);
  assert.equal(announce.length, 1);
  assert.throws(() => seasons.saveProfile("bloom", { growth: 1.3 }), /steps of 0.5/);
});

// ------------------------------------------------------------------ #48
test("invites: new accounts only, paid to both after enough play days, once", async () => {
  clean();
  const env = { INVITE_REWARDS_ENABLED: "1", INVITE_ACTIVE_DAYS: "2" };
  const code = invites.codeFor(A);
  assert.match(code, /^[A-Z0-9]{8}$/);
  assert.equal(invites.landing(code, { env }).valid, true);
  const now = Date.now();
  const fresh = { steam_id: B, username: "Newbie", created_at: new Date(now - 3600_000).toISOString().replace("T", " ").slice(0, 19) };
  assert.throws(() => invites.claim({ steam_id: A, created_at: fresh.created_at }, code, { env }), /yourself/);
  assert.throws(() => invites.claim({ steam_id: C, created_at: "2020-01-01 00:00:00" }, code, { env }), /new players/);
  invites.claim(fresh, code, { env, now });
  assert.throws(() => invites.claim(fresh, code, { env, now }), /already/);
  const r = recorder();
  await run([ch(B, "Rex", 0.5, at(0, 0))], now, env, { features: [invites], actions: r.actions });
  await run([ch(B, "Rex", 0.5, at(0, 0))], now + 86_400_000, env, { features: [invites], actions: r.actions });
  const credits = r.calls.filter((c) => c[0] === "credit").map((c) => c[1]);
  assert.deepEqual(credits.map((c) => [c.steamId, c.amount]), [[A, 2000], [B, 1000]]);
  await run([ch(B, "Rex", 0.5, at(0, 0))], now + 2 * 86_400_000, env, { features: [invites], actions: r.actions });
  assert.equal(r.calls.filter((c) => c[0] === "credit").length, 2);
  assert.equal(invites.state({ steam_id: A }, { env }).friends[0].status, "qualified");
});

// ------------------------------------------------------------------ #40 + agent jobs
test("settings editor: secrets are hidden and refused, changes are ordered safely, and world jobs need agent v0.9", () => {
  const hb = management.normalizeHeartbeat({ gameIni: { hash: "a".repeat(64), backups: ["Game.ini.20261208-101010.bak", "evil.txt"], lines: [
    { section: "/Script/TheIsle.TIGameSession", key: "RCONPassword", value: "hunter2" },
    { section: "/Script/TheIsle.TIGameSession", key: "MaxPlayerCount", value: "100" },
  ] } });
  assert.equal(hb.gameIni.lines[0].value, "[hidden]");
  assert.deepEqual(hb.gameIni.backups, ["Game.ini.20261208-101010.bak"]);
  const spec = management.CONSOLE_ACTIONS.set_game_ini;
  assert.throws(() => spec.params({ expectHash: "a".repeat(64), changes: [{ section: "S", key: "ServerPassword", value: "x" }] }), /secret/);
  assert.throws(() => spec.params({ expectHash: "nope", changes: [] }), /Reload/);
  const p = spec.params({ expectHash: "A".repeat(64), changes: [
    { section: "S", key: "VIPs", occurrence: 0, remove: true },
    { section: "S", key: "New", occurrence: -1, value: "1" },
    { section: "S", key: "VIPs", occurrence: 2, remove: true },
    { section: "S", key: "MaxPlayerCount", occurrence: 0, value: "80" },
  ] });
  assert.deepEqual(p.changes.map((c) => `${c.key}:${c.occurrence}:${c.remove ? "rm" : c.value}`), ["MaxPlayerCount:0:80", "New:-1:1", "VIPs:2:rm", "VIPs:0:rm"]);
  assert.equal(management.CONSOLE_ACTIONS.restore_game_ini.params({ backup: "Game.ini.20261208-101010.bak" }).backup, "Game.ini.20261208-101010.bak");
  assert.throws(() => management.CONSOLE_ACTIONS.restore_game_ini.params({ backup: "../x" }), /backup/);
  assert.deepEqual(management.STAFF_ACTIONS.teleport_point({ steamId: A, x: 1.4, y: -2, z: 300 }), { steamId: A, x: 1, y: -2, z: 300 });
  assert.equal(access.ACTION_PERMISSIONS.set_game_ini, "settings.all");
  assert.ok(access.ROLES.admin.includes("world.rules"));
  assert.ok(access.ROLES.moderator.includes("world.review"));
  assert.equal(access.ROLES.admin.includes("settings.all"), false, "full settings stay owner-granted only");
});

test("agent v0.9 and AdminActions v011 keep fixed, validated verbs", () => {
  const fs = require("node:fs");
  const agent = fs.readFileSync(require.resolve("../scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(agent, /agentVersion = 'v0\.9\.5-care'/);
  assert.match(agent, /worldActions = \$true/);
  assert.match(agent, /'teleport_point' \{/);
  assert.match(agent, /\$IniSecretKey = '\(\?i\)password\|secret\|token\|webhook\|apikey'/);
  assert.match(agent, /Game\.ini changed since the console loaded it/);
  const mod = fs.readFileSync(require.resolve("../server-mods/AdminActions/Scripts/main.lua"), "utf8");
  assert.match(mod, /local MOD_VERSION = "v011"/);
  assert.match(mod, /elseif verb == "teleport_point" then/);
});

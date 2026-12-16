const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-territory-companion-"));
process.env.DB_PATH = path.join(dir, "site.sqlite");
process.env.TERRITORY_WARS_REDESIGN_ENABLED = "1";
process.env.TERRITORY_WARS_WINDOWS = "6@19:00-21:00";
for (const name of ["TERRITORY_WARS_HOLDER_REWARDS_ENABLED", "TERRITORY_WARS_SEASONS_ENABLED", "TERRITORY_WARS_PROTECTION_MINUTES", "TERRITORY_WARS_MIN_FIGHTERS", "TERRITORY_WARS_WAR_VOICE", "VALLEY_LEGACY_ENABLED"]) delete process.env[name];

const { db } = require("../server/db");
const groups = require("../server/groupsStore");
const status = require("../server/services/serverStatus");
const redesign = require("../server/services/territoryRedesign");
const companion = require("../server/services/territoryCompanion");
const { buildSummary } = require("../server/services/companionSummary");

const ownerA = "76561198000000951";
const mateA = "76561198000000952";
const ownerB = "76561198000000953";
const mateB = "76561198000000954";
const MINUTE = 60 * 1000;
// Saturday 19:30 Brisbane, at least an hour ahead of the real clock (lineups use it).
function nextContestInstant(nowMs = Date.now()) {
  const week = 7 * 24 * 60 * MINUTE;
  let instant = Date.parse("2026-11-28T09:30:00.000Z");
  while (instant < nowMs + 60 * MINUTE) instant += week;
  return instant;
}
const when = nextContestInstant();
// South Plains centre (lat 250, long -302) as an RCON location (x/y swapped).
const center = { x: -302000, y: 250000, z: 0 };
const outside = { x: -302000, y: 265000, z: 0 }; // 15 lat units = 150 m from centre, claim is 120 m

let positions = {};
const originalState = status.getState;
status.getState = () => ({
  configured: true,
  online: true,
  lastChecked: new Date(when).toISOString(),
  characters: Object.entries(positions).map(([steamId, location]) => ({ steamId, location })),
});

test.after(() => {
  status.getState = originalState;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedGroup(members, name, tag) {
  for (const [steamId, username] of members) db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steamId, username);
  groups.createGroup(members[0][0], name);
  groups.setTag(members[0][0], tag);
  groups.invite(members[0][0], members[1][0]);
  groups.actOnInvite(members[1][0], groups.getState(members[1][0]).incoming[0].id, "accept");
}

test("the companion says exactly when your dinosaur counts in a claim zone", () => {
  seedGroup([[ownerA, "Alpha"], [mateA, "Ally"]], "Alpha Pack", "ALP");
  seedGroup([[ownerB, "Bravo"], [mateB, "Backup"]], "Bravo Pack", "BRV");
  redesign.ensureSchema();
  // Bravo holds South Plains; Alpha attacks with a two-fighter lineup.
  const bravo = db.prepare("SELECT id FROM hv_groups WHERE name = 'Bravo Pack'").get().id;
  db.prepare("UPDATE territory_holdings SET owner_hv_group_id = ?, held_since = ? WHERE territory_key = 'south-plains'").run(bravo, new Date(when - 60 * MINUTE).toISOString());
  redesign.setLineup(ownerA, "south-plains", [ownerA, mateA]);
  redesign.setLineup(ownerB, "south-plains", [ownerB, mateB]);
  db.prepare("UPDATE territory_holding_lineups SET active_from = ?").run(new Date(when - 60 * MINUTE).toISOString());

  // Before declaring: the owner can declare, the zone shows Bravo as holder.
  positions = { [ownerA]: center, [mateA]: outside };
  let s = companion.companionState({ steam_id: ownerA }, when - 10 * MINUTE);
  let plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(s.enabled, true);
  assert.equal(s.window.open, true);
  assert.equal(s.window.currentEnd, new Date(when + 90 * MINUTE).toISOString());
  assert.equal(plains.holder.label, "[BRV] Bravo Pack");
  assert.equal(plains.canDeclare, true);
  assert.equal(plains.me.inClaim, true);
  assert.ok(plains.map.left > 0 && plains.map.left < 1);

  redesign.declareAttack(ownerA, "south-plains", when - 10 * MINUTE);
  s = companion.companionState({ steam_id: ownerA }, when - 8 * MINUTE);
  plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(plains.side, "attacker");
  assert.equal(plains.attack.status, "warning");
  assert.ok(plains.attack.warningEndsAt);
  assert.equal(plains.standing.counting, false);
  assert.match(plains.standing.reason, /warning/);

  // Warning over, one attacker inside: needs two before control moves.
  db.prepare("UPDATE territory_holding_attacks SET status = 'active' WHERE territory_key = 'south-plains'").run();
  companion._resetCache();
  s = companion.companionState({ steam_id: ownerA }, when);
  plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(plains.mySideCount, 1);
  assert.equal(plains.standing.counting, false);
  assert.match(plains.standing.reason, /needs 2 fighters/);

  // The mate is 150 m out: told how far to move.
  companion._resetCache();
  s = companion.companionState({ steam_id: mateA }, when);
  plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(plains.me.inClaim, false);
  assert.match(plains.standing.reason, /Move 30 m closer/);
  // Members never get other players' Steam ids.
  assert.equal(s.group.members.every((m) => m.steamId === undefined), true);
  assert.equal(plains.lineup.filter((r) => r.steamId).length, 1);

  // Both inside and the 2 minute arm passed: counting, attackers gaining.
  positions = { [ownerA]: center, [mateA]: center };
  db.prepare("UPDATE territory_holding_attacks SET contest_started_at = ? WHERE territory_key = 'south-plains'").run(new Date(when - 3 * MINUTE).toISOString());
  companion._resetCache();
  s = companion.companionState({ steam_id: ownerA }, when);
  plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(plains.mySideCount, 2);
  assert.equal(plains.standing.counting, true);
  assert.equal(plains.direction, "attackers");
  assert.ok(plains.ratePerMinute > 0);
  assert.equal(plains.attack.controlMovesAt, new Date(when - MINUTE).toISOString());

  // Defender view: their side count only, not counting while outside the zone.
  companion._resetCache();
  s = companion.companionState({ steam_id: ownerB }, when);
  plains = s.zones.find((z) => z.key === "south-plains");
  assert.equal(plains.side, "defender");
  assert.equal(plains.mySideCount, 0);
  assert.equal(plains.me, null);
  assert.match(plains.standing.reason, /can't see your dinosaur/);

  // War voice: lineup mates hear each other during the fight, not outside the window.
  assert.deepEqual([...companion.warVoiceMates(ownerA, when)], [mateA]);
  assert.deepEqual([...companion.warVoiceMates(ownerB, when)], [mateB]);
  assert.equal(companion.warVoiceMates(ownerA, when + 3 * 60 * MINUTE).size, 0);
  assert.equal(companion.warVoiceMates(ownerA, when, { ...process.env, TERRITORY_WARS_WAR_VOICE: "0" }).size, 0);

  // Summary part for desktop alerts.
  const summary = buildSummary({ status: null, events: [], signedIn: true, steamId: ownerB, territory: companion.summaryPart(ownerB, when), now: when });
  const z = summary.territory.zones.find((item) => item.key === "south-plains");
  assert.equal(z.mine, true);
  assert.equal(z.attack.side, "defender");
  assert.equal(z.attack.attacker, "[ALP] Alpha Pack");

  // Sitting out removes only yourself.
  assert.equal(companion.leaveLineup(mateA, "south-plains").removed, true);
  assert.deepEqual([...companion.warVoiceMates(ownerA, when)], []);
  assert.throws(() => companion.leaveLineup(mateA, "nowhere"), /Unknown territory/);
});

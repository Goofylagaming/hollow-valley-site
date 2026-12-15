const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-territory-v1-"));
process.env.DB_PATH = path.join(dir, "site.sqlite");
process.env.TERRITORY_WARS_REDESIGN_ENABLED = "1";
process.env.TERRITORY_WARS_HOLDER_REWARDS_ENABLED = "1";
process.env.TERRITORY_WARS_SEASONS_ENABLED = "1";
for (const name of [
  "TERRITORY_WARS_WINDOWS",
  "TERRITORY_WARS_WINDOW_DAY",
  "TERRITORY_WARS_WINDOW_START",
  "TERRITORY_WARS_WINDOW_END",
  "TERRITORY_WARS_SEASON_DAYS",
  "TERRITORY_WARS_SEASON_PRIZE_COINS",
  "TERRITORY_WARS_HOLDER_REWARDS_ONLINE_ONLY",
  "TERRITORY_WARS_HOLDER_COINS_PER_HOUR",
  "VALLEY_LEGACY_ENABLED",
]) delete process.env[name];

const { db } = require("../server/db");
const groups = require("../server/groupsStore");
const status = require("../server/services/serverStatus");
const automation = require("../server/services/automationWebsiteClient");
const redesign = require("../server/services/territoryRedesign");

const ownerA = "76561198000000901";
const mateA = "76561198000000902";
const MINUTE = 60 * 1000;
// Tuesday 8 Dec 2026, noon Brisbane: outside every war window.
const T0 = Date.parse("2026-12-08T02:00:00.000Z");

let online = [];
const originalState = status.getState;
const originalPost = automation.postTerritoryHolderRewards;
status.getState = () => ({
  configured: true,
  online: true,
  characters: online.map((steamId) => ({ steamId, location: { x: 0, y: 0, z: 0 } })),
});
// Keep credits in the outbox so the test can read them.
automation.postTerritoryHolderRewards = async () => { throw new Error("offline in test"); };

test.after(() => {
  status.getState = originalState;
  automation.postTerritoryHolderRewards = originalPost;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedAlpha() {
  for (const [steamId, username] of [[ownerA, "Alpha"], [mateA, "Ally"]]) {
    db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steamId, username);
  }
  groups.createGroup(ownerA, "Alpha Pack");
  groups.setTag(ownerA, "ALP");
  groups.invite(ownerA, mateA);
  const invite = groups.getState(mateA).incoming[0];
  groups.actOnInvite(mateA, invite.id, "accept");
  return db.prepare("SELECT id FROM hv_groups WHERE name = 'Alpha Pack'").get().id;
}

function outbox(prefix) {
  return db.prepare("SELECT idempotency_key AS key, steam_id AS steamId, amount, payload_json AS payload FROM territory_holder_reward_outbox WHERE idempotency_key LIKE ? ORDER BY idempotency_key")
    .all(prefix + "%");
}

test("holder coins pay only for the minutes a group member was online", () => {
  const alpha = seedAlpha();
  redesign.ensureSchema();
  db.prepare(`
    UPDATE territory_holdings SET owner_hv_group_id = ?, held_since = ?, rewarded_until = ?
    WHERE territory_key = 'south-plains'
  `).run(alpha, new Date(T0).toISOString(), new Date(T0).toISOString());

  online = [mateA];
  redesign.tick(T0);
  for (let minute = 1; minute <= 30; minute += 1) redesign.tick(T0 + minute * MINUTE);
  online = [];
  for (let minute = 31; minute <= 60; minute += 1) redesign.tick(T0 + minute * MINUTE);
  redesign.tick(T0 + 60 * MINUTE + 1000);

  const firstHour = outbox(`territory-hold:south-plains:${new Date(T0).toISOString()}`);
  // 30 online minutes of a 25 coin hour is 12.5, rounded to 13 and split 7/6.
  assert.equal(firstHour.reduce((sum, row) => sum + row.amount, 0), 13);
  assert.deepEqual(firstHour.map((row) => row.amount).sort(), [6, 7]);
  assert.equal(JSON.parse(firstHour[0].payload).onlineOnly, true);

  for (let minute = 62; minute <= 121; minute += 1) redesign.tick(T0 + minute * MINUTE);
  const secondHour = outbox(`territory-hold:south-plains:${new Date(T0 + 60 * MINUTE).toISOString()}`);
  assert.equal(secondHour.length, 0, "nobody online for the second hour, so nothing is paid");

  assert.equal(redesign.onlineOnlyRewards({}), true);
  assert.equal(redesign.onlineOnlyRewards({ TERRITORY_WARS_HOLDER_REWARDS_ONLINE_ONLY: "0" }), false);
});

test("a weekly season ends after the Saturday window and pays the winner 20,000 coins", () => {
  const clock = db.prepare("SELECT * FROM territory_season_clock WHERE id = 1").get();
  assert.equal(clock.season_index, 1);
  assert.equal(clock.ends_at, "2026-12-12T08:00:00.000Z");
  const held = db.prepare("SELECT held_seconds FROM territory_season_hold WHERE season_index = 1 AND territory_key = 'south-plains'").get();
  assert.ok(held.held_seconds > 0);

  const end = Date.parse(clock.ends_at);
  redesign.tick(end - MINUTE);
  redesign.tick(end + 1000);

  const next = db.prepare("SELECT * FROM territory_season_clock WHERE id = 1").get();
  assert.equal(next.season_index, 2);
  assert.equal(next.ends_at, "2026-12-19T08:00:00.000Z");

  const prize = outbox("territory-season:1:");
  assert.deepEqual(prize.map((row) => [row.steamId, row.amount]).sort(), [[ownerA, 10000], [mateA, 10000]].sort());
  assert.equal(JSON.parse(prize[0].payload).kind, "season_prize");

  const log = db.prepare("SELECT message FROM territory_holding_log WHERE message LIKE '%won Territory Wars season 1%'").get();
  assert.match(log.message, /\[ALP\] Alpha Pack won Territory Wars season 1/);
  assert.match(log.message, /20,000 Valley Coin/);

  // A repeat tick never pays the prize twice.
  redesign.tick(end + 2000);
  assert.equal(outbox("territory-season:1:").length, 2);
  const archive = db.prepare("SELECT payload_json FROM territory_season_archives WHERE season_index = 1").get();
  assert.equal(JSON.parse(archive.payload_json).standings[0].name, "Alpha Pack");
});

test("season length and prize settings", () => {
  assert.equal(redesign.seasonPrizeCoins({}), 20000);
  assert.equal(redesign.seasonPrizeCoins({ TERRITORY_WARS_SEASON_PRIZE_COINS: "0" }), 0);
  assert.equal(
    redesign.seasonEndAfter(T0, { TERRITORY_WARS_SEASON_DAYS: "28" }).toISOString(),
    new Date(T0 + 28 * 24 * 60 * MINUTE).toISOString()
  );
  assert.equal(redesign.seasonEndAfter(T0, {}).toISOString(), "2026-12-12T08:00:00.000Z");
});

test("the prize goes to the most hours across all zones, skipping a disbanded group", () => {
  const bravoOwner = "76561198000000903";
  const charlieOwner = "76561198000000904";
  for (const [steamId, username] of [[bravoOwner, "Bravo"], [charlieOwner, "Charlie"]]) {
    db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steamId, username);
  }
  groups.createGroup(bravoOwner, "Bravo Pack");
  groups.createGroup(charlieOwner, "Charlie Pack");
  const id = (name) => db.prepare("SELECT id FROM hv_groups WHERE name = ?").get(name).id;
  const alpha = id("Alpha Pack");
  const bravo = id("Bravo Pack");
  const charlie = id("Charlie Pack");
  db.prepare("UPDATE hv_groups SET status = 'disbanded' WHERE id = ?").run(charlie);

  const clock = db.prepare("SELECT * FROM territory_season_clock WHERE id = 1").get();
  assert.equal(clock.season_index, 2);
  db.prepare("DELETE FROM territory_season_hold WHERE season_index = 2").run();
  const hold = db.prepare("INSERT INTO territory_season_hold (season_index, territory_key, hv_group_id, held_seconds) VALUES (2, ?, ?, ?)");
  hold.run("south-plains", alpha, 1000);
  hold.run("swamp", alpha, 1000);
  hold.run("south-plains", bravo, 1500);
  hold.run("swamp", charlie, 5000);
  // Stop Alpha accruing more South Plains time during the closing ticks.
  db.prepare("UPDATE territory_holdings SET owner_hv_group_id = NULL WHERE territory_key = 'south-plains'").run();

  const end = Date.parse(clock.ends_at);
  redesign.tick(end - MINUTE);
  redesign.tick(end + 1000);

  const prize = outbox("territory-season:2:");
  assert.deepEqual(prize.map((row) => [row.steamId, row.amount]).sort(), [[ownerA, 10000], [mateA, 10000]].sort());
  const archive = JSON.parse(db.prepare("SELECT payload_json FROM territory_season_archives WHERE season_index = 2").get().payload_json);
  assert.equal(archive.standings.filter((row) => row.groupId === alpha).length, 1);
  assert.equal(archive.standings.find((row) => row.groupId === alpha).heldSeconds, 2000);
  const log = db.prepare("SELECT message FROM territory_holding_log WHERE message LIKE '%won Territory Wars season 2%'").get();
  assert.match(log.message, /Alpha Pack won Territory Wars season 2 with 0\.6 hours held/);
});

test("TERRITORY_WARS_MIN_FIGHTERS lowers the fighter minimum for solo testing", () => {
  assert.equal(redesign.minFighters({}), 2);
  assert.equal(redesign.minFighters({ TERRITORY_WARS_MIN_FIGHTERS: "1" }), 1);
  assert.equal(redesign.minFighters({ TERRITORY_WARS_MIN_FIGHTERS: "0" }), 2);
  assert.equal(redesign.minFighters({ TERRITORY_WARS_MIN_FIGHTERS: "7" }), 2);
  assert.equal(redesign.minFighters({ TERRITORY_WARS_MIN_FIGHTERS: "abc" }), 2);
});

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
const groups = require("../server/groupsStore");
const { overlayState } = require("../server/routes/overlay");

const A = "76561198000000001";
const B = "76561198000000002";
const C = "76561198000000003";

function char(steamId, x, y) { return { steamId, name: "P" + steamId.slice(-1), species: "Stegosaurus", growth: 0.8, location: { x, y, z: 0 } }; }
const status = { online: true, playerCount: 3, characters: [char(A, 1000, 2000), char(B, 50000, 60000), char(C, -90000, 10000)] };
function share(id, on) {
  db.prepare("INSERT INTO overlay_prefs (steam_id, share_with_group, updated_at_ms) VALUES (?,?,0) ON CONFLICT(steam_id) DO UPDATE SET share_with_group=excluded.share_with_group").run(id, on ? 1 : 0);
}

test("overlay shows your own dinosaur and nobody else's position by default", () => {
  for (const [i, id] of [A, B, C].entries()) db.prepare("INSERT OR IGNORE INTO users (steam_id, username) VALUES (?, ?)").run(id, "user" + i);
  groups.createGroup(A, "Herd One");
  const g = groups.getState(A).current;
  db.prepare("INSERT INTO hv_group_members (group_id, steam_id, role) VALUES (?, ?, 'member')").run(g.id, B);
  const s = overlayState(A, { status });
  assert.equal(s.online, true);
  assert.ok(s.me.position);
  assert.deepEqual(s.groupMembers, []);
  assert.ok(s.actions.some((a) => a.id === "teleport"));
});

test("group positions are shared only when both members switch sharing on, never outside the group", () => {
  share(A, true);
  assert.deepEqual(overlayState(A, { status }).groupMembers, [], "B has not opted in");
  share(B, true);
  share(C, true);
  const mates = overlayState(A, { status }).groupMembers;
  assert.equal(mates.length, 1);
  assert.equal(mates[0].name, "P2");
  assert.equal(JSON.stringify(mates).includes(C), false);
  share(A, false);
  assert.deepEqual(overlayState(A, { status }).groupMembers, [], "you only see others while you share too");
  assert.deepEqual(overlayState(C, { status }).groupMembers, [], "C is in no group");
});

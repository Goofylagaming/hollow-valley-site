const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
process.env.DB_PATH = ":memory:";
process.env.TERRITORY_WARS_ADMIN_TEST_ENABLED = "1";
process.env.TERRITORY_WARS_VISIBLE = "1"; // Hidden by default since 24 Dec 2026; this covers the visible state.
const { db } = require("../server/db");
const { createApp } = require("../server/index");

function makeUser(steamId, name) {
  return Number(db.prepare("INSERT INTO users (steam_id, username, is_admin) VALUES (?, ?, 0)").run(steamId, name).lastInsertRowid);
}
function sessionCookie(userId) {
  const sid = crypto.randomBytes(16).toString("hex");
  const data = { cookie: { originalMaxAge: 86400000, expires: new Date(Date.now() + 86400000).toISOString() }, userId };
  db.prepare("INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)").run(sid, JSON.stringify(data), Date.now() + 86400000);
  const sig = crypto.createHmac("sha256", "dev-secret-change-me").update(sid).digest("base64").replace(/=+$/, "");
  return "connect.sid=" + encodeURIComponent("s:" + sid + "." + sig);
}
function makeGroup(name, tag, members) {
  const groupId = Number(db.prepare("INSERT INTO territory_groups (name, tag, leader_user_id) VALUES (?, ?, ?)").run(name, tag, members[0][0]).lastInsertRowid);
  members.forEach(([userId, role], index) => db.prepare(
    "INSERT INTO territory_group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, datetime('now', ?))"
  ).run(groupId, userId, role, `-${10 - index} minutes`));
  return groupId;
}
const role = (groupId, userId) => db.prepare("SELECT role FROM territory_group_members WHERE group_id = ? AND user_id = ?").get(groupId, userId)?.role || null;

test("players can leave Territory Wars groups; leadership passes on and the last member closes the group", async () => {
  const leader = makeUser("76561198000001001", "Leader");
  const member = makeUser("76561198000001002", "Member");
  const officer = makeUser("76561198000001003", "Officer");
  const solo = makeUser("76561198000001004", "Solo");
  const fighter = makeUser("76561198000001005", "Fighter");
  const server = await new Promise(resolve => { const s = createApp().listen(0, "127.0.0.1", () => resolve(s)); });
  const root = "http://127.0.0.1:" + server.address().port;
  const leave = (userId, body = {}) => fetch(root + "/api/territory-wars/group/leave", {
    method: "POST", headers: { cookie: sessionCookie(userId), "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    assert.equal((await fetch(root + "/api/territory-wars/group/leave", { method: "POST" })).status, 401);
    assert.equal((await leave(solo)).status, 404);

    const groupId = makeGroup("Ridge Runners", "RIDGE", [[leader, "leader"], [member, "member"], [officer, "officer"]]);
    assert.equal((await leave(member, { groupId: groupId + 99 })).status, 409);

    let res = await leave(member, { groupId });
    assert.equal(res.status, 200);
    assert.equal(role(groupId, member), null);
    assert.equal((await res.json()).groupClosed, false);

    res = await leave(leader, { groupId });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).newLeaderUserId, officer);
    assert.equal(role(groupId, officer), "leader");
    assert.equal(db.prepare("SELECT leader_user_id FROM territory_groups WHERE id = ?").get(groupId).leader_user_id, officer);

    db.prepare("INSERT INTO territory_group_invites (group_id, invited_steam_id, invited_by_user_id) VALUES (?, ?, ?)").run(groupId, "76561198000001009", officer);
    res = await leave(officer, { groupId });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).groupClosed, true);
    const archived = db.prepare("SELECT tag, leader_user_id FROM territory_groups WHERE id = ?").get(groupId);
    assert.equal(archived.tag, null);
    assert.equal(archived.leader_user_id, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM territory_group_invites WHERE group_id = ? AND status = 'pending'").get(groupId).n, 0);

    // The freed tag can be used again, and the closed group drops off the leaderboard.
    makeGroup("New Ridge", "RIDGE", [[solo, "leader"]]);
    const admin = makeUser("76561198137456735", "Territory Admin"); // Allowlisted Territory admin.
    const state = await (await fetch(root + "/api/territory-wars/state", { headers: { cookie: sessionCookie(admin) } })).json();
    assert.ok(Array.isArray(state.leaderboard));
    assert.ok(!(state.leaderboard || []).some(row => row.id === groupId));

    // Nobody can leave while their group is in a live attack.
    const fightGroup = makeGroup("Swamp Rats", "RATS", [[fighter, "leader"]]);
    const eventId = Number(db.prepare("INSERT INTO territory_events (name, status) VALUES ('Test war', 'live')").run().lastInsertRowid);
    db.prepare(`INSERT INTO territory_attacks (event_id, attacker_group_id, status, declared_by_user_id, declared_at, starts_at)
      VALUES (?, ?, 'active', ?, datetime('now'), datetime('now'))`).run(eventId, fightGroup, fighter);
    res = await leave(fighter, { groupId: fightGroup });
    assert.equal(res.status, 409);
    assert.equal(role(fightGroup, fighter), "leader");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

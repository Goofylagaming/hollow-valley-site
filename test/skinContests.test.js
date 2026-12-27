"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-skin-contests-"));
process.env.DB_PATH = path.join(dir, "test.sqlite");
process.env.SKIN_CONTESTS_ENABLED = "1";
const { db } = require("../server/db");
const contests = require("../server/services/skinContests");
const automation = require("../server/services/automationWebsiteClient");

const DAY = 86_400_000;
const T0 = Date.parse("2027-01-01T00:00:00Z");
const id = (n) => `765611980000000${String(n).padStart(2, "0")}`;
const preset = (n, extra = {}) => ({ id: `p${n}`, owner_steam_id: id(n), name: `Skin ${n}`, species: "Carnotaurus", skin: { body: { r: 1, g: 0.5, b: 0 } }, ...extra });
const make = (extra = {}) => contests.create({ title: "Summer", theme: "Warm", entryDays: 7, votingDays: 3, prizes: [5000, 2000], by: id(99), ...extra }, { now: T0 });
const enter = (c, n, extra = {}, now = T0 + n) => contests.enter({ contestId: c.id, steamId: id(n), author: `Player ${n}`, presetId: `p${n}`, presets: [preset(n, extra)] }, { now });
const VOTING = { now: T0 + 8 * DAY };
const vote = (c, n, entryId, at = VOTING) => contests.vote({ contestId: c.id, steamId: id(n), entryId }, at);

test.beforeEach(() => {
  db.exec("DELETE FROM skin_contest_votes; DELETE FROM skin_contest_entries; DELETE FROM skin_contests; DELETE FROM users");
  for (let n = 1; n <= 9; n += 1) db.prepare("INSERT INTO users (steam_id, username, created_at) VALUES (?,?,'2026-06-01 00:00:00')").run(id(n), `Player ${n}`);
});
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("an entry is hidden until staff approve it, and keeps the colours it was entered with", () => {
  const c = make();
  const e = enter(c, 1);
  assert.equal(contests.list(id(2), { now: T0 + DAY }).current[0].entries.length, 0);
  assert.equal(contests.list(id(1), { now: T0 + DAY }).current[0].myEntry.status, "pending");
  contests.review(e.id, "approved", id(99), { now: T0 + DAY });
  const seen = contests.list(null, { now: T0 + DAY }).current[0];
  assert.equal(seen.entries[0].colours.body, "#ff8000");
  assert.doesNotMatch(JSON.stringify(seen), /7656|preset/);
});

test("only a player's own ordinary design can be entered, once, before entries close", () => {
  const c = make({ species: "Carnotaurus" });
  assert.throws(() => enter(c, 1, { owner_steam_id: id(2) }), /made yourself/);
  assert.throws(() => enter(c, 1, { membershipPremium: true }), /made yourself/);
  assert.throws(() => enter(c, 1, { exclusive: true }), /made yourself/);
  assert.throws(() => enter(c, 1, { species: "Triceratops" }), /Carnotaurus/);
  enter(c, 1);
  assert.equal(enter(c, 1, { species: "universal" }).replaced, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM skin_contest_entries").get().n, 1);
  assert.throws(() => enter(c, 2, {}, T0 + 7 * DAY), { status: 409 });
});

test("one changeable vote each, never for yourself, and not from an account made after voting opened", () => {
  const c = make();
  const [a, b] = [enter(c, 1), enter(c, 2)];
  for (const e of [a, b]) contests.review(e.id, "approved", id(99), { now: T0 + DAY });
  assert.throws(() => vote(c, 3, a.id, { now: T0 + DAY }), { status: 409 });
  assert.throws(() => vote(c, 1, a.id), /own skin/);
  vote(c, 3, a.id); vote(c, 3, b.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM skin_contest_votes").get().n, 1);
  assert.equal(contests.list(id(3), VOTING).current[0].myVote, b.id);
  assert.equal("votes" in contests.list(id(3), VOTING).current[0].entries[0], false);
  db.prepare("UPDATE users SET created_at='2027-01-08 12:00:00' WHERE steam_id=?").run(id(4));
  assert.throws(() => vote(c, 4, a.id), /newer than this vote/);
  assert.throws(() => vote(c, 50, a.id), /newer than this vote/);
  // Rejecting an entry gives its votes back.
  contests.review(b.id, "rejected", id(99), VOTING);
  assert.equal(contests.list(id(3), VOTING).current[0].myVote, null);
});

test("winners need a vote, the earlier entry wins a tie, and each prize is paid once", async () => {
  const c = make({ prizes: [5000, 2000, 1000] });
  const e = [1, 2, 3].map((n) => enter(c, n));
  for (const x of e) contests.review(x.id, "approved", id(99), { now: T0 + DAY });
  vote(c, 4, e[1].id); vote(c, 5, e[0].id);
  contests.finish(T0 + 9 * DAY);
  assert.equal(contests.list(null, { now: T0 + 9 * DAY }).past.length, 0);
  contests.finish(T0 + 10 * DAY);
  const [past] = contests.list(null, { now: T0 + 11 * DAY }).past;
  assert.deepEqual(past.entries.map((x) => [x.name, x.place, x.prize]), [["Skin 1", 1, 5000], ["Skin 2", 2, 2000], ["Skin 3", null, 0]]);
  const paid = [];
  let fail = true;
  const credit = async (p) => { if (fail) { fail = false; throw new Error("offline"); } paid.push(p); };
  await contests.payPending(credit); await contests.payPending(credit); await contests.payPending(credit);
  assert.deepEqual(paid.map((p) => p.amount).sort(), [2000, 5000]);
  assert.ok(paid.every((p) => /^skincontest:[\w:-]{8,100}$/.test(p.rewardKey)));
  contests.finish(T0 + 12 * DAY);
  await contests.payPending(credit);
  assert.equal(paid.length, 2);
});

test("a cancelled contest pays nobody and leaves the page", () => {
  const c = make();
  contests.review(enter(c, 1).id, "approved", id(99), { now: T0 + DAY });
  contests.cancel(c.id);
  contests.finish(T0 + 20 * DAY);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM skin_contest_entries WHERE prize > 0").get().n, 0);
  assert.equal(contests.list(null, { now: T0 }).current.length, 0);
  assert.throws(() => contests.cancel(c.id), { status: 409 });
});

test("prizes and dates are limited, and nothing works while switched off", () => {
  assert.throws(() => make({ prizes: [20001] }), /prizes/);
  assert.throws(() => make({ prizes: [100, 200] }), /lower place/);
  assert.throws(() => make({ entryDays: 0 }), /1 to 30/);
  assert.throws(() => make({ title: " " }), /Title/);
  assert.deepEqual(contests.list(id(1), { env: {} }), { enabled: false, current: [], past: [] });
  assert.throws(() => contests.create({}, { env: {} }), { status: 503 });
});

test("the routes need a sign-in and the website's own origin, and read skins from the server", async (t) => {
  t.mock.method(automation, "listSkinPresets", async () => ({ presets: [preset(1)] }));
  const c = contests.create({ title: "Now", entryDays: 1, votingDays: 1, prizes: [10] });
  const app = express();
  let user = null;
  app.use((req, _res, next) => { req.user = user; req.isAuthenticated = () => Boolean(user); next(); });
  app.use("/api/skin-contests", require("../server/routes/skinContests"));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (what, body, origin = base) => fetch(`${base}/api/skin-contests/${c.id}/${what}`, { method: "POST", headers: { "Content-Type": "application/json", origin }, body: JSON.stringify(body) });
    assert.equal((await post("enter", { presetId: "p1" })).status, 401);
    user = { id: 1, steam_id: id(1), username: "Player 1" };
    assert.equal((await post("enter", { presetId: "p1" }, "https://elsewhere.example")).status, 403);
    assert.equal((await post("enter", { presetId: "p2", presets: [preset(2)] })).status, 400);
    assert.equal((await post("enter", { presetId: "p1" })).status, 200);
    assert.equal((await post("vote", { entryId: "x" })).status, 409);
    assert.equal((await post("withdraw", {})).status, 200);
  } finally { server.close(); }
});

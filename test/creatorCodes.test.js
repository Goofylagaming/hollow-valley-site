"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-creator-codes-"));
process.env.DB_PATH = path.join(dir, "test.sqlite");
process.env.CREATOR_CODES_ENABLED = "1";
const { db } = require("../server/db");
const codes = require("../server/services/creatorCodes");

const T0 = Date.parse("2027-01-01T00:00:00Z");
const DAY = 86_400_000;
const id = (n) => `765611980000000${String(n).padStart(2, "0")}`;
const make = (extra = {}) => codes.create({ code: "roarKiri", creator: "Kiri", amount: 500, maxUses: 2, days: 7, by: id(99), ...extra }, { now: T0 });
const use = (n, code = "ROARKIRI", now = T0 + 1) => codes.redeem({ steamId: id(n), code }, { now });
test.beforeEach(() => db.exec("DELETE FROM creator_code_uses; DELETE FROM creator_codes"));
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("each player can use a code once, in any case, until it is used up", () => {
  make();
  assert.deepEqual(use(1, " roarkiri "), { amount: 500, creator: "Kiri" });
  assert.throws(() => use(1), /already used/);
  use(2);
  assert.throws(() => use(3), /Every use/);
  assert.equal(codes.staffList({ now: T0 }).codes[0].state, "all used");
});

test("a code stops at its end date or when staff stop it, and can't be made twice", () => {
  const c = make();
  assert.throws(() => use(1, "ROARKIRI", T0 + 7 * DAY), /has ended/);
  codes.stop(c.id, { now: T0 });
  assert.throws(() => use(1), /has ended/);
  assert.throws(() => codes.stop(c.id), { status: 409 });
  assert.throws(() => make(), { status: 409 });
});

test("ten wrong codes in an hour blocks more guesses, and only for that player", () => {
  make();
  for (let i = 0; i < 10; i += 1) assert.throws(() => use(10, `WRONG${i}`), { status: 404 });
  assert.throws(() => use(10), { status: 429 });
  use(11);
  use(10, "ROARKIRI", T0 + 3_600_002);
});

test("each use is paid once, and a failed payment is tried again with the same key", async () => {
  make(); use(1); use(2);
  const calls = [];
  let fail = true;
  const credit = async (p) => { calls.push(p); if (fail) { fail = false; throw new Error("offline"); } };
  await codes.payPending(credit);
  assert.equal(codes.staffList({ now: T0 }).codes[0].failed, 1);
  await codes.payPending(credit); await codes.payPending(credit);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].rewardKey, calls[0].rewardKey);
  assert.ok(calls.every((c) => c.amount === 500 && /^creatorcode:[\w:-]{8,100}$/.test(c.rewardKey)));
  assert.equal(codes.staffList({ now: T0 }).codes[0].paid, 2);
});

test("coins, uses and dates are limited, and nothing works while switched off", () => {
  assert.throws(() => make({ amount: 5001 }), /Coins/);
  assert.throws(() => make({ amount: 1.5 }), /Coins/);
  assert.throws(() => make({ maxUses: 0 }), /players/);
  assert.throws(() => make({ days: 366 }), /365/);
  assert.throws(() => make({ code: "a b!" }), /letters and numbers/);
  assert.throws(() => codes.redeem({ steamId: id(1), code: "X" }, { env: {} }), { status: 503 });
});

test("the route needs a sign-in and the website's own origin", async () => {
  codes.create({ code: "NOWCODE", creator: "Kiri", amount: 10, maxUses: 5, days: 1 });
  const app = express();
  let user = null;
  app.use((req, _res, next) => { req.user = user; req.isAuthenticated = () => Boolean(user); next(); });
  app.use("/api/creator-codes", require("../server/routes/creatorCodes"));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (origin = base) => fetch(`${base}/api/creator-codes/redeem`, { method: "POST", headers: { "Content-Type": "application/json", origin }, body: JSON.stringify({ code: "nowcode" }) });
    assert.equal((await post()).status, 401);
    user = { id: 1, steam_id: id(1) };
    assert.equal((await post("https://elsewhere.example")).status, 403);
    assert.deepEqual(await (await post()).json(), { amount: 10, creator: "Kiri" });
    assert.equal((await post()).status, 409);
  } finally { server.close(); }
});

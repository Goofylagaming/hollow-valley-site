"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-ban-appeals-"));
process.env.DB_PATH = path.join(dir, "test.sqlite");
process.env.PLAYER_BANS_ENABLED = "1";
process.env.HV_SUPPORT_TICKETS_ENABLED = "true";
delete process.env.PUBLIC_SITE_URL;
const { db } = require("../server/db");
const bans = require("../server/services/playerBans");
const appeals = require("../server/services/banAppeals");
const tickets = require("../server/services/supportTickets");

const DAY = 24 * 3600_000;
const users = [];
function player(admin = 0) {
  const id = users.length + 1;
  const user = { id, steam_id: `765611980000000${String(id).padStart(2, "0")}`, username: `P${id}`, is_admin: admin };
  db.prepare("INSERT INTO users (id,steam_id,username,is_admin) VALUES (?,?,?,?)").run(id, user.steam_id, user.username, admin);
  users.push(user);
  return user;
}
const admin = player(1);
const body = "I was testing my new skin and hit a hatchling by accident. I am sorry about it.";
const ban = (user, minutes = 0, reason = "Killing hatchlings") => bans.ban({ steamId: user.steam_id, reason, minutes, by: admin.steam_id });

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("only a banned player can appeal, once at a time, and never sees who banned them", () => {
  const p = player();
  assert.throws(() => appeals.create(p, { body }), { code: "APPEAL_NOT_AVAILABLE" });
  ban(p);
  const before = appeals.mine(p);
  assert.equal(before.canAppeal, true);
  assert.equal(before.ban.reason, "Killing hatchlings");
  assert.ok(!JSON.stringify(before).includes(admin.steam_id));
  assert.throws(() => appeals.create(p, { body: "too short" }), { code: "INVALID_TICKET" });
  const out = appeals.create(p, { body });
  assert.equal(out.ticket.category, "ban-appeal");
  assert.equal(out.appeal.status, "pending");
  assert.equal(out.canAppeal, false);
  assert.throws(() => appeals.create(p, { body }), { code: "APPEAL_NOT_AVAILABLE" });
});

test("the ordinary ticket form cannot open an appeal", () => {
  assert.throws(() => tickets.create(player(), { category: "ban-appeal", subject: "Please unban me", body }), { code: "INVALID_TICKET" });
});

test("lifting ends the ban and answers the player", () => {
  const p = player();
  ban(p);
  const { ticket } = appeals.create(p, { body });
  assert.throws(() => appeals.decide(p, ticket.id, { decision: "lift", note: "ok then" }), { code: "ADMIN_REQUIRED" });
  const out = appeals.decide(admin, ticket.id, { decision: "lift", note: "Take care next time." });
  assert.equal(bans.activeBan(p.steam_id), null);
  assert.equal(out.stillBanned, null);
  assert.equal(out.appeal.status, "lifted");
  const seen = tickets.view(ticket.id, p);
  assert.equal(seen.ticket.status, "resolved");
  assert.match(seen.messages.at(-1).body, /has been lifted[\s\S]*Take care next time/);
  assert.throws(() => appeals.decide(admin, ticket.id, { decision: "deny", note: "changed my mind" }), { code: "APPEAL_NOT_AVAILABLE" });
});

test("lifting one of two bans says the other still applies", () => {
  const p = player();
  ban(p, 60, "Chat abuse");
  ban(p, 0);
  const { ticket } = appeals.create(p, { body });
  const out = appeals.decide(admin, ticket.id, { decision: "lift", note: "Lifted this one." });
  assert.equal(out.stillBanned.reason, "Chat abuse");
  assert.match(tickets.view(ticket.id, p).messages.at(-1).body, /another ban still applies/);
});

test("shortening only ever brings the end forward, and a refusal records nothing", () => {
  const p = player();
  ban(p, 2 * 24 * 60);
  const { ticket } = appeals.create(p, { body });
  assert.throws(() => appeals.decide(admin, ticket.id, { decision: "shorten", days: 5, note: "Shorter." }), { status: 409 });
  assert.equal(appeals.mine(p).appeal.status, "pending");
  assert.equal(tickets.view(ticket.id, p).messages.length, 1);
  assert.throws(() => appeals.decide(admin, ticket.id, { decision: "shorten", days: 0, note: "Shorter." }), { code: "INVALID_DECISION" });
  appeals.decide(admin, ticket.id, { decision: "shorten", days: 1, note: "One more day." });
  const left = Date.parse(bans.activeBan(p.steam_id).expiresAt) - Date.now();
  assert.ok(left <= DAY && left > DAY - 60_000);
});

test("a kept ban can be appealed again after 30 days", () => {
  const p = player();
  ban(p);
  const { ticket } = appeals.create(p, { body });
  appeals.decide(admin, ticket.id, { decision: "deny", note: "The clip shows it clearly." });
  assert.ok(bans.activeBan(p.steam_id));
  assert.throws(() => appeals.create(p, { body }), { code: "APPEAL_NOT_AVAILABLE" });
  assert.equal(appeals.mine(p, { now: Date.now() + 29 * DAY }).canAppeal, false);
  assert.equal(appeals.mine(p, { now: Date.now() + 31 * DAY }).canAppeal, true);
});

test("appeals stay shut when tickets are switched off", () => {
  const p = player();
  ban(p);
  process.env.HV_SUPPORT_TICKETS_ENABLED = "false";
  try {
    assert.equal(appeals.mine(p).canAppeal, false);
    assert.throws(() => appeals.create(p, { body }), { code: "TICKETS_DISABLED" });
  } finally { process.env.HV_SUPPORT_TICKETS_ENABLED = "true"; }
});

test("routes: origin, admin gate and ban errors", async () => {
  const p = player();
  ban(p, 24 * 60);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = users[Number(req.get("x-user")) - 1] || null; next(); });
  app.use("/api/support-tickets", require("../server/routes/supportTickets"));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (route, data, user, origin = base) => fetch(`${base}/api/support-tickets${route}`, {
    method: "POST", headers: { "content-type": "application/json", origin, "x-user": String(user.id) }, body: JSON.stringify(data),
  });
  try {
    assert.equal((await send("/ban-appeal", { body }, p, "https://evil.example")).status, 403);
    const made = await send("/ban-appeal", { body }, p);
    assert.equal(made.status, 201);
    const { ticket } = await made.json();
    assert.equal((await send(`/admin/${ticket.id}/appeal`, { decision: "lift", note: "Lifted." }, p)).status, 403);
    assert.equal((await send(`/admin/${ticket.id}/appeal`, { decision: "shorten", days: 9, note: "Shorter." }, admin)).status, 409);
    const view = await (await fetch(`${base}/api/support-tickets/admin/${ticket.id}`, { headers: { "x-user": "1" } })).json();
    assert.equal(view.appeal.ban.reason, "Killing hatchlings");
    assert.equal((await send(`/admin/${ticket.id}/appeal`, { decision: "lift", note: "Lifted." }, admin)).status, 200);
  } finally { await new Promise((r) => server.close(r)); }
});

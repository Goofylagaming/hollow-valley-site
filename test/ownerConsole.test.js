"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { scryptSync } = require("node:crypto");

process.env.DB_PATH = ":memory:";
process.env.OWNER_STEAM_ID = "76561198038977506";
process.env.SESSION_SECRET = "owner-console-test-session-secret";

const { db } = require("../server/db");
const { createApp } = require("../server/index");

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("owner console is hidden from everyone but the owner", async (t) => {
  const server = await listen(createApp());
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port;

  for (const route of ["/console", "/console/"]) {
    const res = await fetch(url + route, { redirect: "manual" });
    assert.equal(res.status, 404, route);
  }

  const password = "owner-console-safe-test-password";
  const salt = "owner-console-test-salt";
  db.prepare("INSERT OR IGNORE INTO users (steam_id, username, is_admin) VALUES (?,?,1)")
    .run(process.env.OWNER_STEAM_ID, "Owner");
  db.prepare("INSERT OR REPLACE INTO owner_logins (steam_id,email,password_salt,password_hash,session_version) VALUES (?,?,?,?,?)")
    .run(process.env.OWNER_STEAM_ID, "console-owner@example.com", salt,
      scryptSync(password, salt, 64).toString("hex"), "console-owner-version");
  const login = await fetch(url + "/auth/owner/login", {
    method: "POST",
    headers: { Origin: url, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "console-owner@example.com", password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];

  const page = await fetch(url + "/console", { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(page.headers.get("cache-control") || "", /no-store/);
  const html = await page.text();
  assert.match(html, /id="v-controls"/);
  assert.match(html, /\/assets\/console\.js/);
});

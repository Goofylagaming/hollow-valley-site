const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { randomBytes } = require("node:crypto");

process.env.DB_PATH = ":memory:";
process.env.SESSION_SECRET = "live-players-test-secret";
process.env.NODE_ENV = "test";
process.env.HOLLOW_VALLEY_API_TOKEN = "site-token-live-players";
process.env.AUTOMATION_ADMIN_TOKEN = "admin-token-live-players";

const { buildLivePlayersView, growthPercent, loadWebsiteAccounts } = require("../server/services/livePlayersView");
const { db } = require("../server/db");
const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/adminOperations");
const { createApp } = require("../server/index");
const { SqliteSessionStore } = require("../server/sessionStore");

const ALPHA = "76561198000000801";
const BRAVO = "76561198000000802";
const CHARLIE = "76561198000000803";
const DISCORD = "998877665544332211";
const SECRET_X = 424242.25;

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/admin-operations", router);
  return app;
}

function signedCookie(sid) {
  const signature = require("cookie-signature");
  return `connect.sid=${encodeURIComponent("s:" + signature.sign(sid, process.env.SESSION_SECRET))}`;
}

function sessionFor(userId) {
  const store = new SqliteSessionStore();
  const sid = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    store.set(sid, {
      cookie: { originalMaxAge: 600000, expires: new Date(Date.now() + 600000), httpOnly: true, sameSite: "lax" },
      userId,
    }, (error) => error ? reject(error) : resolve(signedCookie(sid)));
  });
}

function keysOf(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, found);
    return found;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      found.push(key);
      keysOf(child, found);
    }
  }
  return found;
}

function snapshot() {
  return {
    online: true,
    configured: true,
    source: "external-presence",
    checkedAt: "2026-11-30T01:00:00.000Z",
    maxPlayers: 100,
    players: [
      { steamId: CHARLIE, name: "Charlie\n", location: { x: SECRET_X, y: 2, z: 3 } },
      { steamId: ALPHA, name: "Alpha", health: 13.75 },
      { steamId: BRAVO, name: "Bravo" },
      { steamId: "not-a-steam-id", name: "Drop me", location: { x: SECRET_X } },
    ],
    characters: [
      {
        steamId: ALPHA,
        name: "Alpha",
        species: "Omniraptor",
        growth: 0.42,
        isPrime: true,
        health: 13.75,
        location: { x: SECRET_X, y: 8, z: 7 },
        discordId: DISCORD,
      },
      {
        steamId: CHARLIE,
        Class: "Tenontosaurus",
        Growth: 80,
        location: { x: SECRET_X },
      },
    ],
  };
}

test("live roster keeps staff fields and drops coordinates, vitals and Discord ids", () => {
  const view = buildLivePlayersView({
    snapshot: snapshot(),
    sessions: [
      {
        steam_id: ALPHA,
        started_at: "2026-11-30T00:20:00.000Z",
        last_seen_at: "2026-11-30T00:55:00.000Z",
        ended_at: null,
      },
      {
        steam_id: BRAVO,
        started_at: "2026-11-30T00:00:00.000Z",
        last_seen_at: "2026-11-30T00:10:00.000Z",
        ended_at: "2026-11-30T00:10:00.000Z",
      },
    ],
    accounts: [
      { steamId: ALPHA, username: "Alpha Site", discordId: DISCORD },
      { steam_id: CHARLIE, username: "Charlie Site", discord_id: "" },
    ],
  });

  assert.equal(view.readOnly, true);
  assert.equal(view.commandsEnabled, false);
  assert.deepEqual(view.players.map((player) => player.name), ["Alpha", "Bravo", "Charlie"]);
  assert.equal(view.players[0].species, "Omniraptor");
  assert.equal(view.players[0].growthPercent, 42);
  assert.equal(view.players[0].isPrime, true);
  assert.deepEqual(view.players[0].account, { website: true, discord: true, username: "Alpha Site" });
  assert.equal(view.players[0].attention, null);
  assert.equal(view.players[0].session.trackedMinutes, 35);
  assert.equal(view.players[0].session.open, true);
  assert.equal(view.players[1].species, null);
  assert.equal(view.players[1].growth, null);
  assert.equal(view.players[1].growthPercent, null);
  assert.equal(growthPercent(0), 0);
  assert.equal(view.players[1].account.website, false);
  assert.equal(view.players[1].attention, "No Hollow Valley account");
  assert.equal(view.players[1].session, null);
  assert.equal(view.players[2].species, "Tenontosaurus");
  assert.equal(view.players[2].growthPercent, 80);
  assert.equal(view.players[2].attention, "Discord not linked");
  assert.equal(view.server.playerCount, 3);
  assert.equal(view.server.maxPlayers, 100);
  assert.equal(view.server.delayed, false);
  assert.equal(view.presence.enabled, true);

  const cachedPresence = buildLivePlayersView({
    snapshot: { online: true, cached: true, stale: false, source: "external-presence", players: [], characters: [] },
  });
  assert.equal(cachedPresence.server.delayed, false);
  assert.equal(cachedPresence.server.source, "external-presence");
  const fallback = buildLivePlayersView({
    snapshot: { online: true, cached: true, source: "rcon-fallback", players: [], characters: [] },
  });
  assert.equal(fallback.server.delayed, true);
  assert.equal(fallback.server.source, "rcon-fallback");

  const encoded = JSON.stringify(view);
  assert.equal(encoded.includes(String(SECRET_X)), false);
  assert.equal(encoded.includes(DISCORD), false);
  assert.equal(encoded.includes("13.75"), false);
  for (const key of keysOf(view)) {
    assert.equal(/^(location|x|y|z|health|discordId|discord_id)$/i.test(key), false, key);
  }
});

test("offline and unavailable feeds do not invent online players or unlinked accounts", () => {
  const offline = buildLivePlayersView({
    snapshot: { ...snapshot(), online: false },
    accounts: [{ steamId: ALPHA, username: "Alpha Site", discordId: DISCORD }],
  });
  assert.deepEqual(offline.players, []);
  assert.equal(offline.server.online, false);

  const partial = buildLivePlayersView({
    snapshot: snapshot(),
    sessions: null,
    accounts: null,
    presenceAvailable: false,
    accountsAvailable: false,
  });
  assert.equal(partial.presence.available, false);
  assert.equal(partial.accounts.available, false);
  assert.equal(partial.players[0].account, null);
  assert.equal(partial.players[0].attention, null);
  assert.equal(partial.players[0].session, null);
});

test("website account lookup is limited to valid Steam IDs", () => {
  db.prepare("INSERT INTO users (steam_id, username, discord_id) VALUES (?, ?, ?)").run(ALPHA, "Alpha Site", DISCORD);
  const rows = loadWebsiteAccounts(db, [ALPHA, "nope", BRAVO]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].steamId, ALPHA);
  assert.equal(rows[0].discordId, DISCORD);
});

test("non-staff are denied the live players API before any automation read", async (t) => {
  let reads = 0;
  const originalSnapshot = automation.getServerSnapshot;
  const originalPresence = automation.getAdminPresence;
  automation.getServerSnapshot = async () => { reads += 1; return snapshot(); };
  automation.getAdminPresence = async () => { reads += 1; return { sessions: [] }; };
  t.after(() => {
    automation.getServerSnapshot = originalSnapshot;
    automation.getAdminPresence = originalPresence;
  });

  for (const user of [null, { id: 4, is_admin: 0, username: "Player" }]) {
    const server = await listen(appFor(user));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin-operations/live-players`);
    assert.equal(response.status, user ? 403 : 401);
    assert.equal(reads, 0);
  }
});

test("admins receive the read-only roster and a failed session feed stays explicit", async (t) => {
  const originalSnapshot = automation.getServerSnapshot;
  const originalPresence = automation.getAdminPresence;
  t.after(() => {
    automation.getServerSnapshot = originalSnapshot;
    automation.getAdminPresence = originalPresence;
  });
  automation.getServerSnapshot = async () => snapshot();
  automation.getAdminPresence = async () => {
    throw Object.assign(new Error("presence down"), { status: 503 });
  };
  db.prepare("INSERT INTO users (steam_id, username, discord_id) VALUES (?, ?, ?)").run(BRAVO, "Bravo Site", null);

  const server = await listen(appFor({ id: 2, is_admin: 1, username: "Staff" }));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin-operations/live-players`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const body = await response.json();
  assert.equal(body.readOnly, true);
  assert.equal(body.commandsEnabled, false);
  assert.equal(body.presence.available, false);
  assert.equal(body.presence.enabled, false);
  assert.equal(body.accounts.available, true);
  const bravo = body.players.find((player) => player.steamId === BRAVO);
  assert.equal(bravo.account.website, true);
  assert.equal(bravo.account.discord, false);
  assert.equal(JSON.stringify(body).includes(DISCORD), false);
  assert.equal(JSON.stringify(body).includes(String(SECRET_X)), false);
});

test("the live players page and API deny anonymous visitors and signed-in non-staff", async (t) => {
  const calls = [];
  const fake = express();
  fake.use((req, res) => {
    calls.push(`${req.method} ${req.path}`);
    if (req.method !== "GET") return res.status(500).json({ error: "write rejected" });
    const websiteToken = req.get("authorization") === `Bearer ${process.env.HOLLOW_VALLEY_API_TOKEN}`;
    const adminToken = req.get("authorization") === `Bearer ${process.env.AUTOMATION_ADMIN_TOKEN}`;
    if (req.path === "/api/website/server-snapshot" && websiteToken) {
      return res.json(snapshot());
    }
    if (req.path === "/api/admin/presence" && adminToken) {
      return res.json({
        sessions: [{
          steam_id: ALPHA,
          started_at: "2026-11-30T00:20:00.000Z",
          last_seen_at: "2026-11-30T00:55:00.000Z",
          ended_at: null,
        }],
      });
    }
    return res.status(401).json({ error: "unauthorized automation call" });
  });
  const backend = await listen(fake);
  process.env.AUTOMATION_SERVICE_URL = `http://127.0.0.1:${backend.address().port}`;
  t.after(() => new Promise((resolve) => backend.close(resolve)));

  const app = await listen(createApp());
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;

  const playerId = Number(db.prepare(
    "INSERT INTO users (steam_id, username, is_admin) VALUES (?, ?, 0)"
  ).run("76561198000000809", "Regular Player").lastInsertRowid);
  db.prepare(
    "INSERT OR IGNORE INTO users (steam_id, username, discord_id) VALUES (?, ?, ?)"
  ).run(ALPHA, "Alpha Site", DISCORD);
  const staffId = Number(db.prepare(
    "INSERT INTO users (steam_id, username, is_admin) VALUES (?, ?, 1)"
  ).run("76561198000000811", "Staff").lastInsertRowid);
  const playerCookie = await sessionFor(playerId);
  const staffCookie = await sessionFor(staffId);

  for (const target of ["/adminlive", "/adminlive.html", "/api/admin-operations/live-players"]) {
    const anonymous = await fetch(base + target, { redirect: "manual" });
    assert.equal(anonymous.status, 401, target);
    const player = await fetch(base + target, { redirect: "manual", headers: { Cookie: playerCookie } });
    assert.equal(player.status, 403, target);
    assert.equal(JSON.stringify(await player.json()).includes(ALPHA), false);
  }
  assert.deepEqual(calls, []);

  const page = await fetch(`${base}/adminlive`, { headers: { Cookie: staffCookie } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("cache-control"), /no-store/);
  const html = await page.text();
  assert.match(html, /Who is on the island/);
  assert.match(html, /data-read-only="true"/);
  assert.doesNotMatch(html, /Slay|Kick|Announce|Save/);
  assert.equal(html.includes(ALPHA), false);

  const api = await fetch(`${base}/api/admin-operations/live-players`, { headers: { Cookie: staffCookie } });
  assert.equal(api.status, 200);
  const body = await api.json();
  assert.equal(body.players.find((player) => player.steamId === ALPHA).account.discord, true);
  assert.equal(body.players.find((player) => player.steamId === ALPHA).session.trackedMinutes, 35);
  assert.equal(JSON.stringify(body).includes(DISCORD), false);
  assert.equal(JSON.stringify(body).includes(String(SECRET_X)), false);
  assert.deepEqual(calls.filter((call) => call.startsWith("POST")), []);
});

test("disabled presence tracking does not surface leftover sessions", async (t) => {
  const originalSnapshot = automation.getServerSnapshot;
  const originalPresence = automation.getAdminPresence;
  t.after(() => {
    automation.getServerSnapshot = originalSnapshot;
    automation.getAdminPresence = originalPresence;
  });
  automation.getServerSnapshot = async () => snapshot();
  automation.getAdminPresence = async () => ({
    summary: { enabled: false, active: 1 },
    sessions: [{
      steam_id: ALPHA,
      started_at: "2026-11-01T00:00:00.000Z",
      last_seen_at: "2026-11-01T01:00:00.000Z",
      ended_at: null,
    }],
  });
  const server = await listen(appFor({ id: 2, is_admin: 1 }));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin-operations/live-players`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.presence.available, true);
  assert.equal(body.presence.enabled, false);
  assert.equal(body.players.find((player) => player.steamId === ALPHA).session, null);
});

test("the staff page does not add game commands or publish the roster", () => {
  const root = path.join(__dirname, "..");
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const page = read("public/adminlive.html");
  const client = read("public/assets/admin-live-players.js");
  const route = read("server/routes/adminOperations.js");
  const nav = read("public/partials/nav.html");
  const server = read("server/index.js");
  const publicHome = read("public/index.html");
  const publicStatus = read("public/status.html");

  assert.match(page, /\/assets\/admin-live-players\.js\?v=1/);
  assert.match(client, /\/api\/admin-operations\/live-players/);
  assert.match(client, /if \(liveError\)/);
  assert.match(client, /Session tracking is turned off/);
  const renderPlayers = client.slice(client.indexOf("function renderPlayers"), client.indexOf("function renderSummary"));
  assert.ok(renderPlayers.indexOf("liveError") < renderPlayers.indexOf("not reporting as online"));
  assert.doesNotMatch(client, /method:\s*["']POST["']|\/slay|\/kick|\/announce|\/save|wipeCorpses|prime-grant/);
  assert.match(route, /router\.get\("\/live-players"/);
  assert.match(nav, /href="\/adminlive"/);
  assert.match(server, /adminlive: "adminlive\.html"/);
  assert.equal(publicHome.includes("/adminlive"), false);
  assert.equal(publicStatus.includes("/api/admin-operations/live-players"), false);
  assert.equal(publicStatus.includes(ALPHA), false);
});

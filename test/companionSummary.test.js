"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { buildSummary } = require("../server/services/companionSummary");
const { createCompanionRouter } = require("../server/routes/companion");

const NOW = Date.parse("2026-12-07T09:00:00Z");
const events = [
  { id: "1", title: "Rex hunt", status: "scheduled", startTime: "2026-12-07T09:30:00.000Z", url: "https://discord.com/events/1/1" },
  { id: "2", title: "Old", status: "completed", startTime: "2026-12-07T08:00:00.000Z" },
  { id: "3", title: "Next week", status: "scheduled", startTime: "2026-12-14T09:30:00.000Z" },
  { id: "4", title: "Running", status: "active", startTime: "2026-12-07T08:30:00.000Z", endTime: "2026-12-07T10:00:00.000Z" },
];
const friends = { friends: [{ steamId: "76561198000000001", username: "Zed", online: true }, { steamId: "76561198000000002", username: "Amy", online: true }, { username: "Off", online: false }], incoming: [{}] };

test("summary keeps upcoming events, online friend names only, and no Steam IDs", () => {
  const s = buildSummary({ status: { configured: true, online: true, playerCount: 12, maxPlayers: 100, lastChecked: "x" }, events, friends, signedIn: true, now: NOW });
  assert.deepEqual(s.events.map((e) => [e.title, e.live]), [["Running", true], ["Rex hunt", false]]);
  assert.deepEqual(s.friends, { online: ["Amy", "Zed"], total: 3, incomingRequests: 1 });
  assert.equal(s.server.online, true);
  assert.doesNotMatch(JSON.stringify(s), /7656119/);
  assert.equal(buildSummary({ status: null, events, friends, signedIn: false, now: NOW }).friends, null);
});

test("route is hidden until COMPANION_ENABLED and only reads friends when signed in", async (t) => {
  let enabled = false, friendCalls = 0;
  const app = express();
  app.use((req, _res, next) => { if (req.headers["x-user"]) req.user = { steam_id: req.headers["x-user"] }; next(); });
  app.use("/api/companion", createCompanionRouter({ enabled: () => enabled, getStatus: () => ({ configured: true, online: false }), getEvents: async () => events, getFriends: () => { friendCalls++; return friends; }, now: () => NOW }));
  const server = app.listen(0); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/companion/summary`;
  assert.equal((await fetch(url)).status, 404);
  enabled = true;
  const anon = await (await fetch(url)).json();
  assert.equal(anon.signedIn, false); assert.equal(anon.friends, null); assert.equal(friendCalls, 0);
  const me = await (await fetch(url, { headers: { "x-user": "76561198000000009" } })).json();
  assert.equal(me.friends.online.length, 2);
  assert.equal(friendCalls, 1);
});

test("summary lists active loot drops without coordinates", () => {
  const loot = { enabled: true, active: [{ id: 7, region: "Hot Springs", coins: 500, coords: { lat: 1, long: 2 } }] };
  assert.deepEqual(buildSummary({ status: null, events: [], friends: null, loot, signedIn: false }).lootDrops, [{ id: "7", region: "Hot Springs", coins: 500 }]);
  assert.deepEqual(buildSummary({ status: null, events: [], friends: null, loot: { enabled: false }, signedIn: false }).lootDrops, []);
});

test("summary gives Discord presence its app id and your own species only", () => {
  const status = { characters: [{ steamId: "76561198000000001", species: "Carnotaurus", growth: 0.5, location: { x: 1, y: 2 } }, { steamId: "76561198000000002", species: "Rex" }] };
  const s = buildSummary({ status, signedIn: true, steamId: "76561198000000001", discordClientId: "123456789012345678" });
  assert.deepEqual(s.playing, { species: "Carnotaurus", growthPct: 50 });
  assert.deepEqual(s.discord, { clientId: "123456789012345678" });
  assert.equal(JSON.stringify(s).includes("location"), false);
  const out = buildSummary({ status, signedIn: false, steamId: "76561198000000001", discordClientId: "bad" });
  assert.equal(out.playing, null);
  assert.equal(out.discord, null);
});

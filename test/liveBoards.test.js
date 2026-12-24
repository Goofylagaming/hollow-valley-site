"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
process.env.DB_PATH = ":memory:";
const { createService, nextRestartAt } = require("../server/services/liveBoards");
const { createBoardsRouter, createPostsRouter } = require("../server/routes/liveBoards");

const NOW = Date.parse("2026-12-25T02:00:00Z"); // 12:00 PM Brisbane
const later = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
const STEAM = "76561198000000501";

function fixtures(overrides = {}) {
  return {
    clock: () => NOW,
    log: { warn() {} },
    status: () => ({ configured: true, online: true, stale: false, playerCount: 23, maxPlayers: 100 }),
    combat: { getLeaderboard: async () => ({ mostKills: [{ username: "Chromie", steamId: STEAM, kills: 12 }, { username: "Zero", kills: 0 }] }) },
    client: {
      getDiscordScheduledEvents: async () => ({ events: [
        { title: "Old", status: "completed", startTime: later(-500) },
        { title: "Migration run", status: "scheduled", startTime: later(90) },
        { title: "Nest night", status: "active", startTime: later(-10) },
      ] }),
      listBounties: async () => ({ open: [{ target: { name: "Rexy", steamId: STEAM }, total: 5000, expiresAt: later(60) }] }),
      listAuctions: async () => ({ auctions: [
        { status: "active", itemType: "dino", item: { species: "BP_Tyrannosaurus_C", growth: 0.75, isPrime: true }, highBid: null, startPrice: 900, endsAt: later(30) },
        { status: "active", itemType: "skin", item: { species: "Carnotaurus", name: "Ember" }, highBid: 1200, bidCount: 1, endsAt: later(40) },
        { status: "active", itemType: "dino", item: { species: "Gone" }, startPrice: 1, endsAt: later(-1) },
      ] }),
      listDinoMarketplaceListings: async () => ({ listings: [
        { snapshot: { species: "Stegosaurus", growth: 1 }, price: 800, createdAt: later(-90), sellerSteamId: STEAM },
        { snapshot: { species: "Deinosuchus", growth: 0.5 }, price: 1500, createdAt: later(-5) },
      ] }),
    },
    ...overrides,
  };
}
const byId = (value) => Object.fromEntries(value.boards.map((b) => [b.id, b]));

test("boards carry the same facts the site shows, with no SteamIDs", async () => {
  const value = await createService(fixtures()).get();
  const b = byId(value);
  assert.deepEqual(value.boards.map((x) => x.id), ["server", "events", "leaderboard", "bounties", "auctions", "market"]);
  assert.equal(b.server.lines[0].detail, "23 of 100 players");
  assert.equal(b.server.lines[1].at, "2026-12-25T02:01:00.000Z");
  assert.deepEqual(b.events.lines.map((l) => [l.text, l.detail]), [["Nest night", "On now"], ["Migration run", ""]]);
  assert.deepEqual(b.leaderboard.lines.map((l) => l.text), ["Chromie"]);
  assert.equal(b.bounties.lines[0].detail, "5,000 coins");
  assert.deepEqual(b.auctions.lines.map((l) => `${l.text}: ${l.detail}`),
    ["Tyrannosaurus 75% Prime: starts at 900 coins", "Ember (Carnotaurus skin): 1,200 coins, 1 bid"]);
  assert.deepEqual(b.market.lines.map((l) => l.text), ["Deinosuchus 50%", "Stegosaurus 100%"]);
  assert.doesNotMatch(JSON.stringify(value), /\d{17}/);
});

test("restart times are 12:01 AM and 12:01 PM Brisbane", () => {
  assert.equal(nextRestartAt(Date.parse("2026-12-25T02:01:00Z")), "2026-12-25T14:01:00.000Z");
  assert.equal(nextRestartAt(Date.parse("2026-12-25T14:00:59Z")), "2026-12-25T14:01:00.000Z");
});

test("an unreadable source is left out or keeps its last lines, never shown as empty", async () => {
  let now = NOW;
  let fail = true;
  const f = fixtures({ clock: () => now });
  const list = f.client.listBounties;
  f.client.listBounties = async () => { if (fail) throw new Error("down"); return list(); };
  const service = createService(f);
  assert.equal(byId(await service.get()).bounties, undefined);
  fail = false; now += 61_000;
  assert.equal(byId(await service.get()).bounties.lines.length, 1);
  fail = true; now += 61_000;
  assert.equal(byId(await service.get()).bounties.lines.length, 1);
  now += 31 * 60_000;
  assert.equal(byId(await service.get()).bounties, undefined);
});

test("empty boards say so, and a server restart is not shown as online", async () => {
  const f = fixtures({ status: () => ({ configured: true, online: false, stale: false }) });
  f.client.listAuctions = async () => ({ auctions: [] });
  const b = byId(await createService(f).get());
  assert.equal(b.auctions.empty, "No auctions are running right now.");
  assert.equal(b.server.lines[0].text, "Offline");
});

test("routes are public and survive an outage", async (t) => {
  let down = false;
  const client = { getDiscordPosts: async () => { if (down) throw new Error("down"); return { posts: [{ id: "1", title: "Hi" }] }; } };
  const app = express();
  app.use("/boards", createBoardsRouter({ service: createService(fixtures()) }));
  app.use("/posts", createPostsRouter({ client, cacheMs: 0 }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  t.after(() => new Promise((r) => server.close(r)));
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).json();
  assert.equal((await get("/boards")).boards.length, 6);
  assert.equal((await get("/posts")).posts.length, 1);
  down = true;
  assert.equal((await get("/posts")).posts.length, 1);
});

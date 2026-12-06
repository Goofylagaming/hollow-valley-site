const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/auctions");

const PLAYER = "76561198000000301";
const ADMIN = "76561198000000302";
const AUCTION = "0f8fad5b-d9cb-469f-a165-70867728950e";

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/auctions", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/auctions`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("anyone can browse auctions; signed-in viewers are identified", async (t) => {
  const seen = [];
  stub(t, "listAuctions", async (viewer) => { seen.push(viewer); return { state: { enabled: true }, auctions: [] }; });
  assert.equal((await fetch(await withServer(t, null))).status, 200);
  assert.equal((await fetch(await withServer(t, { id: 1, steam_id: PLAYER }))).status, 200);
  assert.deepEqual(seen, [null, PLAYER]);
});

test("starting an auction uses the session Steam ID and never accepts a staff flag from the browser", async (t) => {
  let body = null;
  stub(t, "createAuction", async (args) => { body = args; return { auction: { id: AUCTION } }; });
  const url = await withServer(t, { id: 1, steam_id: PLAYER, username: "Goofy" });
  const response = await post(url, { itemType: "skin", presetId: "gold", startPrice: 100, steamId: ADMIN, staff: true, buyNowPrice: "" });
  assert.equal(response.status, 200);
  assert.equal(body.steamId, PLAYER);
  assert.equal(body.staff, false);
  assert.equal(body.sellerName, "Goofy");
  assert.equal(body.buyNowPrice, null);
  assert.match(body.idempotencyKey, /^auction:/);
});

test("players without Steam, or signed out, cannot start auctions or bid", async (t) => {
  stub(t, "createAuction", async () => { throw new Error("should not be called"); });
  assert.equal((await post(await withServer(t, null), {})).status, 401);
  assert.equal((await post(await withServer(t, { id: 1, steam_id: null }), {})).status, 400);
});

test("a bid needs explicit confirmation and carries the session Steam ID", async (t) => {
  let args = null;
  stub(t, "bidOnAuction", async (id, value) => { args = { id, ...value }; return { ok: true }; });
  const url = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await post(`${url}/${AUCTION}/bid`, { amount: 500 })).status, 400);
  assert.equal(args, null);
  assert.equal((await post(`${url}/${AUCTION}/bid`, { amount: 500, confirm: true, steamId: ADMIN })).status, 200);
  assert.deepEqual(args, { id: AUCTION, steamId: PLAYER, amount: 500 });
});

test("staff routes need an admin and always mark the auction as staff", async (t) => {
  let body = null;
  let cancel = null;
  stub(t, "createAuction", async (args) => { body = args; return { auction: { id: AUCTION } }; });
  stub(t, "cancelAuction", async (id, args) => { cancel = { id, ...args }; return { ok: true }; });
  stub(t, "listStaffAuctions", async () => ({ auctions: [] }));
  const playerUrl = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await fetch(`${playerUrl}/admin/all`)).status, 403);
  assert.equal((await post(`${playerUrl}/admin`, { itemType: "skin" })).status, 403);
  const adminUrl = await withServer(t, { id: 2, steam_id: ADMIN, is_admin: 1 });
  assert.equal((await fetch(`${adminUrl}/admin/all`)).status, 200);
  assert.equal((await post(`${adminUrl}/admin`, { itemType: "skin", presetId: "x", startPrice: 10 })).status, 200);
  assert.equal(body.staff, true);
  assert.equal(body.steamId, ADMIN);
  assert.equal((await post(`${adminUrl}/admin/${AUCTION}/cancel`)).status, 200);
  assert.deepEqual(cancel, { id: AUCTION, steamId: ADMIN, staffOverride: true });
});

test("a player cancel never sets the staff override", async (t) => {
  let cancel = null;
  stub(t, "cancelAuction", async (id, args) => { cancel = { id, ...args }; return { ok: true }; });
  const url = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await post(`${url}/${AUCTION}/cancel`, { staffOverride: true })).status, 200);
  assert.deepEqual(cancel, { id: AUCTION, steamId: PLAYER, staffOverride: false });
});

test("my-items combines parked dinosaurs and auctionable skins", async (t) => {
  stub(t, "listStoredDinos", async () => ({ dinos: [{ slot: "slot1", species: "Carnotaurus", growth: 1, isPrime: true }, { species: "No slot" }] }));
  stub(t, "listAuctionableSkins", async () => ({ skins: [{ presetId: "gold", name: "Gold", species: "Rex" }] }));
  const body = await (await fetch(`${await withServer(t, { id: 1, steam_id: PLAYER })}/my-items`)).json();
  assert.deepEqual(body.dinos, [{ slot: "slot1", species: "Carnotaurus", growth: 1, isPrime: true }]);
  assert.equal(body.skins[0].presetId, "gold");
});

test("automation refusals keep their status and code", async (t) => {
  stub(t, "bidOnAuction", async () => {
    const error = new Error("The minimum bid is 105 Valley Coin.");
    error.status = 409;
    error.payload = { error: error.message, code: "BID_TOO_LOW", minimumBid: 105 };
    throw error;
  });
  const response = await post(`${await withServer(t, { id: 1, steam_id: PLAYER })}/${AUCTION}/bid`, { amount: 100, confirm: true });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "BID_TOO_LOW");
  assert.equal(body.minimumBid, 105);
});

test("the auctions page and the marketplace card are wired up", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "auctions.html"), "utf8");
  const hub = fs.readFileSync(path.join(__dirname, "..", "public", "marketplace.html"), "utf8");
  assert.match(html, /\/assets\/auctions\.js\?v=1/);
  assert.match(html, /<div id="auction-app" hidden>/);
  assert.match(hub, /<article class="storage-card" id="marketplace-auctions-card" hidden>/);
  assert.match(hub, /data\?\.state\?\.enabled/);
});

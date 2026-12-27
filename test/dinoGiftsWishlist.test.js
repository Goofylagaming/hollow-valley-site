const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.DB_PATH = ":memory:";
const { db, sendFriendRequest, acceptFriendRequest, blockFriendUser } = require("../server/db");
const automation = require("../server/services/automationWebsiteClient");

const ANNA = "76561198000000021", BEN = "76561198000000022", CARA = "76561198000000023";
for (const [steamId, name] of [[ANNA, "Anna"], [BEN, "Ben"], [CARA, "Cara"]]) db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(steamId, name);
acceptFriendRequest(BEN, sendFriendRequest(ANNA, BEN).id);

let user = { steam_id: ANNA };
let base, server;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use("/gifts", require("../server/routes/dinoGifts"));
  app.use("/swaps", require("../server/routes/dinoSwaps"));
  app.use("/market", require("../server/routes/marketplace"));
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
async function call(path, method = "GET", body) {
  const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const ID = "11111111-1111-4111-8111-111111111111";
const gift = { id: ID, senderSteamId: ANNA, recipientSteamId: BEN, status: "pending", outcome: null, dino: { species: "Triceratops" } };

test("gifts only go to friends, with names instead of Steam IDs", async () => {
  const sent = [];
  automation.sendDinoGift = async (args) => { sent.push(args); return { gift }; };
  const body = { slot: "a", requestId: "request-1", confirm: true };
  for (const recipientSteamId of [CARA, ANNA, "nope"]) assert.equal((await call("/gifts", "POST", { ...body, recipientSteamId })).status, 403);
  assert.equal((await call("/gifts", "POST", { ...body, recipientSteamId: BEN, confirm: false })).status, 400);
  assert.equal(sent.length, 0);
  const ok = await call("/gifts", "POST", { ...body, recipientSteamId: BEN, steamId: CARA });
  assert.equal(ok.body.gift.player, "Ben");
  assert.doesNotMatch(JSON.stringify(ok.body), /7656/);
  assert.deepEqual(sent, [{ steamId: ANNA, recipientSteamId: BEN, slot: "a", requestKey: `gift:${ANNA}:request-1` }]);

  automation.listDinoGifts = async () => ({ enabled: true, dailyLimit: 3, incoming: [], outgoing: [gift] });
  assert.doesNotMatch(JSON.stringify((await call("/gifts")).body), /7656/);
  automation.decideDinoGift = async () => ({ pending: true, error: "slow" });
  assert.equal((await call(`/gifts/${ID}/cancel`, "POST")).status, 202);
  assert.equal((await call(`/gifts/${ID}/steal`, "POST")).status, 404);
  blockFriendUser(BEN, ANNA);
  assert.equal((await call("/gifts", "POST", { ...body, recipientSteamId: BEN })).status, 403);
  user = null;
  assert.equal((await call("/gifts")).status, 401);
  user = { steam_id: ANNA };
});

test("swaps show each player their own side, and only start between friends", async () => {
  db.exec("DELETE FROM friend_blocks");
  if (!require("../server/db").areFriends(ANNA, BEN)) acceptFriendRequest(BEN, sendFriendRequest(ANNA, BEN).id);
  const offerId = "22222222-2222-4222-8222-222222222222";
  const swap = { id: ID, starterSteamId: ANNA, partnerSteamId: BEN, status: "proposed", starterDino: { species: "Triceratops" }, partnerDino: { species: "Carnotaurus", offerId } };
  const sent = [];
  automation.startDinoSwap = async (args) => { sent.push(args); return { swap }; };
  automation.agreeDinoSwap = async (args) => { sent.push(args); return { pending: true, error: "slow" }; };
  automation.listDinoSwaps = async () => ({ enabled: true, swaps: [swap] });
  const body = { slot: "a", requestId: "request-1", confirm: true };
  assert.equal((await call("/swaps", "POST", { ...body, partnerSteamId: CARA })).status, 403);
  assert.equal((await call("/swaps", "POST", { ...body, partnerSteamId: BEN, wantedSpecies: "Dragon" })).status, 400);
  assert.equal((await call("/swaps", "POST", { ...body, partnerSteamId: BEN, confirm: false })).status, 400);
  assert.equal(sent.length, 0);
  assert.equal((await call("/swaps", "POST", { ...body, partnerSteamId: BEN, steamId: CARA })).status, 200);
  assert.deepEqual(sent.pop(), { steamId: ANNA, partnerSteamId: BEN, slot: "a", wantedSpecies: null, requestKey: `swap:${ANNA}:request-1` });
  assert.equal((await call(`/swaps/${ID}/agree`, "POST", { offerId })).status, 400);
  assert.equal((await call(`/swaps/${ID}/agree`, "POST", { offerId, confirm: true })).status, 202);
  assert.equal((await call("/swaps/nope/stop", "POST")).status, 404);
  const sideOf = async (steamId) => {
    user = { steam_id: steamId };
    const reply = (await call("/swaps")).body;
    assert.doesNotMatch(JSON.stringify(reply), /7656/);
    const [mine] = reply.swaps;
    return [mine.player, mine.give.species, mine.get.species];
  };
  assert.deepEqual(await sideOf(BEN), ["Anna", "Carnotaurus", "Triceratops"]);
  assert.deepEqual(await sideOf(ANNA), ["Ben", "Triceratops", "Carnotaurus"]);
});

test("the wishlist marks matching listings, never your own", async () => {
  const listing = (id, extra = {}) => ({ id, price: 500, snapshot: { species: "Triceratops", growth: 0.8, gender: "Female", isPrime: false, mutationList: ["Mutation_CellularRegeneration"], ...extra } });
  automation.listDinoMarketplaceListings = async () => ({ listings: [listing("one"), listing("mine"), listing("male", { gender: "Male" }), listing("other", { species: "Carnotaurus" }), { ...listing("dear"), price: 5000 }] });
  automation.listMyDinoMarketplaceListings = async () => ({ listings: [{ id: "mine" }] });
  for (const bad of [{ species: "Dragon" }, { species: "Triceratops", gender: "x" }, { species: "Triceratops", maxPrice: -1 }]) {
    assert.equal((await call("/market/wishlist", "POST", bad)).status, 400);
  }
  const { body } = await call("/market/wishlist", "POST", { species: "triceratops", gender: "Female", mutation: "cellular regen", maxPrice: "1000" });
  assert.deepEqual((await call("/market/wishlist")).body.wishes[0].matches, ["one"]);
  user = { steam_id: BEN };
  assert.equal((await call(`/market/wishlist/${body.wish.id}`, "DELETE")).body.ok, false);
  user = { steam_id: ANNA };
  assert.equal((await call(`/market/wishlist/${body.wish.id}`, "DELETE")).body.ok, true);
  for (let i = 0; i < 10; i += 1) await call("/market/wishlist", "POST", { species: "Triceratops" });
  assert.equal((await call("/market/wishlist", "POST", { species: "Triceratops" })).status, 400);
});

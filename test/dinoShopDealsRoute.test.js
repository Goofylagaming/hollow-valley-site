const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";

const automation = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/marketplace");

const PLAYER = "76561198000000951";

function appFor(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user || null; next(); });
  app.use("/api/marketplace", router);
  return app;
}

async function withServer(t, user) {
  const server = await new Promise((resolve) => {
    const s = appFor(user).listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/marketplace`;
}

function stub(t, name, fn) {
  const original = automation[name];
  automation[name] = fn;
  t.after(() => { automation[name] = original; });
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("the catalogue passes through sale prices and stock", async (t) => {
  stub(t, "listMarketplaceCatalog", async () => ({ catalog: [{
    id: "dino:troodon:49", item_type: "dino", price: 1000, name: "Troodon 49%",
    payload: { speciesId: "troodon", growthTier: "49", growthPercent: 49 },
    pricing: { base: 1000, final: 800, salePercent: 20, supporterPercent: 0 }, stock: { remaining: 3, initial: 5 },
  }] }));
  const body = await (await fetch(`${await withServer(t, null)}/catalog`)).json();
  assert.equal(body[0].pricing.final, 800);
  assert.equal(body[0].stock.remaining, 3);
});

test("a non-supporter never gets a supporter discount, whatever the browser sends", async (t) => {
  let seen = null;
  stub(t, "purchaseMarketplaceItem", async (args) => { seen = args; return { order: { status: "pending" } }; });
  const url = await withServer(t, { id: 99999, steam_id: PLAYER });
  const response = await post(`${url}/catalog/dino:troodon:49/buy`, { supporterTier: "legend" });
  assert.equal(response.status, 202);
  assert.equal(seen.supporterTier, null);
  assert.equal(seen.steamId, PLAYER);
});

test("deal routes are staff-only", async (t) => {
  let call = null;
  stub(t, "dinoShopDeals", async (action, body) => { call = { action, body }; return { ok: true }; });
  const playerUrl = await withServer(t, { id: 1, steam_id: PLAYER });
  assert.equal((await fetch(`${playerUrl}/deals`)).status, 403);
  assert.equal((await post(`${playerUrl}/deals/sale`, { name: "x" })).status, 403);
  const adminUrl = await withServer(t, { id: 2, steam_id: PLAYER, is_admin: 1 });
  assert.equal((await post(`${adminUrl}/deals/nope`, {})).status, 404);
  assert.equal((await post(`${adminUrl}/deals/stock`, { catalogId: "dino:troodon:49", remaining: 5 })).status, 200);
  assert.equal(call.action, "stock");
  assert.equal(call.body.remaining, 5);
});

test("the shop page carries filters, deal display and the staff panel", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const html = read("public/marketplace-official.html");
  const js = read("public/assets/marketplace.js");
  assert.match(html, /id="tier-select"/);
  assert.match(html, /id="shop-search"/);
  assert.match(html, /id="shop-deals-admin" class="bodydrop-panel" hidden/);
  assert.match(html, /marketplace\.js\?v=17/);
  assert.match(js, /function shopSoldOut/);
  assert.match(js, /if \(!state\.enabled\) return;/);
});

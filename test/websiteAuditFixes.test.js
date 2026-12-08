const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

process.env.DB_PATH = ":memory:";
process.env.SESSION_SECRET = "website-audit-fixes-test-secret";

const { createApp } = require("../server/index");
const automation = require("../server/services/automationWebsiteClient");
const marketplaceRouter = require("../server/routes/marketplace");

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("pages and API responses carry baseline browser security headers", async (t) => {
  const server = await listen(createApp());
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const route of ["/", "/marketplace", "/api/me"]) {
    const response = await fetch(base + route, { redirect: "manual" });
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", route);
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN", route);
    assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'self'", route);
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin", route);
  }
});

test("marketplace purchases reuse the browser's key, scoped to the signed-in player", async (t) => {
  const seen = [];
  const originalCatalog = automation.purchaseMarketplaceItem;
  const originalListing = automation.buyDinoMarketplaceListing;
  automation.purchaseMarketplaceItem = async (args) => { seen.push(args.idempotencyKey); return { order: { status: "fulfilled" } }; };
  automation.buyDinoMarketplaceListing = async (args) => { seen.push(args.idempotencyKey); return {}; };
  t.after(() => {
    automation.purchaseMarketplaceItem = originalCatalog;
    automation.buyDinoMarketplaceListing = originalListing;
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, steam_id: "76561190000000001" }; next(); });
  app.use("/api/marketplace", marketplaceRouter);
  const server = await listen(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/marketplace`;
  const post = (url, body) => fetch(base + url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  await post("/catalog/7/buy", { idempotencyKey: "retry-key-123" });
  await post("/catalog/7/buy", { idempotencyKey: "retry-key-123" });
  assert.equal(seen[0], "website-marketplace:76561190000000001:retry-key-123");
  assert.equal(seen[1], seen[0], "a retried click sends the same key");

  await post("/listings/9/buy", { idempotencyKey: "listing-key-456" });
  assert.equal(seen[2], "website-p2p-buy:76561190000000001:listing-key-456");

  await post("/catalog/7/buy", { idempotencyKey: "bad key!<script>" });
  await post("/catalog/7/buy");
  assert.match(seen[3], /^website-marketplace:76561190000000001:[0-9a-f-]{36}$/);
  assert.match(seen[4], /^website-marketplace:76561190000000001:[0-9a-f-]{36}$/);
  assert.notEqual(seen[3], seen[4]);
});

test("home page starts the server status request before the signed-in summaries", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "assets", "home-v2.js"), "utf8");
  const loadHome = source.slice(source.indexOf("async function loadHome"));
  assert.ok(loadHome.indexOf("loadServerStatus()") < loadHome.indexOf("loadMe()"));
});

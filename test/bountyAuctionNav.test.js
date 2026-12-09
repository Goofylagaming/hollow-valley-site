"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("nav links players to the bounty board and auction house", () => {
  const nav = fs.readFileSync(path.join(root, "public", "partials", "nav.html"), "utf8");
  assert.match(nav, /href="\/bounties"/);
  assert.match(nav, /href="\/auctions"/);
});

test("/bounties and /auctions serve their own pages", () => {
  const server = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
  const routes = server.match(/const PAGE_ROUTES = \[([^\]]*)\]/)[1];
  assert.match(routes, /"bounties"/);
  assert.match(routes, /"auctions"/);
  assert.ok(fs.existsSync(path.join(root, "public", "bounties.html")));
  assert.ok(fs.existsSync(path.join(root, "public", "auctions.html")));
});

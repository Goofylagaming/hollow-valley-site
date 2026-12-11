"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("nav links players to /world and /inventory", () => {
  const nav = fs.readFileSync(path.join(root, "public", "partials", "nav.html"), "utf8");
  assert.match(nav, /href="\/world"/);
  assert.match(nav, /href="\/inventory"/);
});

test("/world and /inventory serve their own pages", () => {
  const server = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
  const routes = server.match(/const PAGE_ROUTES = \[([^\]]*)\]/)[1];
  assert.match(routes, /"world"/);
  assert.match(routes, /"inventory"/);
  assert.ok(fs.existsSync(path.join(root, "public", "world.html")));
  assert.ok(fs.existsSync(path.join(root, "public", "inventory.html")));
});

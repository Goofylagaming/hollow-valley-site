const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const publicRoot = path.resolve(__dirname, "../public");

test("Hollow Valley navigation no longer links to Primalbound (it lives on primalboundgame.com)", () => {
  const nav = fs.readFileSync(path.join(publicRoot, "partials/nav.html"), "utf8");
  assert.doesNotMatch(nav, /primalbound/i);
});

test("Home page loads the shared navigation and mobile menu retains external links", () => {
  const home = fs.readFileSync(path.join(publicRoot, "index.html"), "utf8");
  const common = fs.readFileSync(path.join(publicRoot, "assets/common.js"), "utf8");
  const mobileStyles = fs.readFileSync(path.join(publicRoot, "assets/snapshot-ui.css"), "utf8");
  assert.match(home, /id="nav-slot"/);
  assert.match(common, /fetch\("\/partials\/nav\.html\?v=/);
  assert.match(mobileStyles, /\.snapshot-topbar \.main-nav\.open > a:not\(\[hidden\]\)/);
});

test("a stale cached nav partial cannot bring the Primalbound link back", () => {
  const common = fs.readFileSync(path.join(publicRoot, "assets/common.js"), "utf8");
  const home = fs.readFileSync(path.join(publicRoot, "index.html"), "utf8");
  const server = fs.readFileSync(path.resolve(__dirname, "../server/index.js"), "utf8");
  assert.match(common, /\/partials\/nav\.html\?v=liveplayers1/);
  assert.match(common, /querySelector\("#primalbound-nav-link"\)\?\.remove\(\)/);
  const commonVersion = home.match(/\/assets\/common\.js\?v=(\d+)/);
  assert.ok(commonVersion && Number(commonVersion[1]) >= 22);
  assert.match(server, /app\.get\("\/partials\/nav\.html"/);
  assert.match(server, /no-store, max-age=0, must-revalidate/);
});

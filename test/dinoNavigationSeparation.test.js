const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("Dino Storage and Dino History stay accessible inside My Stuff while Wallet remains separate", () => {
  const nav = read("public/partials/nav.html");
  const group = nav.match(/id="my-stuff-nav-group"[\s\S]*?<\/div>\s*<\/div>/)?.[0] || "";
  assert.match(group, /href="\/mydinos"[^>]*>Dino history/i);
  assert.match(group, /href="\/dinostorage\/"[^>]*>Dino storage/i);
  assert.match(group, /href="\/profile"/);
  // UI 2027: Wallet and Quests are their own entries in the My Valley menu and tab bar.
  assert.match(group, /href="\/wallet">Wallet/);
  assert.match(group, /href="\/quests">Quests/);
});

test("Dino Storage page shows its restored Prime tracker and keeps survivor listings in Marketplace", () => {
  const html = read("public/dinostorage/index.html");
  assert.match(html, /Dino Storage\./);
  assert.match(html, /id="storage-grid"/);
  assert.match(html, /mydinos\.js/);
  assert.match(html, /id="prime-tracker-card"/);
  assert.match(html, /mydinos-marketplace\.js/);
  assert.doesNotMatch(html, /Your survivor listings\./);
});

test("Dino History no longer loads the DinoStorage frontend", () => {
  const html = read("public/mydinos.html");
  const js = read("public/assets/dinohistory.js");
  assert.match(html, /Dino history\./);
  assert.match(html, /dinohistory\.js/);
  assert.doesNotMatch(html, /id="storage-grid"/);
  assert.doesNotMatch(html, /mydinos\.js/);
  assert.match(js, /\/api\/mydinos\/prime-tracker/);
});

test("survivor listing management remains in Marketplace", () => {
  const html = read("public/marketplace.html");
  const js = read("public/assets/marketplace-mine.js");
  assert.match(html, /Your survivor listings\./);
  assert.match(html, /marketplace-mine\.js/);
  assert.match(js, /\/api\/marketplace\/listings\/mine/);
  assert.match(js, /Dino Storage/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const release = path.join(root, "server-mods/SkinStudio/releases/v011.1-glow/Scripts/main.lua");
const installer = fs.readFileSync(path.join(root, "scripts/windows/Install-HollowValley-SkinStudioGlow.ps1"), "utf8");

test("SkinStudio v011.1 only adds premium glow to the live v011", () => {
  const lua = fs.readFileSync(release, "utf8");
  assert.match(lua, /^-- SkinStudio v011\.1/);
  assert.match(lua, /local MOD_VERSION = "v011\.1"/);
  assert.match(lua, /local GLOW_MAX = 4\.0/);
  assert.match(lua, /a < 0 or a > 1 then return nil end/);
  assert.match(lua, /extended = tostring\(raw\.extended or ""\) == "1"/);
  assert.match(lua, /parseColor\(raw\[key\], config\.extended and GLOW_MAX or 1\)/);
});

test("the glow installer is pinned to the exact v011.1 file", () => {
  const sha = crypto.createHash("sha256").update(fs.readFileSync(release)).digest("hex").toUpperCase();
  assert.match(installer, new RegExp(`\\$newSha = '${sha}'`));
  assert.match(installer, /\$liveSha = '098F0BD96D46E63A6896431822954D9B0E4E04D252CE927A81572538E6804018'/);
  assert.match(installer, /It does\s+(#\s+)?NOT restart the game/);
});

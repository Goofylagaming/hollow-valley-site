const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function read(file) {
  return fs.readFileSync(path.join(__dirname, "..", file), "utf8");
}

test("Admin Slay uses a dedicated audited AdminActions path", () => {
  const bridge = read("automation-platform/src/services/commandBridgeService.js");
  const service = read("automation-platform/src/services/adminActionsService.js");
  const adminRoutes = read("automation-platform/src/routes/adminRoutes.js");
  const websiteClient = read("server/services/automationWebsiteClient.js");
  const websiteRoutes = read("server/routes/adminOperations.js");

  assert.match(bridge, /admin_slay:\s*'AdminActions'/);
  assert.match(service, /verb:\s*'admin_slay'/);
  assert.match(service, /ADMIN_ACTION_COMMAND_FAILED/);
  assert.match(service, /ADMIN_ACTION_COMMAND_TIMEOUT/);
  assert.match(adminRoutes, /admin-actions\/slay/);
  assert.match(adminRoutes, /slay_player/);
  assert.match(websiteClient, /function slayAdminPlayer/);
  assert.match(websiteRoutes, /router\.get\("\/players"/);
  assert.match(websiteRoutes, /router\.post\("\/slay"/);
  assert.match(websiteRoutes, /req\.body\?\.confirm[^\n]+SLAY/);
});

test("CommandBridge v006.10 routes admin_slay, self_slay, teleport_to and private messages only to AdminActions", () => {
  const lua = read("server-mods/CommandBridge/Scripts/main.lua");
  assert.match(lua, /CommandBridge v006\.10/);
  assert.match(lua, /MOD_VERSION = "v006\.10"/);
  assert.match(lua, /AdminActions\/Saved\/inbox\.ndjson/);
  assert.match(lua, /verb == "admin_slay"/);
  assert.match(lua, /writeToAdminActionsInbox\(id, steam, \{"slay"\}\)/);
  assert.match(lua, /writeToAdminActionsInbox\(id, steam, \{"self_slay"\}\)/);
  assert.match(lua, /writeToAdminActionsInbox\(id, steam, \{"teleport_to", target\}\)/);
  assert.match(lua, /writeToAdminActionsInbox\(id, steam, \{"private_message", hex, style\}\)/);
  assert.match(lua, /string\.match\(hex, "\^\[0-9a-f\]\+\$"\)/);
  assert.match(lua, /writeToAdminActionsInbox\(id, steam, \{"message_probe"\}\)/);
});

test("AdminActions v009 resolves Steam target, applies zero health, teleports and messages privately", () => {
  const lua = read("server-mods/AdminActions/Scripts/main.lua");
  assert.match(lua, /AdminActions v010/);
  assert.match(lua, /MOD_VERSION = "v010"/);
  assert.match(lua, /GetControllerBySteamId\(steam\)/);
  assert.match(lua, /K2_GetPawn\(\)/);
  assert.match(lua, /SetSmited\(\)/);
  assert.match(lua, /SetHealth\(0\)/);
  assert.match(lua, /ForceNetUpdate\(\)/);
  assert.match(lua, /"source":"AdminActions"/);
  // v005 probes lightning-related names but does not call these unverified helpers.
  assert.doesNotMatch(lua, /SpawnLightning|TriggerLightning|LightningStrike/);
  // v006 self_slay reuses the zero-health path and skips the smite effect.
  assert.match(lua, /verb == "self_slay" then\s+return cmdSlay\(steam, \{ playerInitiated = true \}\)/);
  assert.match(lua, /if not opts\.playerInitiated then\s+smited, smiteErr = pcall\(function\(\) pawn:SetSmited\(\) end\)/);
  // v007 teleport_to moves the player next to the target and refuses self-targets.
  assert.match(lua, /verb == "teleport_to" then\s+return cmdTeleportTo\(steam, tokens\[2\]\)/);
  assert.match(lua, /K2_TeleportTo\(dest, rotation\)/);
  assert.match(lua, /You cannot teleport to yourself\./);
  // v008 private_message uses the game's own client functions, never RCON.
  assert.match(lua, /verb == "private_message" then\s+return cmdPrivateMessage\(steam, tokens\[2\], tokens\[3\]\)/);
  assert.match(lua, /auto = \{"SendNewChatMessage", "ClientShowNotification"\}/);
  assert.match(lua, /unfamiliar parameter/);
  assert.doesNotMatch(lua, /rcon/i);
});

test("Admin Hub renders connected player controls and requires browser confirmation", () => {
  const html = read("public/admin.html");
  const js = read("public/assets/admin.js");

  assert.match(html, /LIVE PLAYER CONTROLS/);
  assert.match(html, /id="admin-player-list"/);
  assert.match(js, /button\.textContent = "Slay"/);
  assert.match(js, /\/api\/admin-operations\/players/);
  assert.match(js, /\/api\/admin-operations\/slay/);
  assert.match(js, /confirm\(\`Slay/);
  assert.match(js, /confirm:\s*"SLAY"/);
});

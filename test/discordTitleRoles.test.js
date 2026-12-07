const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-titles-"));
process.env.DB_PATH = path.join(dir, "site.sqlite");
const { db } = require("../server/db");
const roles = require("../server/services/discordTitleRoles");

const ENV = { DISCORD_TITLE_ROLES_ENABLED: "1", DISCORD_ROLE_BOT_TOKEN: "t", DISCORD_GUILD_ID: "123456789012345678" };
const STEAM = "76561198000000801";
const DISCORD = "223456789012345678";

function fakeDiscord(memberRoles) {
  const calls = [];
  const request = async (p, { method = "GET" } = {}) => {
    calls.push(`${method} ${p}`);
    if (p.endsWith("/roles") && method === "GET") return [
      { id: "900000000000000001", name: "Valley Veteran" },
      { id: "900000000000000002", name: "Quest Master" },
      { id: "900000000000000003", name: "Moderator" },
    ];
    if (p.includes("/members/") && !p.includes("/roles/")) return { roles: memberRoles };
    return null;
  };
  return { calls, request };
}

test.before(() => {
  db.prepare("INSERT OR IGNORE INTO users (discord_id, steam_id, username) VALUES (?, ?, 'tester')").run(DISCORD, STEAM);
});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("off unless switched on and Discord is configured", async () => {
  assert.equal((await roles.syncTitleRoleForSteam(STEAM, { env: {} })).reason, "disabled");
});

test("the selected title becomes the only title role; other roles are untouched", async () => {
  roles._test.resetCache();
  db.prepare("INSERT INTO profile_title_choices (steam_id, title_id) VALUES (?, 'valley-veteran') ON CONFLICT(steam_id) DO UPDATE SET title_id = excluded.title_id").run(STEAM);
  const discord = fakeDiscord(["900000000000000002", "900000000000000003"]);
  const result = await roles.syncTitleRoleForSteam(STEAM, { env: ENV, request: discord.request });
  assert.deepEqual(result.changes.map((c) => c.action + ":" + c.titleId).sort(), ["added:valley-veteran", "removed:quest-master"]);
  assert.ok(!discord.calls.some((c) => c.includes("900000000000000003")), "non-title roles are never changed");
});

test("choosing no title removes the title role; a title with no Discord role is reported", async () => {
  roles._test.resetCache();
  db.prepare("UPDATE profile_title_choices SET title_id = NULL WHERE steam_id = ?").run(STEAM);
  const discord = fakeDiscord(["900000000000000001"]);
  const result = await roles.syncTitleRoleForSteam(STEAM, { env: ENV, request: discord.request });
  assert.deepEqual(result.changes.map((c) => c.action), ["removed"]);
  roles._test.resetCache();
  db.prepare("UPDATE profile_title_choices SET title_id = 'living-fossil' WHERE steam_id = ?").run(STEAM);
  const missing = await roles.syncTitleRoleForSteam(STEAM, { env: ENV, request: fakeDiscord([]).request });
  assert.equal(missing.missingRole, true);
});

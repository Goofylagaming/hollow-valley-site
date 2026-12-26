const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.OWNER_STEAM_ID = "76561198000000001";
const OWNER = "76561198000000001";
const MENTOR = "76561198000000002";
const MOD = "76561198000000003";
const PLAYER = "76561198000000004";
const OTHER = "76561198000000005";

const access = require("../server/services/consoleAccess");
const staff = require("../server/services/staffGameCommands");
const { db } = require("../server/db");

const ENV = { STAFF_GAME_COMMANDS_ENABLED: "1", CONSOLE_STAFF_ENABLED: "1", OWNER_STEAM_ID: OWNER };
let seq = 0;
function line(steamId, name, message) {
  seq += 1;
  return { id: "line" + String(seq).padStart(8, "0"), steamId, name, channel: "Global", message };
}
function run(lines, { now = Date.now(), online = [], bans } = {}) {
  const jobs = [];
  const result = staff.receiveChat(lines, {
    queue: (action, params, actor) => jobs.push({ action, params, actor }),
    getOnline: () => online,
    bans: bans || { strike: () => ({ activeStrikes: 1, autoBan: null }), ban: () => ({}) },
    now, env: ENV,
  });
  return { result, jobs, replies: jobs.filter((j) => j.action === "direct_message") };
}
function withEnv(t, vars) {
  const old = {};
  for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

const ownerAccess = access.accessFor({ steam_id: OWNER }, ENV);

test("mentor preset exists and moderators get the in-game powers", () => {
  assert.deepEqual(access.ROLES.mentor, ["players.view", "players.message", "help.respond"]);
  for (const p of ["help.respond", "players.teleport", "players.slay", "players.kick", "bans.manage"]) {
    assert.ok(access.ROLES.moderator.includes(p), p);
  }
  assert.ok(!access.ROLES.mentor.includes("players.kick"));
  assert.ok(!access.ROLES.mentor.includes("players.teleport"));
});

test("switched off: nothing is read or queued", () => {
  const jobs = [];
  const r = staff.receiveChat([line(OWNER, "Owner", "!announce hi")], { queue: () => jobs.push(1), env: {} });
  assert.equal(r.enabled, false);
  assert.equal(jobs.length, 0);
});

test("parses commands and durations", () => {
  assert.equal(staff.parseCommand("!tp Bob").name, "goto");
  assert.equal(staff.parseCommand("!rexevent start"), null, "other mods' commands are ignored");
  assert.equal(staff.parseCommand("hello"), null);
  assert.equal(staff.parseDuration("30m"), 30);
  assert.equal(staff.parseDuration("2h"), 120);
  assert.equal(staff.parseDuration("7d"), 7 * 1440);
  assert.equal(staff.parseDuration("perm"), 0);
  assert.equal(staff.parseDuration("forever"), null);
});

test("mentor can only reach players who asked for help", (t) => {
  withEnv(t, ENV);
  access.addStaff(ownerAccess, { steamId: MENTOR, name: "Mia", role: "mentor" });
  const online = [{ steamId: MENTOR, name: "Mia" }, { steamId: PLAYER, name: "NewPlayer" }, { steamId: OTHER, name: "Hunter" }];
  const now = Date.now();

  // Before any request: refused, no teleport queued.
  let r = run([line(MENTOR, "Mia", "!goto Hunter")], { now, online });
  assert.equal(r.jobs.filter((j) => j.action === "staff_teleport").length, 0);
  assert.match(r.replies[0].params.message, /no open help request/);

  // Player asks for help; the online mentor is pinged.
  r = run([line(PLAYER, "[GROUP-1] NewPlayer", "!helpme stuck in rocks")], { now, online });
  const ping = r.replies.find((j) => j.params.steamId === MENTOR);
  assert.ok(ping, "mentor pinged");
  const id = /Help #(\d+)/.exec(ping.params.message)[1];
  assert.ok(r.replies.some((j) => j.params.steamId === PLAYER && /sent to 1 staff/.test(j.params.message)));

  // Mentor goes to the request by number and by name.
  r = run([line(MENTOR, "Mia", `!goto ${id}`)], { now: now + 1000, online });
  assert.deepEqual(r.jobs.find((j) => j.action === "staff_teleport").params, { steamId: MENTOR, targetSteamId: PLAYER });
  r = run([line(MENTOR, "Mia", "!unstuck newpl")], { now: now + 2000, online });
  assert.deepEqual(r.jobs.find((j) => j.action === "staff_unstuck").params, { steamId: PLAYER });

  // Mentors cannot kick or slay.
  r = run([line(MENTOR, "Mia", "!kick NewPlayer")], { now: now + 3000, online });
  assert.equal(r.jobs.filter((j) => j.action === "kick").length, 0);
  assert.match(r.replies[0].params.message, /can't use !kick/);

  // Closed or expired requests stop working.
  run([line(MENTOR, "Mia", `!done ${id}`)], { now: now + 4000, online });
  r = run([line(MENTOR, "Mia", `!goto ${id}`)], { now: now + 5000, online });
  assert.equal(r.jobs.filter((j) => j.action === "staff_teleport").length, 0);

  const audit = access.auditLog({ actor: MENTOR }).map((a) => a.action);
  assert.ok(audit.includes("game_goto") && audit.includes("game_unstuck") && audit.includes("game_help_done"));
});

test("moderator can teleport, kick, slay, warn and ban anyone; bans over 30 days are owner-only", (t) => {
  withEnv(t, ENV);
  access.addStaff(ownerAccess, { steamId: MOD, name: "Max", role: "moderator" });
  const online = [{ steamId: MOD, name: "Max" }, { steamId: OTHER, name: "Hunter" }];
  const calls = [];
  const bans = {
    strike: (a) => { calls.push(["strike", a]); return { activeStrikes: 3, autoBan: { id: "b" } }; },
    ban: (a) => { calls.push(["ban", a]); return {}; },
  };
  const now = Date.now() + 60 * 60_000;
  let r = run([line(MOD, "Max", "!goto hunter")], { now, online, bans });
  assert.deepEqual(r.jobs.find((j) => j.action === "staff_teleport").params, { steamId: MOD, targetSteamId: OTHER });
  r = run([line(MOD, "Max", "!kick Hunter spawn camping")], { now, online, bans });
  assert.deepEqual(r.jobs.find((j) => j.action === "kick").params, { steamId: OTHER, reason: "spawn camping" });
  r = run([line(MOD, "Max", "!slay Hunter")], { now, online, bans });
  assert.equal(r.jobs.filter((j) => j.action === "staff_slay").length, 0, "slay needs a reason");
  r = run([line(MOD, "Max", "!slay Hunter killing in safe zone, again")], { now, online, bans });
  assert.equal(r.jobs.find((j) => j.action === "staff_slay").params.steamId, OTHER);
  assert.ok(r.replies.every((j) => !j.params.message.includes(",")), "commas never reach RCON");
  r = run([line(MOD, "Max", "!warn Hunter griefing")], { now, online, bans });
  assert.equal(calls[0][0], "strike");
  assert.ok(r.jobs.some((j) => j.action === "kick"), "auto-ban from strikes kicks");
  r = run([line(MOD, "Max", "!ban Hunter perm cheating")], { now: now + 60_000, online, bans });
  assert.equal(calls.filter((c) => c[0] === "ban").length, 0);
  assert.match(r.replies[0].params.message, /up to 30 days/);
  r = run([line(MOD, "Max", "!ban Hunter 7d cheating")], { now: now + 60_000, online, bans });
  assert.deepEqual(calls.find((c) => c[0] === "ban")[1].minutes, 7 * 1440);
  r = run([line(OWNER, "Goofy", "!ban Hunter perm cheating")], { now: now + 60_000, online, bans });
  assert.equal(calls.filter((c) => c[0] === "ban").pop()[1].minutes, 0);
});

test("!staff splits a long command list into private messages under 200 characters", (t) => {
  withEnv(t, ENV);
  const r = run([line(OWNER, "Goofy", "!staff")]);
  assert.ok(r.replies.length >= 2);
  assert.ok(r.replies.every((j) => j.params.message.length <= 200));
  const all = r.replies.map((j) => j.params.message).join(" ");
  for (const c of ["!helps", "!goto", "!kick", "!slay", "!warn", "!ban", "!announce"]) assert.ok(all.includes(c), c);
});

test("players without a role are refused and the same line is never run twice", (t) => {
  withEnv(t, ENV);
  const l = line(OTHER, "Hunter", "!announce free stuff");
  let r = run([l]);
  assert.equal(r.jobs.filter((j) => j.action === "announce").length, 0);
  assert.match(r.replies[0].params.message, /staff only/);
  r = run([l]);
  assert.equal(r.result.accepted, 0);
  assert.equal(r.jobs.length, 0);
});

test("staff team switch off: only the owner's commands work", (t) => {
  withEnv(t, ENV);
  const jobs = [];
  staff.receiveChat([line(MOD, "Max", "!announce hello")], {
    queue: (a) => jobs.push(a), getOnline: () => [], env: { ...ENV, CONSOLE_STAFF_ENABLED: "0" } });
  assert.ok(!jobs.includes("announce"));
  staff.receiveChat([line(OWNER, "Goofy", "!announce hello")], {
    queue: (a) => jobs.push(a), getOnline: () => [], env: { ...ENV, CONSOLE_STAFF_ENABLED: "0" } });
  assert.ok(jobs.includes("announce"));
});

test("staff jobs validate their parameters", () => {
  const { STAFF_ACTIONS } = require("../server/services/serverManagement");
  assert.deepEqual(STAFF_ACTIONS.staff_teleport({ steamId: MOD, targetSteamId: OTHER, x: 1 }), { steamId: MOD, targetSteamId: OTHER });
  assert.throws(() => STAFF_ACTIONS.staff_teleport({ steamId: MOD, targetSteamId: MOD }));
  assert.throws(() => STAFF_ACTIONS.staff_slay({ steamId: "123" }));
  assert.equal(STAFF_ACTIONS.set_growth, undefined, "staff can never change game settings from chat");
});

test("agent v0.8 reads only new ! chat lines and calls three fixed AdminActions verbs", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(script, /agentVersion = 'v0\.9\.5-care'/);
  assert.match(script, /staffActions = \$true/);
  assert.match(script, /\$Arguments\[0\] -notin @\('teleport_to', 'unstuck', 'slay', 'teleport_point'\)/);
  const reader = script.slice(script.indexOf("function Read-StaffChatLines"), script.indexOf("function Invoke-AdminActions"));
  assert.match(reader, /\$script:chatOffset = \$len/, "starts at the end of the log");
  assert.doesNotMatch(script, /Invoke-Expression|\biex\b|Stop-Process|Start-Process/i);

  const pattern = /\$chatPattern = '([^']+)'/.exec(script)[1];
  const re = new RegExp(pattern);
  const sample = "[2026.12.05-08.44.12:053][  2]LogTheIsleChatData: [2026.12.05-19.44.12] [Global] [GROUP-711290576] Player Name [76561198000000009]: !goto 12";
  const m = re.exec(sample);
  assert.equal(m.groups.name, "Player Name");
  assert.equal(m.groups.steam, "76561198000000009");
  assert.equal(m.groups.message, "!goto 12");
  assert.ok(re.exec(sample.replace("[Global] [GROUP-711290576] ", "[Spatial] ")));
  assert.equal(re.exec(sample.replace("!goto 12", "hello there")), null, "ordinary chat is not sent");
});

test.after(() => db.prepare("DELETE FROM console_staff").run());

test("agent v0.8.1 relays HerbiCare player messages with RCON 0x11 only", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const fn = script.slice(script.indexOf("function Send-HerbiCareMessages"), script.indexOf("function Invoke-AdminActions"));
  assert.match(fn, /HerbiCare\\Saved\\outbox\.ndjson/);
  assert.match(fn, /\$steam -notmatch '\^\\d\{17\}\$'/, "Steam ID must be 17 digits");
  assert.match(fn, /-replace ',', ' -'/, "commas cannot split the RCON arguments");
  assert.match(fn, /Select-Object -Last 10/, "at most 10 per poll");
  assert.match(fn, /-gt 120\) \{ continue \}/, "stale messages are dropped");
  assert.match(fn, /Invoke-HVRcon -Code 0x11 /);
  assert.doesNotMatch(fn, /Invoke-HVRcon -Code 0x(?!11)/, "no other RCON command");
  assert.match(script, /\$null = Send-HerbiCareMessages/);
});

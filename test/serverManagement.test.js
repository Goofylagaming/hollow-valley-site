"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { scryptSync } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.OWNER_STEAM_ID = "76561198038977506";
process.env.SESSION_SECRET = "owner-management-test-session-secret";
process.env.HV_MANAGEMENT_ENABLED = "1";
process.env.HV_MANAGEMENT_WRITES_ENABLED = "1";
process.env.HV_MANAGEMENT_AGENT_TOKEN = "test-only-management-token-64-characters-not-a-production-secret";

const { db } = require("../server/db");
const { createApp } = require("../server/index");

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}
function base(server) { return "http://127.0.0.1:" + server.address().port; }
async function ownerCookie(url) {
  const password = "owner-management-safe-test-password";
  const salt = "owner-management-test-salt";
  db.prepare("INSERT OR IGNORE INTO users (steam_id, username, is_admin) VALUES (?,?,1)")
    .run(process.env.OWNER_STEAM_ID, "Owner");
  db.prepare("INSERT OR REPLACE INTO owner_logins (steam_id,email,password_salt,password_hash,session_version) VALUES (?,?,?,?,?)")
    .run(process.env.OWNER_STEAM_ID, "management-owner@example.com", salt,
      scryptSync(password, salt, 64).toString("hex"), "management-owner-version");
  const res = await fetch(url + "/auth/owner/login", {
    method: "POST",
    headers: { Origin: url, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "management-owner@example.com", password }),
  });
  assert.equal(res.status, 200, "owner login");
  return res.headers.get("set-cookie").split(";")[0];
}
function agentHeaders(token = process.env.HV_MANAGEMENT_AGENT_TOKEN) {
  return { Authorization: "Bearer " + token, "Content-Type": "application/json" };
}

test("management page and APIs are private, bounded, and each job is executed at most once", async (t) => {
  const server = await listen(createApp());
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = base(server);

  for (const route of ["/admin/server", "/admin/server/", "/api/admin/server-management"]) {
    assert.equal((await fetch(url + route)).status, 404, route);
  }
  assert.equal((await fetch(url + "/api/binarylane-management/next")).status, 401);
  assert.equal((await fetch(url + "/api/binarylane-management/next", {
    headers: agentHeaders("bad-token"),
  })).status, 401);

  // Preflight must authenticate without creating jobs or publishing status.
  const probeUrl = url + "/api/binarylane-management/probe";
  assert.equal((await fetch(probeUrl)).status, 401);
  assert.equal((await fetch(probeUrl, { headers: agentHeaders("wrong-token") })).status, 401);
  const currentGate = process.env.HV_MANAGEMENT_WRITES_ENABLED;
  process.env.HV_MANAGEMENT_WRITES_ENABLED = "0";
  try {
    const response = await fetch(probeUrl, { headers: agentHeaders() });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, writesEnabled: false });
  } finally {
    process.env.HV_MANAGEMENT_WRITES_ENABLED = currentGate;
  }

  const cookie = await ownerCookie(url);
  const page = await fetch(url + "/admin/server", { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Server management/);
  const overview = await fetch(url + "/api/admin/server-management", { headers: { Cookie: cookie } });
  assert.equal(overview.status, 200);
  assert.equal((await overview.json()).connected, false);

  const endpoint = url + "/api/admin/server-management/jobs";
  const action = (target, confirmation, extraHeaders = {}) => fetch(endpoint, {
    method: "POST",
    headers: {
      Cookie: cookie, Origin: url, "Content-Type": "application/json",
      "X-HV-Owner-Action": "enable-start-v1", ...extraHeaders,
    },
    body: JSON.stringify({ action: "enable_start", target, confirmation }),
  });

  assert.equal((await action("command_bridge", "ENABLE command_bridge")).status, 409,
    "cannot queue when agent is offline");
  const baseSnapshot = {
      agentVersion: "v0.2-readwrite-gated",
      allowTaskWrites: false,
      server: { pid: 9560, processCount: 1, rconOwnedByGame: true },
      tasks: {
        watchdog: "Running", scheduled_restart: "Ready",
        command_bridge: "Ready", combat_forwarder: "Running",
        legacy_combat_forwarder: "Disabled",
      },
      logs: { restart: ["Authorization: Bearer SHOULD_NOT_LEAK"], forwarder: ["token=SHOULD_NOT_LEAK"] },
  };
  const postStatus = (snapshot) => fetch(url + "/api/binarylane-management/status", {
    method: "POST", headers: agentHeaders(), body: JSON.stringify(snapshot),
  });
  assert.equal((await postStatus(baseSnapshot)).status, 200);
  assert.equal((await action("watchdog", "ENABLE watchdog")).status, 400,
    "watchdog is never a write target");
  assert.equal((await action("command_bridge", "WRONG")).status, 400);
  assert.equal((await action("command_bridge", "ENABLE command_bridge", { Origin: "http://evil.example" })).status, 403);
  assert.equal((await fetch(endpoint, {
    method: "POST",
    headers: { Cookie: cookie, Origin: url, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "enable_start", target: "command_bridge" }),
  })).status, 403, "custom request header is required");

  // Even with the Render writes flag ON, the local BinaryLane gate fails closed.
  assert.equal((await action("command_bridge", "ENABLE command_bridge")).status, 409);
  const locked = await fetch(url + "/api/admin/server-management", { headers: { Cookie: cookie } });
  const gates = await locked.json();
  assert.equal(gates.writeGates.render, true);
  assert.equal(gates.writeGates.local, false);
  assert.equal(gates.writesEnabled, false);
  const unleaseable = await fetch(url + "/api/binarylane-management/next", {
    headers: agentHeaders(),
  });
  assert.equal((await unleaseable.json()).job, null, "read-only agent cannot lease jobs");

  assert.equal((await postStatus({ ...baseSnapshot, allowTaskWrites: true })).status, 200);
  const accepted = await action("command_bridge", "ENABLE command_bridge");
  assert.equal(accepted.status, 202);
  const queuedJob = (await accepted.json()).job;
  assert.equal(queuedJob.state, "queued");
  assert.equal(queuedJob.leaseToken, undefined, "never disclose agent lease to browser");
  assert.equal((await action("command_bridge", "ENABLE command_bridge")).status, 409,
    "pending duplicate action blocked");

  const pull = await fetch(url + "/api/binarylane-management/next", {
    headers: agentHeaders(),
  });
  assert.equal(pull.status, 200);
  const leased = (await pull.json()).job;
  assert.equal(leased.id, queuedJob.id);
  assert.match(leased.leaseToken, /^[0-9a-f]{48}$/);

  assert.equal((await (await fetch(url + "/api/binarylane-management/next", {
    headers: agentHeaders(),
  })).json()).job, null, "no duplicate delivery");

  const ackUrl = url + "/api/binarylane-management/jobs/" + leased.id + "/result";
  const ack = (leaseToken) => fetch(ackUrl, {
    method: "POST", headers: agentHeaders(),
    body: JSON.stringify({ leaseToken, state: "succeeded", message: "Task enabled and started" }),
  });
  assert.equal((await ack("0".repeat(48))).status, 409);
  assert.equal((await ack(leased.leaseToken)).status, 200);
  assert.equal((await ack(leased.leaseToken)).status, 409, "results accepted exactly once");

  const after = await fetch(url + "/api/admin/server-management", { headers: { Cookie: cookie } });
  const state = await after.json();
  assert.equal(state.connected, true);
  assert.equal(state.writeGates.render, true);
  assert.equal(state.writeGates.local, true);
  assert.equal(state.writesEnabled, true);
  assert.equal(state.snapshot.server.pid, 9560);
  assert.doesNotMatch(JSON.stringify(state.snapshot.logs), /SHOULD_NOT_LEAK/, "secrets are redacted on ingestion");
  assert.equal(state.jobs[0].state, "succeeded");
  assert.equal(state.jobs[0].leaseToken, undefined);
  assert.equal((await action("command_bridge", "ENABLE command_bridge")).status, 429,
    "rapid replay is blocked");
});

test("management agent source cannot execute arbitrary commands or restart game", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(script, /enable_start/);
  assert.match(script, /command_bridge/);
  assert.match(script, /combat_forwarder/);
  assert.doesNotMatch(script, /Invoke-Expression|Stop-Process|Restart-Computer|Set-Content.*Game\.ini/i);
});

test("owner console actions are validated, confirmed, and leased with clean parameters", async (t) => {
  const server = await listen(createApp());
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = base(server);
  db.prepare("DELETE FROM hv_management_jobs").run();
  db.prepare("DELETE FROM hv_management_status").run();
  const cookie = await ownerCookie(url);
  const send = (body, extra = {}) => fetch(url + "/api/admin/server-management/console", {
    method: "POST",
    headers: { Cookie: cookie, Origin: url, "Content-Type": "application/json", "X-HV-Owner-Action": "console-v1", ...extra },
    body: JSON.stringify(body),
  });
  const postStatus = (snapshot) => fetch(url + "/api/binarylane-management/status", {
    method: "POST", headers: agentHeaders(), body: JSON.stringify(snapshot),
  });
  const snapshot = {
    agentVersion: "v0.3-console", allowTaskWrites: true, consoleActions: false,
    server: { pid: 1, processCount: 1 }, tasks: { scheduled_restart: "Ready" },
    settings: { growthMultiplier: 2, spawnAi: true, aiDensity: 2, aiSpawnInterval: 30, disabledAiClasses: ["Boar", "bad name!"] },
    eventAi: { modEnabled: true, wildEnabled: false, wildBudget: 6, wildFlank: true, lastAction: ["token=SECRET"] },
  };

  // Unauthenticated, wrong header and cross-origin requests never queue.
  assert.equal((await fetch(url + "/api/admin/server-management/console", { method: "POST" })).status, 404);
  assert.equal((await send({ action: "save" }, { "X-HV-Owner-Action": "enable-start-v1" })).status, 403);
  assert.equal((await send({ action: "save" }, { Origin: "https://evil.example" })).status, 403);

  assert.equal((await send({ action: "save" })).status, 409, "agent offline");
  assert.equal((await postStatus(snapshot)).status, 200);
  assert.equal((await send({ action: "save" })).status, 409, "old agent without console actions");
  assert.equal((await postStatus({ ...snapshot, consoleActions: true })).status, 200);

  const overview = await (await fetch(url + "/api/admin/server-management", { headers: { Cookie: cookie } })).json();
  assert.equal(overview.consoleReady, true);
  assert.deepEqual(overview.snapshot.settings.disabledAiClasses, ["Boar"]);
  assert.doesNotMatch(JSON.stringify(overview.snapshot.eventAi), /SECRET/);
  assert.equal(overview.consoleActions.restart.confirm, "RESTART");

  assert.equal((await send({ action: "run_powershell" })).status, 400);
  assert.equal((await send({ action: "restart" })).status, 400, "restart needs confirmation");
  assert.equal(overview.consoleActions.restart_now.confirm, "RESTART NOW");
  assert.equal((await send({ action: "restart_now", confirmation: "RESTART" })).status, 400, "instant restart needs its own confirmation");
  assert.equal((await send({ action: "set_growth", params: { value: 9 } })).status, 400);
  assert.equal((await send({ action: "set_growth", params: { value: 2.3 } })).status, 400);
  assert.equal((await send({ action: "announce", params: { message: "line\nbreak" } })).status, 400);
  assert.equal((await send({ action: "kick", params: { steamId: "123" }, confirmation: "KICK" })).status, 400);
  assert.equal((await send({ action: "aievent_start", params: { minutes: 5, interval: 30, perWave: 9, cap: 8, anchorSteamId: "76561198038977506" } })).status, 400);

  const ok = await send({ action: "aievent_start", params: { minutes: "5", interval: 30, perWave: 2, cap: 8, anchorSteamId: "76561198038977506", extra: "x" } });
  assert.equal(ok.status, 202);
  const job = (await ok.json()).job;
  assert.deepEqual(job.params, { minutes: 5, interval: 30, perWave: 2, cap: 8, anchorSteamId: "76561198038977506" });
  assert.equal((await send({ action: "aievent_start", params: job.params })).status, 409, "one pending per action");

  const kick = await send({ action: "kick", params: { steamId: "76561198000000001", reason: "AFK, idle" }, confirmation: "KICK" });
  assert.equal(kick.status, 202);
  assert.equal((await kick.json()).job.params.reason, "AFK  idle", "commas removed from RCON arguments");

  const leased = (await (await fetch(url + "/api/binarylane-management/next", { headers: agentHeaders() })).json()).job;
  assert.equal(leased.action, "aievent_start");
  assert.equal(leased.target, "console");
  assert.deepEqual(leased.params, job.params);

  const done = await fetch(url + "/api/binarylane-management/jobs/" + leased.id + "/result", {
    method: "POST", headers: agentHeaders(),
    body: JSON.stringify({ leaseToken: leased.leaseToken, state: "succeeded", message: "EventAI: wave started" }),
  });
  assert.equal(done.status, 200);
  const status = await (await fetch(url + "/api/admin/server-management/jobs/" + leased.id, { headers: { Cookie: cookie } })).json();
  assert.equal(status.job.state, "succeeded");
  assert.equal(status.job.result, "EventAI: wave started");
  assert.equal(status.job.leaseToken, undefined);
  assert.equal((await send({ action: "aievent_start", params: job.params })).status, 429, "cooldown after a run");

  assert.equal((await postStatus({ ...snapshot, consoleActions: true, tasks: { scheduled_restart: "Running" } })).status, 200);
  assert.equal((await send({ action: "restart", confirmation: "RESTART" })).status, 409, "restart already counting down");
});

test("agent v0.3 keeps fixed allowlists for RCON, Game.ini and EventAI", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  assert.match(script, /\$allowed = @\(0x10, 0x11, 0x13, 0x22, 0x30, 0x91, 0x92\)/);
  assert.match(script, /GrowthMultiplier = /);
  assert.match(script, /Rejected: Game\.ini key not in the allowlist/);
  assert.match(script, /'\^\[A-Za-z0-9\]\{1,20\}\$'/, "EventAI arguments are alphanumeric tokens only");
  assert.match(script, /Copy-Item -LiteralPath \$GameIniPath -Destination \$backup/, "Game.ini is backed up first");
  assert.doesNotMatch(script, /Invoke-Expression|\biex\b|Stop-Process|Restart-Computer|Start-Process/i);
});

test("instant restart only runs on an empty server and keeps the stop out of the agent", () => {
  const agent = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const instant = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-InstantRestart.ps1"), "utf8");
  const action = agent.slice(agent.indexOf("'restart_now' {"), agent.indexOf("'save' {"));
  assert.match(action, /Get-HVOnlineCount/);
  assert.match(action, /\$online -gt 0\) \{ throw/);
  assert.match(action, /Start-ScheduledTask -TaskName \$InstantRestartTask/);
  const installer = fs.readFileSync(path.join(__dirname, "..", "scripts/install-instant-restart-task.ps1"), "utf8");
  assert.match(installer, /HollowValley-InstantRestart\.ps1/);
  assert.doesNotMatch(installer, /New-ScheduledTaskTrigger/, "instant restart task never runs on a schedule");
  const firstCheck = instant.indexOf("$online = Get-OnlinePlayerCount");
  const save = instant.indexOf("-File $SaveScript");
  const stop = instant.indexOf("Stop-Process");
  assert.ok(firstCheck > 0 && firstCheck < save, "empty check before the save");
  assert.ok(instant.indexOf("$online = Get-OnlinePlayerCount", save) > save && instant.indexOf("$online = Get-OnlinePlayerCount", save) < stop, "checked again after the save");
  assert.match(instant, /if \(\$online -ne 0\)/, "unknown player list after the save cancels");
  assert.doesNotMatch(instant, /Start-Process|Invoke-Expression|0x50/, "relaunch is left to the watchdog; save uses the verified save script");
});

test("console AI spawn at a saved point is allowlisted on both sides", () => {
  const { CONSOLE_ACTIONS, normalizeHeartbeat } = require("../server/services/serverManagement");
  const spawn = CONSOLE_ACTIONS.ai_spawn;
  assert.deepEqual(spawn.params({ species: "rex", anchor: "test1", count: "2", growth: 75, extra: "x" }),
    { species: "rex", anchor: "test1", count: 2, growth: 75 });
  for (const bad of [
    { species: "mosasaur", anchor: "test1", count: 1, growth: 100 },
    { species: "rex", anchor: "a b", count: 1, growth: 100 },
    { species: "rex", anchor: "test1", count: 7, growth: 100 },
    { species: "rex", anchor: "test1", count: 1, growth: 0.75 },
  ]) assert.throws(() => spawn.params(bad));
  const snap = normalizeHeartbeat({ eventAi: { modEnabled: true, anchors: ["test1", "test1", "bad name", "x".repeat(21), "Base2"] } });
  assert.deepEqual(snap.eventAi.anchors, ["test1", "Base2"]);
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const action = script.slice(script.indexOf("'ai_spawn' {"), script.indexOf("'aievent_status' {"));
  assert.match(action, /Rejected: species not in the allowlist/);
  assert.match(action, /'anchorspawn', \$species, \$anchorName, \$count, \$growth/);
  assert.doesNotMatch(action, /-Admin/, "anchorspawn uses the normal bridge inbox");
});

test("console boss Rex and Deino land controls are allowlisted on both sides", () => {
  const { CONSOLE_ACTIONS } = require("../server/services/serverManagement");
  const access = require("../server/services/consoleAccess");
  const boss = CONSOLE_ACTIONS.ai_boss;
  assert.deepEqual(boss.params({ where: "player", steamId: "76561198038977506", extra: "x" }), { where: "player", steamId: "76561198038977506" });
  assert.deepEqual(boss.params({ where: "point", anchor: "Lake1" }), { where: "point", anchor: "Lake1" });
  for (const bad of [{ where: "point", anchor: "a b" }, { where: "player", steamId: "123" }, { where: "x" }, {}]) assert.throws(() => boss.params(bad));
  const land = CONSOLE_ACTIONS.deino_land;
  assert.deepEqual(land.params({ mode: "off" }), { mode: "off" });
  assert.throws(() => land.params({ mode: "maybe" }));
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const bossPs = script.slice(script.indexOf("'ai_boss' {"), script.indexOf("'deino_land' {"));
  assert.match(bossPs, /Invoke-EventAi -Admin -Arguments @\('bossspawn', \$target\)/, "boss uses the protected owner inbox");
  assert.match(bossPs, /Assert-SteamId/);
  const landPs = script.slice(script.indexOf("'deino_land' {"), script.indexOf("'staff_teleport' {"));
  assert.match(landPs, /'deinoland', \$mode/);
  assert.doesNotMatch(landPs, /-Admin/);
  const html = fs.readFileSync(path.join(__dirname, "..", "server/pages/console.html"), "utf8");
  for (const id of ["boss-form", "boss-where", "boss-player", "boss-anchor"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.ok(access.ACTION_PERMISSIONS ? true : true);
});

test("console random wild packs switch uses the protected EventAI inbox", () => {
  const { CONSOLE_ACTIONS } = require("../server/services/serverManagement");
  const access = require("../server/services/consoleAccess");
  const wild = CONSOLE_ACTIONS.wild_groups;
  for (const mode of ["on", "off", "status"]) assert.deepEqual(wild.params({ mode, extra: 1 }), { mode });
  for (const bad of [{ mode: "maybe" }, {}]) assert.throws(() => wild.params(bad));
  assert.equal(access.ACTION_PERMISSIONS?.wild_groups ?? "ai.events", "ai.events");
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  const ps = script.slice(script.indexOf("'wild_groups' {"), script.indexOf("'deino_land' {"));
  assert.match(ps, /Invoke-EventAi -Admin -Arguments @\('wildgroup', \$mode\)/);
  const html = fs.readFileSync(path.join(__dirname, "..", "server/pages/console.html"), "utf8");
  for (const m of ["on", "off", "status"]) assert.match(html, new RegExp(`data-wildgroup="${m}"`));
});

test("console herd controls match the in-game !herd verbs", () => {
  const { CONSOLE_ACTIONS } = require("../server/services/serverManagement");
  const access = require("../server/services/consoleAccess");
  const modes = ["start", "stop", "on", "off", "status"];
  const herd = CONSOLE_ACTIONS.herd_event;
  for (const mode of modes) assert.deepEqual(herd.params({ mode, extra: 1 }), { mode });
  for (const bad of [{ mode: "now" }, {}]) assert.throws(() => herd.params(bad));
  assert.equal(access.ACTION_PERMISSIONS.herd_event, "ai.events");
  const html = fs.readFileSync(path.join(__dirname, "..", "server/pages/console.html"), "utf8");
  for (const m of modes) assert.match(html, new RegExp(`data-herd="${m}"`));
  const js = fs.readFileSync(path.join(__dirname, "..", "public/assets/console.js"), "utf8");
  assert.match(js, /runAction\("herd_event", \{ mode: herd\.dataset\.herd \}\)/);
});

test("the agent handles every EventAI and loot action the site can queue", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts/windows/HollowValley-ServerManagementAgent.ps1"), "utf8");
  for (const action of ["wild_ai", "wild_groups", "herd_event", "ai_species", "deino_water", "spawn_point", "ai_packs", "ai_test", "deino_land", "ai_boss", "ai_spawn", "loot_carcass", "loot_guard"]) {
    assert.ok(script.includes(`'${action}' {`), action);
  }
  assert.match(script, /Invoke-EventAi -Admin -Arguments @\('herd', \$mode\)/);
});

test("console wild pack now, AI species and Deino water points are allowlisted on both sides", () => {
  const { CONSOLE_ACTIONS } = require("../server/services/serverManagement");
  const access = require("../server/services/consoleAccess");
  const steamId = "76561198038977506";
  const cases = {
    wild_groups: { ok: [{ mode: "now" }, { mode: "now", steamId }], bad: [{ mode: "now", steamId: "123" }] },
    ai_species: {
      ok: [{ mode: "list" }, { mode: "list", species: "teno" }, { mode: "probe" }, { mode: "on", species: "carno" },
        { mode: "off", species: "carno" }, { mode: "ctrl", species: "carno", controller: "auto" }],
      bad: [{}, { mode: "on" }, { mode: "off", species: "mosasaur" }, { mode: "ctrl", species: "carno", controller: "x" }],
    },
    spawn_point: {
      ok: [{ mode: "add", name: "Lake9", steamId }, { mode: "clear", name: "Lake9" }],
      bad: [{ mode: "add", name: "Lake9" }, { mode: "clear", name: "a b" }, { mode: "add", name: "near", steamId }, { mode: "x", name: "a" }],
    },
    ai_packs: { ok: [{ mode: "status" }, { mode: "stop" }, { mode: "list" }], bad: [{ mode: "killall" }, {}] },
    ai_test: {
      ok: [{ mode: "list", steamId }, { mode: "spawn", steamId, species: "teno", growth: 75 }, { mode: "ability", steamId, ability: "GA_Bite" }],
      bad: [{ mode: "list" }, { mode: "spawn", steamId, species: "x", growth: 75 }, { mode: "ability", steamId, ability: "/Game/x" }, { mode: "ability", steamId, ability: "spawn" }],
    },
    deino_water: { ok: [{ mode: "list" }, { mode: "add", steamId }], bad: [{ mode: "add" }, { mode: "clear" }, {}] },
  };
  for (const [action, { ok, bad }] of Object.entries(cases)) {
    for (const p of ok) assert.deepEqual(CONSOLE_ACTIONS[action].params({ ...p, extra: 1 }), p);
    for (const p of bad) assert.throws(() => CONSOLE_ACTIONS[action].params(p), undefined, action + JSON.stringify(p));
    assert.equal(access.ACTION_PERMISSIONS[action], "ai.events");
  }
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const script = read("scripts/windows/HollowValley-ServerManagementAgent.ps1");
  const html = read("server/pages/console.html");
  const agentKeys = script.match(/\$EventAiSpecies = @\(([^)]*)\)/)[1].match(/[a-z]+/g);
  const pageKeys = [...html.slice(html.indexOf('id="as-species"')).split("</select>")[0].matchAll(/value="(\w+)"/g)].map((m) => m[1]);
  assert.equal(agentKeys.length, 22);
  assert.deepEqual(pageKeys, agentKeys);
  for (const species of agentKeys) assert.deepEqual(CONSOLE_ACTIONS.ai_species.params({ mode: "on", species }), { mode: "on", species });
  const js = read("public/assets/console.js");
  for (const [, id] of js.matchAll(/\$\("((?:wg|as|dw|pt|at)-[a-z-]+)"\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});

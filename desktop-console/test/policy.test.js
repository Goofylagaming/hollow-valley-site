"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../src/policy");

test("only the site and Steam sign-in open inside the app", () => {
  assert.equal(p.isAppUrl("https://hollowvalleyisle.com/console"), true);
  assert.equal(p.isAppUrl("https://steamcommunity.com/openid/login?x=1"), true);
  assert.equal(p.isAppUrl("https://steamcommunity.com/market"), false);
  assert.equal(p.isAppUrl("http://hollowvalleyisle.com/console"), false);
  assert.equal(p.isAppUrl("https://hollowvalleyisle.com.evil.example/console"), false);
  assert.equal(p.isAppUrl("https://discord.gg/hollowvalley"), false);
  assert.equal(p.isAppUrl("javascript:alert(1)"), false);
});

test("sign-in landing pages go to the console", () => {
  assert.equal(p.consoleRedirect("https://hollowvalleyisle.com/admin"), "https://hollowvalleyisle.com/console");
  assert.equal(p.consoleRedirect("https://hollowvalleyisle.com/console#ai-event"), null);
  assert.equal(p.consoleRedirect("https://steamcommunity.com/admin"), null);
});

test("alerts fire on changes, not on the first reading", () => {
  const up = p.summarize({ connected: true, snapshot: { server: { processCount: 1 } }, jobs: [
    { id: "a", target: "console", action: "save", label: "Save world", state: "running" },
    { id: "z", target: "command_bridge", action: "enable_start", state: "succeeded" },
  ] });
  assert.deepEqual(p.statusAlerts(null, up), []);
  const down = p.summarize({ connected: true, snapshot: { server: { processCount: 0 } }, jobs: [
    { id: "a", target: "console", action: "save", label: "Save world", state: "succeeded", result: "World save confirmed" },
  ] });
  const alerts = p.statusAlerts(up, down);
  assert.deepEqual(alerts.map((a) => a.title), ["Server is down", "Save world: done"]);
  assert.deepEqual(p.statusAlerts(down, down), [], "a finished job alerts once");
  const agentGone = p.summarize({ connected: false, jobs: [] });
  assert.equal(agentGone.serverUp, null);
  assert.deepEqual(p.statusAlerts(down, agentGone).map((a) => a.title), ["VPS agent offline"]);
});

test("start screen buttons map to fixed actions only", () => {
  assert.equal(p.localAction("hv-console:steam"), "steam");
  assert.equal(p.localAction("hv-console:switch"), "switch");
  assert.equal(p.localAction("hv-console:constructor"), null);
  assert.equal(p.localAction("https://hollowvalleyisle.com/console"), null);
  assert.equal(p.LOCAL_PATHS.steam, "/auth/steam?returnTo=/console");
});

test("only a refused console page counts as no access", () => {
  assert.equal(p.accessDenied("https://hollowvalleyisle.com/console", 404), true);
  assert.equal(p.accessDenied("https://hollowvalleyisle.com/console", 200), false);
  assert.equal(p.accessDenied("https://hollowvalleyisle.com/console", 502), false);
  assert.equal(p.accessDenied("https://hollowvalleyisle.com/other", 404), false);
  assert.equal(p.accessDenied("https://steamcommunity.com/console", 404), false);
});

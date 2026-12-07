"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const p = require("../src/policy");

test("only the site and Steam sign-in open inside the app", () => {
  assert.equal(p.isAppUrl("https://hollowvalleyisle.com/companion"), true);
  assert.equal(p.isAppUrl("https://steamcommunity.com/openid/login"), true);
  assert.equal(p.isAppUrl("https://hollowvalleyisle.com.evil.example/"), false);
  assert.equal(p.isAppUrl("https://discord.gg/hollowvalley"), false);
});

test("only the voice page on the site may use the microphone", () => {
  assert.equal(p.allowPermission("media", "https://hollowvalleyisle.com/voice"), true);
  assert.equal(p.allowPermission("media", "https://hollowvalleyisle.com/companion"), false);
  assert.equal(p.allowPermission("geolocation", "https://hollowvalleyisle.com/voice"), false);
  assert.equal(p.allowPermission("media", "https://evil.example/voice"), false);
});

test("alerts fire on changes, events once, and never on the first reading", () => {
  const now = Date.parse("2026-12-07T09:00:00Z");
  const a = { server: { known: true, online: true, playerCount: 5 }, events: [], friends: { online: ["Ann"], total: 3, incomingRequests: 0 } };
  const notified = new Set();
  assert.deepEqual(p.alerts(null, { ...a, events: [] }, now, notified), []);
  const b = { server: { known: true, online: false }, events: [{ id: "e1", title: "Rex hunt", startTime: "2026-12-07T09:10:00Z" }], friends: { online: ["Ann", "Bo"], total: 3, incomingRequests: 1 } };
  assert.deepEqual(p.alerts(a, b, now, notified).map((x) => x.title), ["Hollow Valley went offline", "Event starting soon", "Bo is online", "New friend request"]);
  assert.deepEqual(p.alerts(b, b, now, notified), [], "nothing repeats");
  const far = { ...b, events: [{ id: "e2", title: "Later", startTime: "2026-12-07T12:00:00Z" }] };
  assert.deepEqual(p.alerts(b, far, now, notified), []);
});

test("tray text summarises status", () => {
  assert.equal(p.trayText(null), "Hollow Valley Companion");
  assert.equal(p.trayText({ server: { known: true, online: true, playerCount: 12 }, friends: { online: ["A", "B"] } }), "Hollow Valley: online, 12 players, 2 friend(s) online");
});

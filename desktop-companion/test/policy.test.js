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

test("global hotkeys need a modifier unless they are F-keys or numpad keys", () => {
  assert.equal(p.validAccelerator("F8"), true);
  assert.equal(p.validAccelerator("Num5"), true);
  assert.equal(p.validAccelerator("CommandOrControl+Shift+V"), true);
  assert.equal(p.validAccelerator("Alt+M"), true);
  assert.equal(p.validAccelerator("V"), false, "a bare letter would steal typing from the game");
  assert.equal(p.validAccelerator("Shift+Shift+V"), false);
  assert.equal(p.validAccelerator("Hyper+V"), false);
  assert.equal(p.validAccelerator(""), false);
  assert.equal(p.validAccelerator(42), false);
});

test("settings are cleaned up and fall back to defaults", () => {
  assert.deepEqual(p.sanitizeSettings(null), JSON.parse(JSON.stringify(p.DEFAULT_SETTINGS)));
  const s = p.sanitizeSettings({ hotkeys: { talk: "V", overlay: "F9", voiceWindow: "F9" }, voice: { mode: "shout" }, overlay: { opacity: 5, size: 10, corner: "middle", enabled: "yes" }, app: { alerts: false } });
  assert.equal(s.hotkeys.talk, "F8", "invalid key falls back to the default");
  assert.equal(s.hotkeys.voiceWindow, "F9");
  assert.equal(s.hotkeys.overlay, "", "a key already used by another action is cleared");
  assert.equal(s.voice.mode, "open");
  assert.equal(s.overlay.opacity, 1);
  assert.equal(s.overlay.size, 220);
  assert.equal(s.overlay.corner, "top-right");
  assert.equal(s.overlay.enabled, false);
  assert.equal(s.app.alerts, false);
  assert.equal(p.sanitizeSettings({ hotkeys: { talk: "" } }).hotkeys.talk, "", "a key can be cleared");
});

test("overlay sits in the chosen corner of the work area", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(p.overlayBounds(area, "top-right", 300), { x: 1604, y: 16, width: 300, height: 390 });
  assert.deepEqual(p.overlayBounds(area, "bottom-left", 300), { x: 16, y: 634, width: 300, height: 390 });
});

test("each window only shows its own page; the rest of the site opens in the browser", () => {
  const S = "https://hollowvalleyisle.com";
  assert.equal(p.allowedInWindow(S + "/companion", "main"), true);
  assert.equal(p.allowedInWindow(S + "/companion#friends", "main"), true);
  assert.equal(p.allowedInWindow(S + "/auth/steam?returnTo=/companion", "main"), true);
  assert.equal(p.allowedInWindow("https://steamcommunity.com/openid/login?x=1", "main"), true);
  assert.equal(p.allowedInWindow(S + "/", "main"), false);
  assert.equal(p.allowedInWindow(S + "/quests", "main"), false);
  assert.equal(p.allowedInWindow(S + "/companion-old", "main"), false);
  assert.equal(p.allowedInWindow(S + "/voice", "main"), false);
  assert.equal(p.allowedInWindow(S + "/voice", "voice"), true);
  assert.equal(p.allowedInWindow(S + "/overlay?clear=1", "overlay"), true);
  assert.equal(p.allowedInWindow(S + "/livemap", "overlay"), false);
  assert.equal(p.allowedInWindow("https://evil.example/companion", "main"), false);
});

test("voice device ids and volume are kept within safe limits", () => {
  const s = p.sanitizeSettings({ voice: { micId: "abc123==", speakerId: "<script>", volume: 3 } });
  assert.equal(s.voice.micId, "abc123==");
  assert.equal(s.voice.speakerId, "");
  assert.equal(s.voice.volume, 1);
  assert.equal(p.sanitizeSettings({ app: { startInTray: true } }).app.startInTray, true);
});

test("The Isle is found in the Windows process list", () => {
  const csv = '"System Idle Process","0","Services","0","8 K"\r\n"TheIsleClient-Win64-Shipping.exe","4120","Console","1","3,100,000 K"\r\n';
  assert.equal(p.gameRunning(csv), true);
  assert.equal(p.gameRunning('"steam.exe","1","Console","1","90 K"\r\n"NotTheIsle.exe","2","Console","1","1 K"'), false);
  assert.equal(p.gameRunning(null), false);
  assert.equal(p.GAME_LAUNCH_URL, "steam://rungameid/376210");
});

test("game settings default on for voice and off for the overlay", () => {
  assert.deepEqual(p.sanitizeSettings(null).game, { autoVoice: true, autoOverlay: false });
  assert.deepEqual(p.sanitizeSettings({ game: { autoVoice: false, autoOverlay: "yes" } }).game, { autoVoice: false, autoOverlay: false });
});

test("diagnostics hide Steam ids and device ids", () => {
  const out = p.redact('user 76561198012345678 {"micId": "abc123", "speakerId": "def"}');
  assert.equal(out.includes("76561198012345678"), false);
  assert.equal(out.includes("abc123"), false);
  assert.match(out, /\[steamid\]/);
});

test("loot drop alerts fire once per new drop, and each alert kind has its own switch", () => {
  const notified = new Set();
  const prev = { server: { known: true, online: true }, events: [], friends: null, lootDrops: [] };
  const next = { ...prev, lootDrops: [{ id: "4", region: "Hot Springs", coins: 500 }] };
  const first = p.alerts(prev, next, Date.now(), notified);
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "loot");
  assert.match(first[0].body, /500 Valley Coin near Hot Springs/);
  assert.equal(p.alerts(prev, next, Date.now(), notified).length, 0);
  const s = p.sanitizeSettings({ alerts: { loot: false } });
  assert.equal(p.alertAllowed(s, "loot"), false);
  assert.equal(p.alertAllowed(s, "event"), true);
  assert.equal(p.alertAllowed(p.sanitizeSettings({ app: { alerts: false } }), "server"), false);
});

test("hold-to-talk takes side mouse buttons and keys, never left or right click", () => {
  assert.equal(p.sanitizeSettings(null).voice.holdKey, "Mouse4");
  assert.equal(p.sanitizeSettings({ voice: { mode: "hold", holdKey: "CapsLock" } }).voice.mode, "hold");
  assert.equal(p.sanitizeSettings({ voice: { holdKey: "CapsLock" } }).voice.holdKey, "CapsLock");
  assert.equal(p.sanitizeSettings({ voice: { holdKey: "Mouse1" } }).voice.holdKey, "Mouse4");
  assert.equal(p.validHoldKey("Escape"), false);
  assert.equal(p.mouseHoldKey(4), "Mouse4");
  assert.equal(p.mouseHoldKey(1), null);
  assert.equal(p.mouseHoldKey(2), null);
});

test("new friend messages alert once, never on the first reading", () => {
  const notified = new Set();
  const a = { messages: { unread: 1, latest: [{ id: 1, from: "Bravo", preview: "hi" }] } };
  assert.deepEqual(p.alerts(null, a, Date.now(), notified), []);
  const b = { messages: { unread: 2, latest: [{ id: 2, from: "Bravo", preview: "you there?" }, { id: 1, from: "Bravo", preview: "hi" }] } };
  const out = p.alerts(a, b, Date.now(), notified);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "messages");
  assert.equal(out[0].title, "Message from Bravo");
  assert.equal(out[0].section, "friends");
  assert.deepEqual(p.alerts(b, b, Date.now(), notified), []);
  const settings = p.sanitizeSettings({ alerts: { messages: false } });
  assert.equal(p.alertAllowed(settings, "messages"), false);
  assert.equal(p.alertAllowed(p.sanitizeSettings({}), "messages"), true);
});

test("only the live map may load inside a frame of the main window", () => {
  const site = "https://hollowvalleyisle.com";
  assert.equal(p.allowedInFrame(site + "/livemap?embed=1", "main", site), true);
  assert.equal(p.allowedInFrame(site + "/marketplace", "main", site), false);
  assert.equal(p.allowedInFrame("https://evil.example/livemap", "main", site), false);
  assert.equal(p.allowedInFrame(site + "/livemap", "overlay", site), false);
  assert.equal(p.allowedInFrame("about:blank", "main", site), true);
});

test("Territory Wars alerts: attacks on your zone, the fight starting, captures and defences", () => {
  const zone = (extra) => ({ key: "forks-plains", name: "Forks Plains", holder: "[ALP] Alpha", mine: true, attack: null, ...extra });
  const sum = (z, windowOpen = true) => ({ territory: { windowOpen, inGroup: true, zones: [z] } });
  const notified = new Set();
  assert.deepEqual(p.alerts(null, sum(zone()), Date.now(), notified), [], "first reading never alerts");
  const declared = sum(zone({ attack: { id: 7, status: "warning", attacker: "[BRV] Bravo", side: "defender" } }));
  const a1 = p.alerts(sum(zone()), declared, Date.now(), notified);
  assert.deepEqual(a1.map((x) => x.title), ["Forks Plains is under attack"]);
  assert.equal(a1[0].kind, "territory");
  assert.equal(a1[0].section, "territory");
  assert.deepEqual(p.alerts(declared, declared, Date.now(), notified), [], "nothing repeats");
  const live = sum(zone({ attack: { id: 7, status: "active", attacker: "[BRV] Bravo", side: "defender" } }));
  assert.deepEqual(p.alerts(declared, live, Date.now(), notified).map((x) => x.title), ["Forks Plains: the fight has started"]);
  assert.deepEqual(p.alerts(live, sum(zone()), Date.now(), notified).map((x) => x.title), ["Forks Plains defended"]);
  const lost = sum(zone({ holder: "[BRV] Bravo", mine: false }));
  assert.deepEqual(p.alerts(live, lost, Date.now(), notified).map((x) => x.title), ["Forks Plains was captured"]);
  assert.deepEqual(p.alerts(sum(zone(), false), sum(zone(), true), Date.now(), notified).map((x) => x.title), ["Territory Wars window open"]);
  assert.equal(p.alertAllowed({ app: { alerts: true }, alerts: { territory: false } }, "territory"), false);
  assert.equal(p.sanitizeSettings({}).alerts.territory, true);
});

test("a dragged overlay stays where it was put, and fully on a screen", () => {
  const main = { x: 0, y: 0, width: 1920, height: 1040 }, right = { x: 1920, y: 0, width: 2560, height: 1400 };
  const at = (x, y, areas = [main, right]) => p.overlayPlace({ corner: "top-right", size: 300, x, y }, main, areas);
  assert.deepEqual(at(null, null), p.overlayBounds(main, "top-right", 300));
  assert.deepEqual(at(2000, 100), { x: 2000, y: 100, width: 300, height: 390 });
  assert.deepEqual(at(2000, 100, [main]), { x: 1620, y: 100, width: 300, height: 390 }, "that monitor is gone");
  assert.deepEqual(at(-500, 5000), { x: 0, y: 650, width: 300, height: 390 });
  assert.deepEqual([p.sanitizeSettings({ overlay: { x: 10.4, y: 20 } }).overlay.x, p.sanitizeSettings({ overlay: { x: 10 } }).overlay.x, p.sanitizeSettings(null).overlay.x], [10, null, null]);
});

test("gifts, swaps and wishlist matches alert once, and not for what was already waiting", () => {
  const notified = new Set();
  const gift = { id: "gift:1", kind: "gift", from: "Mossy", species: "Triceratops" };
  const agree = { id: "swap:1:x", kind: "swap-agree", from: "Fern", species: "Carnotaurus" };
  const wish = { id: "9", species: "Stegosaurus", price: 1200 };
  const at = (waiting, matches = []) => ({ trades: { waiting, matches } });
  const titles = (prev, next) => p.alerts(prev, next, 0, notified).map((a) => a.title);
  assert.deepEqual(titles({ trades: null }, at([gift])), []);
  assert.deepEqual(titles(at([gift]), at([gift, agree])), ["Fern offered a Carnotaurus"]);
  assert.deepEqual(titles(at([gift, agree]), at([gift], [wish])), ["Stegosaurus on your wishlist is for sale"]);
  assert.deepEqual(titles(at([gift]), at([gift, agree], [wish])), []);
  assert.equal(p.alertAllowed({ ...p.sanitizeSettings(null), alerts: { trades: false } }, "trades"), false);
});

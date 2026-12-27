"use strict";

// Pure rules shared by the companion app and its tests. No Electron imports.
const SITE = "https://hollowvalleyisle.com";
const LOGIN_HOSTS = new Set(["steamcommunity.com"]);
const EVENT_SOON_MS = 15 * 60000;

function parse(url) { try { return new URL(url); } catch { return null; } }

// Pages that may open inside the app. Everything else goes to the browser.
function isAppUrl(url, site = SITE) {
  const u = parse(url), s = parse(site);
  if (!u || !s) return false;
  if (u.origin === s.origin) return true;
  return u.protocol === "https:" && LOGIN_HOSTS.has(u.hostname) && u.pathname.startsWith("/openid");
}

// Pages each app window may show. Everything else on the site opens in the
// person's browser, so the app stays the companion and never turns into the
// whole website. Sign-in (/auth and Steam OpenID) is allowed everywhere.
const WINDOW_PAGES = { main: ["/companion"], voice: ["/voice"], overlay: ["/overlay"] };
function allowedInWindow(url, role, site = SITE) {
  const u = parse(url), s = parse(site);
  if (!u || !s) return false;
  if (u.origin !== s.origin) return isAppUrl(url, site);
  if (u.pathname.startsWith("/auth/")) return true;
  return (WINDOW_PAGES[role] || []).some((p) => u.pathname === p || u.pathname === p + "/" || u.pathname === p + ".html");
}

// Pages a window may show inside a frame: the companion's Live map tab.
const FRAME_PAGES = { main: ["/livemap"] };
function allowedInFrame(url, role, site = SITE) {
  if (/^about:(blank|srcdoc)$/.test(String(url))) return true;
  const u = parse(url), s = parse(site);
  if (!u || !s || u.origin !== s.origin) return false;
  return (FRAME_PAGES[role] || []).some((p) => u.pathname === p || u.pathname === p + ".html");
}

// Only the site's own voice page may use the microphone. Nothing else gets any permission.
function allowPermission(permission, requestingUrl, site = SITE) {
  const u = parse(requestingUrl), s = parse(site);
  if (!u || !s || u.origin !== s.origin) return false;
  return permission === "media" && u.pathname.startsWith("/voice");
}

const TRADE_TITLES = {
  gift: (t) => `${t.from} sent you a ${t.species}`,
  "swap-offer": (t) => `${t.from} wants to swap a ${t.species}`,
  "swap-agree": (t) => `${t.from} offered a ${t.species}`,
};
const TRADE_BODIES = {
  gift: "Accept or decline it in My Dinosaur.",
  "swap-offer": "Offer one of yours in My Dinosaur, or decline.",
  "swap-agree": "Check both dinosaurs in My Dinosaur, then agree or stop.",
};

// Compare two summaries and return the alerts worth a desktop notification.
// The first reading never alerts. `notified` remembers event ids already announced.
function alerts(prev, next, now = Date.now(), notified = new Set()) {
  const out = [];
  if (!next) return out;
  const ps = prev?.server, ns = next.server;
  if (ps?.known && ns?.known && ps.online !== ns.online) {
    out.push(ns.online
      ? { kind: "server", title: "Hollow Valley is back online", body: "The server is up again. Time to log in." }
      : { kind: "server", title: "Hollow Valley went offline", body: "The server is restarting or down." });
  }
  for (const e of next.events || []) {
    const at = Date.parse(e.startTime);
    if (!Number.isFinite(at) || notified.has(e.id)) continue;
    if (at - now <= EVENT_SOON_MS && at - now > -5 * 60000) {
      notified.add(e.id);
      out.push({ kind: "event", title: e.live ? "Event live now" : "Event starting soon", body: e.title, url: e.url || null });
    }
  }
  if (prev?.friends && next.friends) {
    const before = new Set(prev.friends.online);
    const arrived = next.friends.online.filter((n) => !before.has(n));
    if (arrived.length) out.push({ kind: "friends", title: arrived.length === 1 ? `${arrived[0]} is online` : `${arrived.length} friends came online`, body: arrived.slice(0, 5).join(", ") });
    if (next.friends.incomingRequests > prev.friends.incomingRequests) out.push({ kind: "friends", title: "New friend request", body: "Open Friends to answer it." });
  }
  if (prev && Array.isArray(next.lootDrops)) {
    const before = new Set((prev.lootDrops || []).map((d) => d.id));
    for (const d of next.lootDrops) {
      if (before.has(d.id) || notified.has("loot:" + d.id)) continue;
      notified.add("loot:" + d.id);
      out.push({ kind: "loot", title: "Loot drop on the map", body: `${d.coins ? d.coins.toLocaleString("en-AU") + " Valley Coin" : "Valley Coin"}${d.region ? " near " + d.region : ""}. First to reach it wins.` });
    }
  }
  // New friend messages (1.5.0). The first reading never alerts, so old unread
  // messages don't pop up when the app starts.
  if (prev && next.messages && Array.isArray(next.messages.latest)) {
    const before = new Set(((prev.messages && prev.messages.latest) || []).map((m) => m.id));
    const fresh = next.messages.latest.filter((m) => !before.has(m.id) && !notified.has("msg:" + m.id));
    for (const m of fresh) notified.add("msg:" + m.id);
    if (fresh.length === 1) out.push({ kind: "messages", title: `Message from ${fresh[0].from}`, body: fresh[0].preview, section: "friends" });
    else if (fresh.length > 1) out.push({ kind: "messages", title: `${fresh.length} new messages`, body: [...new Set(fresh.map((m) => m.from))].join(", "), section: "friends" });
  }
  // Gifts, swaps and wishlist matches (1.8.0). The first reading only sets the
  // starting point, so what was already waiting doesn't pop up at every start.
  if (next.trades) {
    const items = [
      ...(next.trades.waiting || []).map((t) => ({ key: "trade:" + t.id, title: TRADE_TITLES[t.kind]?.(t) || "A trade is waiting", body: TRADE_BODIES[t.kind] || "Open My Dinosaur to answer it." })),
      ...(next.trades.matches || []).map((m) => ({ key: "wish:" + m.id, title: `${m.species} on your wishlist is for sale`, body: `${Number(m.price).toLocaleString("en-AU")} Valley Coin on the player market.` })),
    ];
    const fresh = items.filter((t) => !notified.has(t.key));
    for (const t of fresh) notified.add(t.key);
    if (prev?.trades && fresh.length === 1) out.push({ kind: "trades", title: fresh[0].title, body: fresh[0].body, section: "dinos" });
    else if (prev?.trades && fresh.length > 1) out.push({ kind: "trades", title: `${fresh.length} trades to look at`, body: fresh.slice(0, 3).map((t) => t.title).join(", "), section: "dinos" });
  }
  // Territory Wars (1.7.0): your group's fights, captures and the war window.
  if (prev?.territory && next.territory && Array.isArray(next.territory.zones)) {
    const before = new Map((prev.territory.zones || []).map((z) => [z.key, z]));
    for (const z of next.territory.zones) {
      const o = before.get(z.key);
      if (!o) continue;
      if (z.attack && (!o.attack || o.attack.id !== z.attack.id) && !notified.has("tw:" + z.attack.id)) {
        notified.add("tw:" + z.attack.id);
        if (z.attack.side === "defender" || (z.mine && !z.attack.side)) out.push({ kind: "territory", title: `${z.name} is under attack`, body: `${z.attack.attacker || "A group"} declared on your zone. The fight starts in 5 minutes.`, section: "territory" });
        else if (z.attack.side === "attacker") out.push({ kind: "territory", title: `Attack declared on ${z.name}`, body: "Get your lineup into the claim circle. The fight starts in 5 minutes.", section: "territory" });
      }
      if (z.attack && o.attack && o.attack.id === z.attack.id && o.attack.status === "warning" && z.attack.status === "active" && z.attack.side) {
        out.push({ kind: "territory", title: `${z.name}: the fight has started`, body: "Stand in the claim circle to count.", section: "territory" });
      }
      if (z.holder && z.holder !== o.holder) {
        if (z.mine) out.push({ kind: "territory", title: `Captured ${z.name}!`, body: "Your group holds it now.", section: "territory" });
        else if (o.mine) out.push({ kind: "territory", title: `${z.name} was captured`, body: `${z.holder} took it from your group.`, section: "territory" });
      } else if (!z.attack && o.attack && o.attack.side === "defender" && z.mine) {
        out.push({ kind: "territory", title: `${z.name} defended`, body: "Your group kept the zone.", section: "territory" });
      }
    }
    if (next.territory.inGroup && next.territory.windowOpen && !prev.territory.windowOpen) {
      out.push({ kind: "territory", title: "Territory Wars window open", body: "Zones can be attacked and claimed now.", section: "territory" });
    }
  }
  return out;
}

function trayText(summary) {
  if (!summary) return "Hollow Valley Companion";
  const s = summary.server || {};
  const server = !s.known ? "status unknown" : s.online ? `online${s.playerCount !== null && s.playerCount !== undefined ? ", " + s.playerCount + " players" : ""}` : "offline";
  const friends = summary.friends ? `, ${summary.friends.online.length} friend(s) online` : "";
  return `Hollow Valley: ${server}${friends}`;
}

// ---- App settings (hotkeys, voice, overlay). Stored as JSON in the user's app data folder.
const DEFAULT_SETTINGS = Object.freeze({
  hotkeys: Object.freeze({ talk: "F8", voiceWindow: "CommandOrControl+Shift+V", overlay: "CommandOrControl+Shift+O" }),
  voice: Object.freeze({ mode: "open", autoConnect: false, micId: "", speakerId: "", volume: 1, holdKey: "Mouse4" }),
  overlay: Object.freeze({ enabled: false, clickThrough: true, opacity: 0.9, corner: "top-right", size: 300, x: null, y: null }),
  app: Object.freeze({ closeToTray: true, launchAtLogin: false, alerts: true, startInTray: false, discordPresence: true }),
  // What happens when The Isle starts and stops on this computer.
  game: Object.freeze({ autoVoice: true, autoOverlay: false }),
  // Which desktop alerts to show (app.alerts switches them all off).
  alerts: Object.freeze({ server: true, events: true, friends: true, messages: true, loot: true, territory: true, trades: true, updates: true }),
});
const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"];
const MODIFIERS = new Set(["CommandOrControl", "Control", "Ctrl", "Alt", "Shift", "Super"]);
const KEY_RE = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Backspace|Delete|Num[0-9]|numadd|numsub|nummult|numdiv|numdec|`|-|=|\[|\]|;|'|,|\.|\/|\\)$/;

// A global shortcut is a key, optionally with modifiers. A bare letter or digit would
// steal normal typing from the game, so those need a modifier. F-keys and numpad keys may stand alone.
function validAccelerator(value) {
  if (typeof value !== "string" || value.length > 60) return false;
  const parts = value.split("+");
  const key = parts.pop();
  if (!KEY_RE.test(key)) return false;
  if (parts.some((m) => !MODIFIERS.has(m)) || new Set(parts).size !== parts.length) return false;
  const standalone = /^(?:F\d+|Num\d|num\w+|Insert|Home|End|PageUp|PageDown|Delete)$/.test(key);
  return standalone || parts.length > 0;
}

// Hold-to-talk keys, named as uiohook-napi names them (UiohookKey), plus the
// middle and side mouse buttons. Left and right click can't be used.
const HOLD_KEYS = new Set([
  "Mouse3", "Mouse4", "Mouse5",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(""),
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  "Backspace", "Tab", "Enter", "CapsLock", "Space", "PageUp", "PageDown", "End", "Home", "Insert", "Delete",
  "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown",
  "Numpad0", "Numpad1", "Numpad2", "Numpad3", "Numpad4", "Numpad5", "Numpad6", "Numpad7", "Numpad8", "Numpad9",
  "NumpadMultiply", "NumpadAdd", "NumpadSubtract", "NumpadDecimal", "NumpadDivide", "NumpadEnter",
  "Semicolon", "Equal", "Comma", "Minus", "Period", "Slash", "Backquote", "BracketLeft", "Backslash", "BracketRight", "Quote",
  "Ctrl", "CtrlRight", "Alt", "AltRight", "Shift", "ShiftRight",
]);
const validHoldKey = (v) => typeof v === "string" && HOLD_KEYS.has(v);
// libuiohook numbers mouse buttons 1 left, 2 right, 3 middle, 4 back (Mouse 4), 5 forward (Mouse 5).
const mouseHoldKey = (button) => (button === 3 || button === 4 || button === 5 ? `Mouse${button}` : null);

// Browser media device ids: "", "default", "communications" or an opaque id.
const deviceId = (v) => typeof v === "string" && v.length <= 200 && /^[\w=+/.:-]*$/.test(v);

function sanitizeSettings(input) {
  const src = input && typeof input === "object" ? input : {};
  const d = DEFAULT_SETTINGS;
  const pick = (v, ok, fallback) => (ok(v) ? v : fallback);
  const bool = (v) => typeof v === "boolean";
  const hk = src.hotkeys || {}, vo = src.voice || {}, ov = src.overlay || {}, ap = src.app || {}, gm = src.game || {}, al = src.alerts || {};
  const hotkeys = {};
  for (const k of Object.keys(d.hotkeys)) hotkeys[k] = hk[k] === "" ? "" : pick(hk[k], validAccelerator, d.hotkeys[k]);
  // Two actions on one key would fight; keep the first and clear the rest.
  const seen = new Set();
  for (const k of Object.keys(hotkeys)) { if (hotkeys[k] && seen.has(hotkeys[k])) hotkeys[k] = ""; else seen.add(hotkeys[k]); }
  return {
    hotkeys,
    voice: {
      mode: pick(vo.mode, (v) => v === "open" || v === "toggle" || v === "hold", d.voice.mode),
      holdKey: pick(vo.holdKey, validHoldKey, d.voice.holdKey),
      autoConnect: pick(vo.autoConnect, bool, d.voice.autoConnect),
      micId: pick(vo.micId, deviceId, d.voice.micId),
      speakerId: pick(vo.speakerId, deviceId, d.voice.speakerId),
      volume: Number.isFinite(vo.volume) ? Math.min(1, Math.max(0, Math.round(vo.volume * 100) / 100)) : d.voice.volume,
    },
    overlay: {
      enabled: pick(ov.enabled, bool, d.overlay.enabled),
      clickThrough: pick(ov.clickThrough, bool, d.overlay.clickThrough),
      opacity: Number.isFinite(ov.opacity) ? Math.min(1, Math.max(0.3, Math.round(ov.opacity * 100) / 100)) : d.overlay.opacity,
      corner: pick(ov.corner, (v) => CORNERS.includes(v), d.overlay.corner),
      // Where the overlay was dragged to, in screen pixels. Null means the chosen corner.
      ...(Number.isFinite(ov.x) && Number.isFinite(ov.y) ? { x: Math.round(ov.x), y: Math.round(ov.y) } : { x: null, y: null }),
      size: Number.isFinite(ov.size) ? Math.min(480, Math.max(220, Math.round(ov.size))) : d.overlay.size,
    },
    app: { closeToTray: pick(ap.closeToTray, bool, d.app.closeToTray), launchAtLogin: pick(ap.launchAtLogin, bool, d.app.launchAtLogin), alerts: pick(ap.alerts, bool, d.app.alerts), startInTray: pick(ap.startInTray, bool, d.app.startInTray), discordPresence: pick(ap.discordPresence, bool, d.app.discordPresence) },
    game: { autoVoice: pick(gm.autoVoice, bool, d.game.autoVoice), autoOverlay: pick(gm.autoOverlay, bool, d.game.autoOverlay) },
    alerts: Object.fromEntries(Object.keys(d.alerts).map((k) => [k, pick(al[k], bool, d.alerts[k])])),
  };
}

// Where the overlay sits on a display's work area.
function overlayBounds(workArea, corner, size, margin = 16) {
  const w = size, h = Math.round(size * 1.3);
  const left = corner.endsWith("left") ? workArea.x + margin : workArea.x + workArea.width - w - margin;
  const top = corner.startsWith("top") ? workArea.y + margin : workArea.y + workArea.height - h - margin;
  return { x: left, y: top, width: w, height: h };
}

// Where the overlay goes: the spot it was dragged to, kept fully on the nearest
// screen (a monitor may be gone since), or the chosen corner of the main screen.
function overlayPlace(overlay, primaryArea, areas = [primaryArea]) {
  const corner = overlayBounds(primaryArea, overlay.corner, overlay.size);
  if (!Number.isFinite(overlay.x) || !Number.isFinite(overlay.y)) return corner;
  const { width, height } = corner;
  const spots = areas.map((a) => ({
    x: Math.max(a.x, Math.min(overlay.x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(overlay.y, a.y + a.height - height)),
  }));
  const away = (s) => Math.hypot(s.x - overlay.x, s.y - overlay.y);
  return { ...spots.sort((a, b) => away(a) - away(b))[0], width, height };
}

// Map an alert's kind to its switch (event alerts use "events").
function alertAllowed(settings, kind) {
  if (!settings?.app?.alerts) return false;
  const key = kind === "event" ? "events" : kind === "update" ? "updates" : kind;
  return settings.alerts?.[key] !== false;
}

// ---- The Isle on this computer -------------------------------------------------
// Steam app id of The Isle; steam://rungameid/<id> starts it through Steam.
const STEAM_APP_ID = 376210;
const GAME_LAUNCH_URL = `steam://rungameid/${STEAM_APP_ID}`;
// `tasklist /FO CSV /NH` prints one quoted row per process; the game's executables
// are named TheIsle*.exe (client and its Win64 shipping build).
function gameRunning(tasklistCsv) {
  if (typeof tasklistCsv !== "string") return false;
  return tasklistCsv.split(/\r?\n/).some((line) => /^"TheIsle[^"]*\.exe"/i.test(line.trim()));
}

// Diagnostics a player can paste to staff. Device ids and Steam ids are removed.
function redact(text) {
  return String(text)
    .replace(/\b7656119\d{10}\b/g, "[steamid]")
    .replace(/("?(?:micId|speakerId)"?\s*[:=]\s*")[^"]*"/g, '$1[device]"');
}

module.exports = { HOLD_KEYS, validHoldKey, mouseHoldKey, alertAllowed, STEAM_APP_ID, GAME_LAUNCH_URL, gameRunning, redact, SITE, EVENT_SOON_MS, DEFAULT_SETTINGS, isAppUrl, allowedInWindow, allowedInFrame, allowPermission, alerts, trayText, validAccelerator, sanitizeSettings, overlayBounds, overlayPlace };

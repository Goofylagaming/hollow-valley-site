"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, nativeImage, net, session, shell } = require("electron");
const path = require("node:path");
const policy = require("./policy");

const SITE = process.env.HV_COMPANION_SITE || policy.SITE;
const PARTITION = "persist:hollow-valley-companion";
const POLL_MS = 60_000;
const ICON = path.join(__dirname, "..", "build", "icon.png");

let win = null, voiceWin = null, tray = null, last = null, quitting = false;
const notified = new Set();

if (!app.requestSingleInstanceLock()) app.quit();
else { app.on("second-instance", showWindow); app.whenReady().then(start); }

const webPreferences = { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false };

function guard(contents) {
  contents.setUserAgent(contents.getUserAgent() + " HollowValleyCompanion/" + app.getVersion());
  contents.setWindowOpenHandler(({ url }) => {
    if (policy.isAppUrl(url, SITE)) contents.loadURL(url);
    else if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (policy.isAppUrl(url, SITE)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({ width: 1100, height: 780, minWidth: 420, minHeight: 500, backgroundColor: "#0a0b0d", title: "Hollow Valley Companion", icon: ICON, autoHideMenuBar: true, webPreferences });
  guard(win.webContents);
  win.webContents.on("did-navigate", refresh);
  win.on("close", (event) => { if (!quitting) { event.preventDefault(); win.hide(); } });
  win.on("closed", () => { win = null; });
  win.loadURL(SITE + "/companion");
}

// Small always-on-top voice window that sits over the game.
function toggleVoice() {
  if (voiceWin) { voiceWin.close(); return; }
  voiceWin = new BrowserWindow({ width: 380, height: 560, alwaysOnTop: true, title: "Hollow Valley Voice", icon: ICON, autoHideMenuBar: true, backgroundColor: "#0a0b0d", webPreferences });
  voiceWin.setAlwaysOnTop(true, "screen-saver");
  guard(voiceWin.webContents);
  voiceWin.on("closed", () => { voiceWin = null; updateTray(); });
  voiceWin.loadURL(SITE + "/voice");
  updateTray();
}

function notify(alert) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: alert.title, body: alert.body });
  n.on("click", () => { if (alert.url) shell.openExternal(alert.url); else showWindow(); });
  n.show();
}

async function refresh() {
  try {
    const res = await net.fetch(SITE + "/api/companion/summary", { session: session.fromPartition(PARTITION), headers: { Accept: "application/json" }, cache: "no-store" });
    const next = res.ok ? await res.json() : null;
    for (const alert of policy.alerts(last, next, Date.now(), notified)) notify(alert);
    if (next) last = next;
  } catch { /* keep the last reading; try again next poll */ }
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const text = policy.trayText(last);
  tray.setToolTip(text);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: text, enabled: false },
    { type: "separator" },
    { label: "Open companion", click: showWindow },
    { label: voiceWin ? "Close voice window" : "Voice window (stays on top)", click: toggleVoice },
    { label: "Live map", click: () => { showWindow(); win.loadURL(SITE + "/livemap"); } },
    { label: "Sign out", click: signOut },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

async function signOut() {
  await session.fromPartition(PARTITION).clearStorageData({ storages: ["cookies"] });
  last = null;
  showWindow();
  win.loadURL(SITE + "/companion");
  updateTray();
}

function start() {
  app.setAppUserModelId("com.hollowvalley.companion");
  Menu.setApplicationMenu(null);
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(policy.allowPermission(permission, details?.requestingUrl || wc.getURL(), SITE)));
  ses.setPermissionCheckHandler((wc, permission, origin, details) => policy.allowPermission(permission, details?.requestingUrl || wc?.getURL() || origin, SITE));
  createWindow();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.on("click", showWindow);
  updateTray();
  // Ctrl+Shift+V opens or closes the voice window, even while the game has focus.
  globalShortcut.register("CommandOrControl+Shift+V", toggleVoice);
  refresh();
  setInterval(refresh, POLL_MS);
}

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", (event) => event.preventDefault());

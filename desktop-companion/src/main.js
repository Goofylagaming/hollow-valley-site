"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, net, screen, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const policy = require("./policy");
// Auto-update from the companion-latest GitHub release (see package.json "publish").
let autoUpdater = null;
try { ({ autoUpdater } = require("electron-updater")); } catch { /* dev runs without it */ }

const SITE = process.env.HV_COMPANION_SITE || policy.SITE;
const PARTITION = "persist:hollow-valley-companion";
const POLL_MS = 60_000;
const ICON = path.join(__dirname, "..", "build", "icon.png");
const PRELOAD = path.join(__dirname, "preload.js");

let win = null, voiceWin = null, overlayWin = null, tray = null, last = null, quitting = false;
let settings = policy.sanitizeSettings(null);
let voiceState = { state: "off", muted: false };
let voicePoppedOut = false;
let voiceDevices = [];
let shownOnce = false;
const notified = new Set();

if (!app.requestSingleInstanceLock()) app.quit();
else { app.on("second-instance", showWindow); app.whenReady().then(start); }

function prefs(role, extra = {}) {
  return {
    partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
    preload: PRELOAD,
    additionalArguments: [`--hv-site=${SITE}`, `--hv-role=${role}`, `--hv-version=${app.getVersion()}`],
    ...extra,
  };
}

// ---- Settings ---------------------------------------------------------------
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
function loadSettings() {
  try { settings = policy.sanitizeSettings(JSON.parse(fs.readFileSync(settingsFile(), "utf8"))); }
  catch { settings = policy.sanitizeSettings(null); }
}
function saveSettings(patch) {
  const oldMic = settings.voice.micId;
  const merged = { ...settings };
  for (const key of ["hotkeys", "voice", "overlay", "app"]) if (patch && typeof patch[key] === "object") merged[key] = { ...settings[key], ...patch[key] };
  settings = policy.sanitizeSettings(merged);
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch { /* keep in memory */ }
  applySettings();
  sendVoiceConfig();
  // A new microphone needs a fresh connection; reconnect if voice is on.
  if (voiceWin && settings.voice.micId !== oldMic) { closeVoice(); setTimeout(() => openVoice(), 800); }
  return settings;
}
function applySettings() {
  registerHotkeys();
  try { app.setLoginItemSettings({ openAtLogin: settings.app.launchAtLogin }); } catch { /* not on every platform */ }
  if (settings.overlay.enabled) showOverlay(); else closeOverlay();
  if (overlayWin) placeOverlay();
  send(win, "hv:settings", { settings, hotkeyErrors });
}

// ---- Global hotkeys ---------------------------------------------------------
let hotkeyErrors = {};
function registerHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyErrors = {};
  const actions = {
    talk: () => sendVoice("toggle-mute"),
    voiceWindow: () => toggleVoicePopOut(),
    overlay: () => saveSettings({ overlay: { enabled: !settings.overlay.enabled } }),
  };
  for (const [name, fn] of Object.entries(actions)) {
    const accel = settings.hotkeys[name];
    if (!accel) continue;
    try { if (!globalShortcut.register(accel, fn)) hotkeyErrors[name] = "Another app already uses this key."; }
    catch { hotkeyErrors[name] = "This key can't be used."; }
  }
}

// ---- Navigation guard -------------------------------------------------------
// Each window shows only its own page (main: /companion, voice: /voice, overlay:
// /overlay) plus sign-in. Any other link, including the rest of the website,
// opens in the person's browser.
function openOutside(url) {
  if (/^https?:/i.test(url)) shell.openExternal(url);
}
function guard(contents, role) {
  contents.setUserAgent(contents.getUserAgent() + " HollowValleyCompanion/" + app.getVersion());
  contents.setWindowOpenHandler(({ url }) => {
    if (policy.allowedInWindow(url, "main", SITE)) { showWindow(); win.loadURL(url); }
    else openOutside(url);
    return { action: "deny" };
  });
  const check = (event, url) => {
    if (policy.allowedInWindow(url, role, SITE)) return;
    event.preventDefault();
    openOutside(url);
  };
  contents.on("will-navigate", check);
  contents.on("will-redirect", (event, url) => {
    // A sign-in that finishes somewhere else lands back on this window's page.
    if (policy.allowedInWindow(url, role, SITE)) return;
    event.preventDefault();
    contents.loadURL(SITE + (role === "main" ? "/companion" : "/" + role));
  });
}

function send(target, channel, payload) {
  if (target && !target.isDestroyed()) target.webContents.send(channel, payload);
}

// Every bridge call must come from our own window, showing a page on the site.
function fromSite(event, expected) {
  try {
    if (!expected || expected.isDestroyed() || event.sender !== expected.webContents) return false;
    return new URL(event.senderFrame.url).origin === new URL(SITE).origin;
  } catch { return false; }
}

// ---- Main window (frameless, custom title bar drawn by the page) ------------
function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 900, minHeight: 600, frame: false, backgroundColor: "#0b0a08",
    title: "Hollow Valley Companion", icon: ICON, autoHideMenuBar: true, show: false, webPreferences: prefs("main"),
  });
  guard(win.webContents, "main");
  const startHidden = !shownOnce && settings.app.startInTray;
  shownOnce = true;
  win.once("ready-to-show", () => { if (!startHidden) win.show(); });
  win.webContents.on("did-navigate", refresh);
  win.webContents.on("did-finish-load", () => {
    send(win, "hv:settings", { settings, hotkeyErrors });
    send(win, "hv:voice:state", voiceState);
    send(win, "hv:overlay:state", { open: Boolean(overlayWin) });
    send(win, "hv:voice:devices", voiceDevices);
    send(win, "hv:update", updateState);
  });
  win.on("close", (event) => { if (!quitting && settings.app.closeToTray) { event.preventDefault(); win.hide(); } });
  win.on("closed", () => { win = null; if (!settings.app.closeToTray && !quitting) { quitting = true; app.quit(); } });
  win.loadURL(SITE + "/companion");
}

ipcMain.on("hv:window", (event, action) => {
  if (!fromSite(event, win)) return;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === "close") win.close();
});
ipcMain.handle("hv:settings:get", (event) => (fromSite(event, win) ? { settings, hotkeyErrors } : null));
ipcMain.handle("hv:settings:set", (event, patch) => {
  if (!fromSite(event, win)) return null;
  saveSettings(patch);
  return { settings, hotkeyErrors };
});
ipcMain.handle("hv:sign-out", (event) => (fromSite(event, win) ? signOut() : null));

// ---- Voice: /voice runs in its own window (hidden unless popped out) --------
// Only /voice may use the microphone, so the dashboard drives it over the bridge.
function openVoice({ show = false } = {}) {
  if (voiceWin) { if (show) popOut(true); return; }
  voiceWin = new BrowserWindow({
    width: 380, height: 560, show: false, alwaysOnTop: true, title: "Hollow Valley Voice", icon: ICON, autoHideMenuBar: true,
    backgroundColor: "#0b0a08", skipTaskbar: true,
    webPreferences: prefs("voice", { backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" }),
  });
  voiceWin.setAlwaysOnTop(true, "screen-saver");
  guard(voiceWin.webContents, "voice");
  voiceWin.webContents.on("did-finish-load", sendVoiceConfig);
  voiceWin.on("close", (event) => {
    // Closing the popped-out window just hides it; Disconnect is what leaves voice.
    if (!quitting && voicePoppedOut && voiceWin && !voiceWin.__leaving) { event.preventDefault(); popOut(false); }
  });
  voiceWin.on("closed", () => {
    voiceWin = null; voicePoppedOut = false;
    voiceState = { state: "off", muted: false };
    send(win, "hv:voice:state", voiceState);
    updateTray();
  });
  voiceWin.loadURL(SITE + "/voice");
  if (show) popOut(true);
  updateTray();
}
function closeVoice() {
  if (!voiceWin) return;
  voiceWin.__leaving = true;
  voiceWin.close();
}
function popOut(on) {
  if (!voiceWin) return;
  voicePoppedOut = on;
  voiceWin.setSkipTaskbar(!on);
  if (on) voiceWin.show(); else voiceWin.hide();
  send(win, "hv:voice:state", { ...voiceState, poppedOut: on });
  updateTray();
}
function toggleVoicePopOut() {
  if (!voiceWin) openVoice({ show: true });
  else popOut(!voicePoppedOut);
}
function sendVoice(command) {
  if (voiceWin) send(voiceWin, "hv:voice:command", command);
}
// Microphone, speaker and incoming volume for the voice page.
function sendVoiceConfig() {
  const v = settings.voice;
  sendVoice({ type: "config", micId: v.micId, speakerId: v.speakerId, volume: v.volume });
}

ipcMain.handle("hv:voice:connect", (event) => { if (fromSite(event, win)) openVoice(); return true; });
ipcMain.handle("hv:voice:disconnect", (event) => { if (fromSite(event, win)) closeVoice(); return true; });
ipcMain.handle("hv:voice:popout", (event) => { if (fromSite(event, win)) toggleVoicePopOut(); return true; });
ipcMain.on("hv:voice:command", (event, command) => {
  if (fromSite(event, win) && ["toggle-mute", "mute", "unmute"].includes(command)) sendVoice(command);
});
ipcMain.on("hv:voice:report-state", (event, state) => {
  if (!fromSite(event, voiceWin) || !state || typeof state !== "object") return;
  voiceState = {
    state: String(state.state || "").slice(0, 32), label: String(state.label || "").slice(0, 80), detail: String(state.detail || "").slice(0, 240),
    muted: state.muted === true, speaking: state.speaking === true, nearby: Number.isSafeInteger(state.nearby) ? state.nearby : 0,
    someoneTalking: state.someoneTalking === true, poppedOut: voicePoppedOut,
  };
  // In "press to talk" mode, start muted every time the mic opens.
  if (settings.voice.mode === "toggle" && state.state === "on" && state.firstOpen === true) sendVoice("mute");
  send(win, "hv:voice:state", voiceState);
  updateTray();
});
ipcMain.on("hv:voice:report-devices", (event, list) => {
  if (!fromSite(event, voiceWin) || !Array.isArray(list)) return;
  voiceDevices = list.slice(0, 40)
    .filter((d) => d && (d.kind === "audioinput" || d.kind === "audiooutput"))
    .map((d) => ({ kind: d.kind, id: String(d.id || "").slice(0, 200), label: String(d.label || "").slice(0, 120) }));
  send(win, "hv:voice:devices", voiceDevices);
});
ipcMain.on("hv:voice:report-levels", (event, levels) => {
  if (!fromSite(event, voiceWin) || !levels) return;
  const clamp = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  send(win, "hv:voice:levels", { mic: clamp(levels.mic), incoming: clamp(levels.incoming) });
});

// ---- Overlay: the /overlay minimap, see-through and on top of the game -------
// Works over the game in windowed or borderless mode, not exclusive fullscreen.
function showOverlay() {
  if (overlayWin) return;
  overlayWin = new BrowserWindow({
    ...overlayRect(), frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, title: "Hollow Valley Overlay",
    webPreferences: prefs("overlay", { backgroundThrottling: false }),
  });
  overlayWin.setAlwaysOnTop(true, "screen-saver");
  guard(overlayWin.webContents, "overlay");
  overlayWin.once("ready-to-show", () => overlayWin && overlayWin.showInactive());
  overlayWin.on("closed", () => { overlayWin = null; send(win, "hv:overlay:state", { open: false }); updateTray(); });
  placeOverlay();
  overlayWin.loadURL(SITE + "/overlay?clear=1&app=1");
  send(win, "hv:overlay:state", { open: true });
  updateTray();
}
function closeOverlay() { if (overlayWin) overlayWin.close(); }
function overlayRect() {
  const display = screen.getPrimaryDisplay();
  return policy.overlayBounds(display.workArea, settings.overlay.corner, settings.overlay.size);
}
function placeOverlay() {
  if (!overlayWin) return;
  overlayWin.setBounds(overlayRect());
  overlayWin.setOpacity(settings.overlay.opacity);
  overlayWin.setIgnoreMouseEvents(settings.overlay.clickThrough, { forward: true });
}
ipcMain.handle("hv:overlay:toggle", (event) => {
  if (!fromSite(event, win)) return null;
  saveSettings({ overlay: { enabled: !settings.overlay.enabled } });
  return { open: Boolean(overlayWin) };
});

// ---- Auto-update --------------------------------------------------------------
// Checks at start and every 6 hours, downloads in the background, and installs
// when the app quits or when the person presses Restart in Settings.
let updateState = { state: "idle", version: null };
function setUpdate(next) {
  updateState = { ...updateState, ...next };
  send(win, "hv:update", updateState);
  if (next.state === "ready" && settings.app.alerts && Notification.isSupported()) {
    const n = new Notification({ title: "Hollow Valley Companion update ready", body: `Version ${updateState.version} installs when you restart the app.` });
    n.on("click", showWindow);
    n.show();
  }
}
function startUpdater() {
  if (!autoUpdater || !app.isPackaged) { updateState = { state: "unavailable", version: null }; return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => setUpdate({ state: "checking" }));
  autoUpdater.on("update-not-available", () => setUpdate({ state: "current", version: null }));
  autoUpdater.on("update-available", (info) => setUpdate({ state: "downloading", version: info?.version || null, percent: 0 }));
  autoUpdater.on("download-progress", (p) => setUpdate({ state: "downloading", percent: Math.round(p?.percent || 0) }));
  autoUpdater.on("update-downloaded", (info) => setUpdate({ state: "ready", version: info?.version || updateState.version }));
  autoUpdater.on("error", () => setUpdate({ state: "error" }));
  const check = () => autoUpdater.checkForUpdates().catch(() => setUpdate({ state: "error" }));
  check();
  setInterval(check, 6 * 3600 * 1000);
  ipcMain.handle("hv:update:check", (event) => { if (fromSite(event, win)) check(); return updateState; });
}
ipcMain.handle("hv:update:get", (event) => (fromSite(event, win) ? updateState : null));
ipcMain.handle("hv:update:install", (event) => {
  if (!fromSite(event, win) || !autoUpdater || updateState.state !== "ready") return false;
  quitting = true;
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
  return true;
});

// ---- Alerts and tray --------------------------------------------------------
function notify(alert) {
  if (!settings.app.alerts || !Notification.isSupported()) return;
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
  const voiceOn = Boolean(voiceWin);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: text, enabled: false },
    { type: "separator" },
    { label: "Open companion", click: showWindow },
    { label: voiceOn ? "Disconnect voice" : "Connect voice", click: () => (voiceOn ? closeVoice() : openVoice()) },
    { label: voiceState.muted ? "Unmute" : "Mute", enabled: voiceOn, click: () => sendVoice("toggle-mute") },
    { label: voicePoppedOut ? "Hide voice window" : "Voice window (stays on top)", click: toggleVoicePopOut },
    { label: overlayWin ? "Hide overlay" : "Show overlay", click: () => saveSettings({ overlay: { enabled: !overlayWin } }) },
    { label: "Live map", click: () => { showWindow(); win.loadURL(SITE + "/livemap"); } },
    { label: "Sign out", click: signOut },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

async function signOut() {
  closeVoice();
  closeOverlay();
  await session.fromPartition(PARTITION).clearStorageData({ storages: ["cookies"] });
  last = null;
  showWindow();
  win.loadURL(SITE + "/companion");
  updateTray();
  return true;
}

function start() {
  app.setAppUserModelId("com.hollowvalley.companion");
  Menu.setApplicationMenu(null);
  loadSettings();
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(policy.allowPermission(permission, details?.requestingUrl || wc.getURL(), SITE)));
  ses.setPermissionCheckHandler((wc, permission, origin, details) => policy.allowPermission(permission, details?.requestingUrl || wc?.getURL() || origin, SITE));
  createWindow();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.on("click", showWindow);
  applySettings();
  if (settings.voice.autoConnect) openVoice();
  updateTray();
  refresh();
  setInterval(refresh, POLL_MS);
  startUpdater();
}

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", (event) => { if (!quitting) event.preventDefault(); });

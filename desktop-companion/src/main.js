"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, clipboard, globalShortcut, ipcMain, nativeImage, net, screen, session, shell } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const policy = require("./policy");
const { createPresence, activityFor } = require("./discordPresence");
// Auto-update from the companion-latest GitHub release (see package.json "publish").
let autoUpdater = null;
try { ({ autoUpdater } = require("electron-updater")); } catch { /* dev runs without it */ }

const SITE = process.env.HV_COMPANION_SITE || policy.SITE;
const PARTITION = "persist:hollow-valley-companion";
const POLL_MS = 20_000; // summary: server, events, friends, unread messages
const ICON = path.join(__dirname, "..", "build", "icon.png");
const PRELOAD = path.join(__dirname, "preload.js");
const OFFLINE_FILE = path.join(__dirname, "offline.html");
const GAME_POLL_MS = 10_000;

let win = null, voiceWin = null, overlayWin = null, tray = null, last = null, quitting = false;
let settings = policy.sanitizeSettings(null);
let voiceState = { state: "off", muted: false };
let voicePoppedOut = false;
let voiceDevices = [];
let shownOnce = false;
const notified = new Set();

// ---- Log file -----------------------------------------------------------------
// %APPDATA%/Hollow Valley Companion/logs/companion.log, about 1 MB, one old copy
// kept. Settings > Copy diagnostics gives players something to send to staff.
const logDir = () => path.join(app.getPath("userData"), "logs");
const logFile = () => path.join(logDir(), "companion.log");
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack || p.message : typeof p === "string" ? p : JSON.stringify(p))).join(" ")}\n`;
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    try { if (fs.statSync(logFile()).size > 1_000_000) fs.renameSync(logFile(), logFile() + ".old"); } catch { /* no log yet */ }
    fs.appendFileSync(logFile(), line);
  } catch { /* logging must never break the app */ }
}
process.on("uncaughtException", (err) => log("uncaught", err));
process.on("unhandledRejection", (err) => log("unhandled rejection", err instanceof Error ? err : String(err)));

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
  const oldMic = settings.voice.micId, oldMode = settings.voice.mode;
  const merged = { ...settings };
  for (const key of ["hotkeys", "voice", "overlay", "app", "game", "alerts"]) if (patch && typeof patch[key] === "object") merged[key] = { ...settings[key], ...patch[key] };
  settings = policy.sanitizeSettings(merged);
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch { /* keep in memory */ }
  applySettings();
  sendVoiceConfig();
  // Switching to hold-to-talk mutes the mic until the key is held.
  if (settings.voice.mode === "hold" && oldMode !== "hold") sendVoice("mute");
  // A new microphone needs a fresh connection; reconnect if voice is on.
  if (voiceWin && settings.voice.micId !== oldMic) { closeVoice(); setTimeout(() => openVoice(), 800); }
  return settings;
}
function applySettings() {
  applyHoldToTalk();
  registerHotkeys();
  if (holdError) hotkeyErrors.hold = holdError;
  try { app.setLoginItemSettings({ openAtLogin: settings.app.launchAtLogin }); } catch { /* not on every platform */ }
  if (settings.overlay.enabled || (game.running && game.overlayByGame)) showOverlay(); else closeOverlay();
  if (overlayWin) placeOverlay();
  send(win, "hv:settings", { settings, hotkeyErrors });
  updatePresence();
}

// ---- Hold-to-talk -------------------------------------------------------------
// Electron's global shortcuts only see key presses, not key releases or mouse side
// buttons, so hold mode uses uiohook-napi, which watches keys and mouse buttons
// system-wide. It only reacts to the one chosen key; nothing else is kept or logged.
let uio = null, uioRunning = false, holding = false, holdError = "";
const keyNames = new Map();
function loadHook() {
  if (uio) return uio;
  const mod = require("uiohook-napi");
  for (const [name, code] of Object.entries(mod.UiohookKey)) if (!keyNames.has(code)) keyNames.set(code, name);
  const down = (name) => { if (name !== settings.voice.holdKey || holding) return; holding = true; sendVoice("unmute"); updateTray(); };
  const up = (name) => { if (name !== settings.voice.holdKey || !holding) return; holding = false; sendVoice("mute"); updateTray(); };
  mod.uIOhook.on("keydown", (e) => down(keyNames.get(e.keycode)));
  mod.uIOhook.on("keyup", (e) => up(keyNames.get(e.keycode)));
  mod.uIOhook.on("mousedown", (e) => down(policy.mouseHoldKey(e.button)));
  mod.uIOhook.on("mouseup", (e) => up(policy.mouseHoldKey(e.button)));
  uio = mod;
  return uio;
}
function applyHoldToTalk() {
  const want = settings.voice.mode === "hold";
  holdError = "";
  try {
    if (want && !uioRunning) { loadHook().uIOhook.start(); uioRunning = true; log("hold-to-talk on", settings.voice.holdKey); }
    if (!want && uioRunning) { uio.uIOhook.stop(); uioRunning = false; holding = false; log("hold-to-talk off"); }
  } catch (err) {
    uioRunning = false;
    holdError = "Hold-to-talk couldn't start on this PC. Use Open mic or Press to talk instead.";
    log("hold-to-talk failed", err);
  }
}

// ---- Global hotkeys ---------------------------------------------------------
let hotkeyErrors = {};
function registerHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyErrors = {};
  const actions = {
    // In hold mode the held key talks; the talk shortcut is not registered.
    talk: settings.voice.mode === "hold" ? null : () => sendVoice("toggle-mute"),
    voiceWindow: () => toggleVoicePopOut(),
    overlay: () => saveSettings({ overlay: { enabled: !settings.overlay.enabled } }),
  };
  for (const [name, fn] of Object.entries(actions)) {
    const accel = settings.hotkeys[name];
    if (!accel || !fn) continue;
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
  // Frames inside a page (the Live map tab) may show only the pages allowed in frames.
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    if (policy.allowedInFrame(event.url, role, SITE)) return;
    event.preventDefault();
    openOutside(event.url);
  });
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
  win.once("ready-to-show", () => { if (!startHidden) { win.show(); shownOnceVisible = true; } });
  win.webContents.on("did-navigate", (_event, url, code) => {
    refresh();
    // A Render error page or a switched-off companion gets the app's own screen,
    // which keeps the window buttons and retries by itself.
    if (isCompanionUrl(url) && code >= 400) {
      log("companion page answered", code);
      showOffline(code === 404 ? "off" : `HTTP ${code}`);
    }
  });
  win.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = navigation replaced by another one
    log("load failed", code, description, url);
    if (!String(url).startsWith("file:")) showOffline(description || `error ${code}`);
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    log("main page crashed", details);
    if (win && !win.isDestroyed()) win.loadURL(SITE + "/companion");
  });
  win.webContents.on("did-finish-load", () => {
    send(win, "hv:settings", { settings, hotkeyErrors });
    send(win, "hv:voice:state", voiceState);
    send(win, "hv:overlay:state", { open: Boolean(overlayWin) });
    send(win, "hv:voice:devices", voiceDevices);
    send(win, "hv:update", updateState);
    send(win, "hv:game", gameView());
  });
  win.on("close", (event) => { if (!quitting && settings.app.closeToTray) { event.preventDefault(); win.hide(); } });
  win.on("closed", () => { win = null; if (!settings.app.closeToTray && !quitting) { quitting = true; app.quit(); } });
  win.loadURL(SITE + "/companion");
}

function isCompanionUrl(url) {
  try { const u = new URL(url); return u.origin === new URL(SITE).origin && /^\/companion(?:\.html|\/)?$/.test(u.pathname); } catch { return false; }
}
function showOffline(reason) {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible() && !(settings.app.startInTray && !shownOnceVisible)) win.show();
  win.loadFile(OFFLINE_FILE, { query: { reason: String(reason || "").slice(0, 80) } });
}
let shownOnceVisible = false;
ipcMain.on("hv:offline", (event, action) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
  if (!String(event.senderFrame?.url || "").startsWith(pathToFileURL(OFFLINE_FILE).href)) return;
  if (action === "retry") win.loadURL(SITE + "/companion");
  else if (action === "minimize") win.minimize();
  else if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === "close") win.close();
});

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
let lastLoggedVoice = "";
ipcMain.on("hv:voice:report-state", (event, state) => {
  if (!fromSite(event, voiceWin) || !state || typeof state !== "object") return;
  voiceState = {
    state: String(state.state || "").slice(0, 32), label: String(state.label || "").slice(0, 80), detail: String(state.detail || "").slice(0, 240),
    muted: state.muted === true, speaking: state.speaking === true, nearby: Number.isSafeInteger(state.nearby) ? state.nearby : 0,
    someoneTalking: state.someoneTalking === true, poppedOut: voicePoppedOut,
  };
  if (voiceState.state !== lastLoggedVoice) { lastLoggedVoice = voiceState.state; log("voice", voiceState.state, voiceState.detail || ""); }
  // In "press to talk" mode, start muted every time the mic opens.
  // In hold-to-talk mode too: the mic stays muted until the key is held.
  if ((settings.voice.mode === "toggle" || settings.voice.mode === "hold") && state.state === "on" && state.firstOpen === true && !holding) sendVoice("mute");
  send(win, "hv:voice:state", voiceState);
  send(overlayWin, "hv:voice:state", voiceState);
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
  overlayWin.on("closed", () => { overlayWin = null; arranging = false; grab = null; send(win, "hv:overlay:state", { open: false, arranging: false }); updateTray(); });
  placeOverlay();
  overlayWin.loadURL(SITE + "/overlay?clear=1&app=1");
  overlayWin.webContents.on("did-finish-load", () => { send(overlayWin, "hv:voice:state", voiceState); send(overlayWin, "hv:overlay:arranging", arranging); });
  send(win, "hv:overlay:state", { open: true });
  updateTray();
}
function closeOverlay() { if (overlayWin) overlayWin.close(); }
function overlayRect() {
  return policy.overlayPlace(settings.overlay, screen.getPrimaryDisplay().workArea, screen.getAllDisplays().map((d) => d.workArea));
}
function placeOverlay() {
  if (!overlayWin) return;
  overlayWin.setBounds(overlayRect());
  overlayWin.setOpacity(settings.overlay.opacity);
  overlayWin.setIgnoreMouseEvents(settings.overlay.clickThrough && !arranging, { forward: true });
}
// Move mode: the overlay takes the mouse until Done, and follows it while pressed.
let arranging = false, grab = null;
function setArranging(on) {
  arranging = on;
  grab = null;
  if (on && !settings.overlay.enabled) saveSettings({ overlay: { enabled: true } });
  placeOverlay();
  send(overlayWin, "hv:overlay:arranging", arranging);
  send(win, "hv:overlay:state", { open: Boolean(overlayWin), arranging });
}
ipcMain.handle("hv:overlay:arrange", (event, on) => { if (fromSite(event, win)) setArranging(on === true); });
ipcMain.on("hv:overlay:arrange-done", (event) => { if (fromSite(event, overlayWin)) setArranging(false); });
ipcMain.on("hv:overlay:drag", (event, step) => {
  if (!arranging || !fromSite(event, overlayWin)) return;
  const mouse = screen.getCursorScreenPoint();
  if (step === "start") {
    const { x, y } = overlayWin.getBounds();
    grab = { dx: mouse.x - x, dy: mouse.y - y };
  } else if (grab) {
    const { width, height } = overlayRect();
    // Always the same size: moving between screens with different scaling can drift it.
    overlayWin.setBounds({ x: mouse.x - grab.dx, y: mouse.y - grab.dy, width, height });
    if (step === "end") { saveSettings({ overlay: { x: mouse.x - grab.dx, y: mouse.y - grab.dy } }); grab = null; }
  }
});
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
  if (next.state === "ready" && policy.alertAllowed(settings, "update") && Notification.isSupported()) {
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
  autoUpdater.on("error", (err) => { log("update error", err); setUpdate({ state: "error" }); });
  autoUpdater.on("update-downloaded", (info) => log("update downloaded", info?.version || ""));
  const check = () => autoUpdater.checkForUpdates().catch((err) => { log("update check failed", err); setUpdate({ state: "error" }); });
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

// ---- The Isle: Play button and game detection ----------------------------------
// Every 10 s the app looks for TheIsle*.exe. When the game starts it connects voice
// (and shows the overlay if chosen); when the game closes it undoes only what it did.
const game = { running: false, voiceByGame: false, overlayByGame: false, checkedAt: null, startedAt: null };
function gameView() { return { running: game.running, supported: process.platform === "win32", checkedAt: game.checkedAt }; }
function checkGame() {
  if (process.platform !== "win32") return;
  execFile("tasklist", ["/FO", "CSV", "/NH"], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    if (err) return;
    game.checkedAt = Date.now();
    const running = policy.gameRunning(stdout);
    if (running === game.running) return;
    game.running = running;
    game.startedAt = running ? Date.now() : null;
    log(running ? "The Isle started" : "The Isle closed");
    updatePresence();
    if (running) {
      if (settings.game.autoVoice && !voiceWin) { game.voiceByGame = true; openVoice(); }
      if (settings.game.autoOverlay && !overlayWin) { game.overlayByGame = true; showOverlay(); }
    } else {
      if (game.voiceByGame) closeVoice();
      if (game.overlayByGame && !settings.overlay.enabled) closeOverlay();
      game.voiceByGame = false; game.overlayByGame = false;
    }
    send(win, "hv:game", gameView());
    updateTray();
  });
}
ipcMain.handle("hv:game:get", (event) => (fromSite(event, win) ? gameView() : null));
ipcMain.handle("hv:game:launch", (event) => {
  if (!fromSite(event, win)) return false;
  log("Play pressed");
  shell.openExternal(policy.GAME_LAUNCH_URL).catch((err) => log("Steam launch failed", err));
  return true;
});

// ---- Diagnostics ----------------------------------------------------------------
function diagnostics() {
  let tail = "";
  try { tail = fs.readFileSync(logFile(), "utf8").split("\n").slice(-150).join("\n"); } catch { tail = "(no log yet)"; }
  return policy.redact([
    `Hollow Valley Companion ${app.getVersion()} (Electron ${process.versions.electron})`,
    `Windows ${os.release()} ${os.arch()}, ${Math.round(os.totalmem() / 1e9)} GB RAM`,
    `Signed in: ${Boolean(last?.signedIn)} · voice: ${voiceState.state} · overlay: ${overlayWin ? "on" : "off"} · game running: ${game.running} · update: ${updateState.state}`,
    `Settings: ${JSON.stringify(settings)}`,
    "--- log ---",
    tail,
  ].join("\n"));
}
ipcMain.handle("hv:diagnostics:copy", (event) => {
  if (!fromSite(event, win)) return false;
  clipboard.writeText(diagnostics());
  return true;
});
ipcMain.handle("hv:diagnostics:open", (event) => {
  if (!fromSite(event, win)) return false;
  fs.mkdirSync(logDir(), { recursive: true });
  shell.openPath(logDir());
  return true;
});

// ---- Discord presence: "Playing on Hollow Valley Isle" while The Isle runs ----
// The Discord app id comes from the site's summary; the species only when the
// server sees you in game. Switch: Settings > Show Hollow Valley on Discord.
const presence = createPresence({ log });
function updatePresence() {
  const id = last?.discord?.clientId;
  if (!settings.app.discordPresence || !game.running || !id) { presence.clear(); return; }
  const p = last.playing || {};
  presence.set(id, activityFor({ species: p.species || null, growthPct: Number.isFinite(p.growthPct) ? p.growthPct : null, startedAt: game.startedAt, site: SITE }));
}

// ---- Alerts and tray --------------------------------------------------------
function notify(alert) {
  if (!policy.alertAllowed(settings, alert.kind) || !Notification.isSupported()) return;
  const n = new Notification({ title: alert.title, body: alert.body });
  n.on("click", () => {
    if (alert.url) return shell.openExternal(alert.url);
    showWindow();
    if (alert.section) send(win, "hv:open-section", alert.section);
  });
  n.show();
}

async function refresh() {
  try {
    const res = await net.fetch(SITE + "/api/companion/summary", { session: session.fromPartition(PARTITION), headers: { Accept: "application/json" }, cache: "no-store" });
    const next = res.ok ? await res.json() : null;
    for (const alert of policy.alerts(last, next, Date.now(), notified)) notify(alert);
    if (next) last = next;
  } catch { /* keep the last reading; try again next poll */ }
  updatePresence();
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
    { label: game.running ? "The Isle is running" : "Play The Isle", enabled: !game.running, click: () => shell.openExternal(policy.GAME_LAUNCH_URL).catch(() => {}) },
    { label: "Live map", click: () => openOutside(SITE + "/livemap") },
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
  checkGame();
  setInterval(checkGame, GAME_POLL_MS);
  log("started", app.getVersion());
}

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (uioRunning) { try { uio.uIOhook.stop(); } catch { /* quitting anyway */ } }
  presence.close();
});
app.on("window-all-closed", (event) => { if (!quitting) event.preventDefault(); });

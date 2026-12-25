"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, nativeImage, session, shell } = require("electron");
const path = require("node:path");
const policy = require("./policy");

// Auto-update from the console-latest GitHub release (see package.json "publish").
let autoUpdater = null;
try { ({ autoUpdater } = require("electron-updater")); } catch { /* dev runs without it */ }

const SITE = process.env.HV_CONSOLE_SITE || policy.SITE;
const PARTITION = "persist:hollow-valley-console";
const POLL_MS = 60_000;
const UPDATE_MS = 6 * 3600 * 1000;

let win = null;
let tray = null;
let last = null;
let quitting = false;
let updateReady = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(start);
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0a0b0d",
    title: "Hollow Valley Console",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    autoHideMenuBar: true,
    // Native window buttons drawn over the console's own top bar.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#0a0b0d", symbolColor: "#c9ced6", height: 52 },
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  const contents = win.webContents;
  // Lets the console page know it runs in the app, so it can draw the title bar area.
  contents.setUserAgent(contents.getUserAgent() + " HollowValleyConsole/" + app.getVersion());
  // Only the Hollow Valley site and the Steam sign-in page open in the app.
  contents.setWindowOpenHandler(({ url }) => {
    if (policy.isAppUrl(url, SITE)) {
      contents.loadURL(url);
    } else if (/^https?:/i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    const action = policy.localAction(url);
    if (action) {
      event.preventDefault();
      if (action === "switch") signOut();
      else contents.loadURL(SITE + policy.LOCAL_PATHS[action]);
      return;
    }
    if (!policy.isAppUrl(url, SITE)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  contents.on("did-navigate", async (_event, url, httpStatus) => {
    const target = policy.consoleRedirect(url, SITE);
    if (target) {
      contents.loadURL(target);
    } else if (policy.accessDenied(url, httpStatus, SITE)) {
      // The site answers a plain 404 to anyone without console access, signed in or not.
      showLocal((await signedIn()) ? "no-access" : "sign-in");
    }
    refreshStatus();
  });
  contents.on("did-fail-load", (_event, code, _text, url, isMainFrame) => {
    // -3 is a navigation we replaced ourselves.
    if (isMainFrame && code !== -3 && /^https?:/i.test(url)) showLocal("offline");
  });

  win.on("close", (event) => {
    // Closing the window keeps the app in the tray so alerts still arrive.
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => { win = null; });

  contents.loadURL(SITE + "/console");
}

// The app's own sign-in, no-access and offline screens.
function showLocal(screen) {
  if (win) win.loadFile(path.join(__dirname, "start.html"), { hash: screen });
}

async function signedIn() {
  try {
    const res = await siteFetch("/api/me");
    return res.ok && Boolean((await res.json())?.user);
  } catch {
    return false;
  }
}

function siteFetch(pathname) {
  return session.fromPartition(PARTITION).fetch(SITE + pathname, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
}

function buildTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "build", "icon.png")).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(policy.trayText(null));
  tray.on("click", showWindow);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setToolTip(policy.trayText(last));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: policy.trayText(last), enabled: false },
    { type: "separator" },
    { label: "Open console", click: showWindow },
    { label: "Refresh status", click: refreshStatus },
    { label: "Sign out", click: signOut },
    ...(updateReady ? [{ label: `Restart to update to ${updateReady}`, click: installUpdate }] : []),
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

async function refreshStatus() {
  try {
    // Works for the owner and for staff; the owner-only route would leave staff without a status.
    const res = await siteFetch("/api/console/overview");
    const next = res.ok ? policy.summarize(await res.json()) : null;
    for (const alert of policy.statusAlerts(last, next)) {
      if (Notification.isSupported()) {
        const n = new Notification({ title: alert.title, body: alert.body, silent: false });
        n.on("click", showWindow);
        n.show();
      }
    }
    last = next;
  } catch {
    last = null;
  }
  updateTrayMenu();
}

async function signOut() {
  await session.fromPartition(PARTITION).clearStorageData({ storages: ["cookies"] });
  last = null;
  updateTrayMenu();
  showWindow();
  showLocal("sign-in");
}

// Checks at start and every 6 hours, downloads in the background, and installs when
// the app quits. The app normally sits in the tray, so the tray also offers a restart.
function startUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", () => { /* offline or no release yet; the next check tries again */ });
  autoUpdater.on("update-downloaded", (info) => {
    updateReady = info?.version || "the new version";
    updateTrayMenu();
    if (Notification.isSupported()) {
      const n = new Notification({ title: "Hollow Valley Console update ready", body: `Click to restart and install ${updateReady}.` });
      n.on("click", installUpdate);
      n.show();
    }
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, UPDATE_MS);
}

function installUpdate() {
  quitting = true;
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
}

function start() {
  app.setAppUserModelId("com.hollowvalley.console");
  Menu.setApplicationMenu(null);
  // The site needs no camera, microphone, location or notifications from the page itself.
  session.fromPartition(PARTITION).setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  createWindow();
  buildTray();
  setInterval(refreshStatus, POLL_MS);
  startUpdater();
}

app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", (event) => event.preventDefault());

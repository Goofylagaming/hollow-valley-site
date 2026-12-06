"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, nativeImage, net, session, shell } = require("electron");
const path = require("node:path");
const policy = require("./policy");

const SITE = process.env.HV_CONSOLE_SITE || policy.SITE;
const PARTITION = "persist:hollow-valley-console";
const POLL_MS = 60_000;

let win = null;
let tray = null;
let last = null;
let quitting = false;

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
    if (!policy.isAppUrl(url, SITE)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  contents.on("did-navigate", (_event, url) => {
    const target = policy.consoleRedirect(url, SITE);
    if (target) contents.loadURL(target);
    refreshStatus();
  });
  // The console answers "not found" until the owner signs in.
  contents.on("did-finish-load", async () => {
    const url = new URL(contents.getURL());
    if (url.origin === new URL(SITE).origin && url.pathname.startsWith("/console")) {
      const text = await contents.executeJavaScript("document.body ? document.body.innerText.slice(0, 200) : ''", true).catch(() => "");
      if (/not found/i.test(text) && !/Server controls|OWNER CONSOLE/.test(text)) contents.loadURL(SITE + "/owner-login");
    }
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
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

async function refreshStatus() {
  try {
    const res = await net.fetch(SITE + "/api/admin/server-management", {
      session: session.fromPartition(PARTITION),
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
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
  win.webContents.loadURL(SITE + "/owner-login");
}

function start() {
  app.setAppUserModelId("com.hollowvalley.console");
  Menu.setApplicationMenu(null);
  // The site needs no camera, microphone, location or notifications from the page itself.
  session.fromPartition(PARTITION).setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  createWindow();
  buildTray();
  setInterval(refreshStatus, POLL_MS);
}

app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", (event) => event.preventDefault());

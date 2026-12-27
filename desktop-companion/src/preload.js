"use strict";

// Bridge between the Hollow Valley pages and the Windows app. Runs sandboxed, so it
// can only use contextBridge and ipcRenderer. It exposes window.hvCompanion only on
// the Hollow Valley site itself (never on the Steam sign-in page), and the main
// process checks every call's sender again.
const { contextBridge, ipcRenderer } = require("electron");

const argValue = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3);
const SITE = argValue("hv-site");
const ROLE = argValue("hv-role"); // "main", "voice" or "overlay"

function onSite() {
  try { return Boolean(SITE) && window.location.origin === new URL(SITE).origin; } catch { return false; }
}

function listen(channel, fn) {
  if (typeof fn !== "function") return () => {};
  const handler = (_event, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

if (onSite()) {
  const api = {
    app: true,
    role: ROLE,
    version: argValue("hv-version"),
    platform: process.platform,
  };

  if (ROLE === "main") {
    Object.assign(api, {
      window: {
        minimize: () => ipcRenderer.send("hv:window", "minimize"),
        maximize: () => ipcRenderer.send("hv:window", "maximize"),
        close: () => ipcRenderer.send("hv:window", "close"),
      },
      getSettings: () => ipcRenderer.invoke("hv:settings:get"),
      setSettings: (patch) => ipcRenderer.invoke("hv:settings:set", patch),
      onSettings: (fn) => listen("hv:settings", fn),
      voice: {
        connect: () => ipcRenderer.invoke("hv:voice:connect"),
        disconnect: () => ipcRenderer.invoke("hv:voice:disconnect"),
        toggleMute: () => ipcRenderer.send("hv:voice:command", "toggle-mute"),
        popOut: () => ipcRenderer.invoke("hv:voice:popout"),
        onState: (fn) => listen("hv:voice:state", fn),
        onLevels: (fn) => listen("hv:voice:levels", fn),
        onDevices: (fn) => listen("hv:voice:devices", fn),
      },
      overlay: {
        toggle: () => ipcRenderer.invoke("hv:overlay:toggle"),
        arrange: (on) => ipcRenderer.invoke("hv:overlay:arrange", on === true),
        onState: (fn) => listen("hv:overlay:state", fn),
      },
      signOut: () => ipcRenderer.invoke("hv:sign-out"),
      // A desktop alert was clicked: show that part of the app (e.g. "friends").
      onOpenSection: (fn) => listen("hv:open-section", fn),
      game: {
        get: () => ipcRenderer.invoke("hv:game:get"),
        launch: () => ipcRenderer.invoke("hv:game:launch"),
        onState: (fn) => listen("hv:game", fn),
      },
      diagnostics: {
        copy: () => ipcRenderer.invoke("hv:diagnostics:copy"),
        openFolder: () => ipcRenderer.invoke("hv:diagnostics:open"),
      },
      update: {
        get: () => ipcRenderer.invoke("hv:update:get"),
        check: () => ipcRenderer.invoke("hv:update:check"),
        install: () => ipcRenderer.invoke("hv:update:install"),
        onState: (fn) => listen("hv:update", fn),
      },
    });
  }

  if (ROLE === "voice") {
    // voice.js reports to the app and takes mute commands from hotkeys and the dashboard.
    Object.assign(api, {
      voiceHost: true,
      reportState: (state) => ipcRenderer.send("hv:voice:report-state", state),
      reportLevels: (levels) => ipcRenderer.send("hv:voice:report-levels", levels),
      reportDevices: (list) => ipcRenderer.send("hv:voice:report-devices", list),
      onCommand: (fn) => listen("hv:voice:command", fn),
    });
  }

  if (ROLE === "overlay") {
    // The overlay shows how many voice players are near you (a count, never names).
    Object.assign(api, {
      voice: { onState: (fn) => listen("hv:voice:state", fn) },
      arrange: {
        onState: (fn) => listen("hv:overlay:arranging", fn),
        drag: (step) => ipcRenderer.send("hv:overlay:drag", step),
        done: () => ipcRenderer.send("hv:overlay:arrange-done"),
      },
    });
  }

  contextBridge.exposeInMainWorld("hvCompanion", Object.freeze(api));
}

// The app's own "Can't reach Hollow Valley" screen (src/offline.html) gets only
// Retry and the window buttons.
if (ROLE === "main" && window.location.protocol === "file:" && /\/offline\.html$/.test(window.location.pathname)) {
  contextBridge.exposeInMainWorld("hvOffline", Object.freeze({
    retry: () => ipcRenderer.send("hv:offline", "retry"),
    window: (action) => ipcRenderer.send("hv:offline", action),
  }));
}

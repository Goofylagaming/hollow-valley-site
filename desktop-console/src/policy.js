"use strict";

// Pure rules shared by the app and its tests. No Electron imports here.
const SITE = "https://hollowvalleyisle.com";

// Steam sign-in goes through steamcommunity.com and comes straight back.
const LOGIN_HOSTS = new Set(["steamcommunity.com"]);

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

// Pages that may open inside the app window. Everything else opens in the browser.
function isAppUrl(url, site = SITE) {
  const u = parse(url);
  const s = parse(site);
  if (!u || !s) return false;
  if (u.origin === s.origin) return true;
  return u.protocol === "https:" && LOGIN_HOSTS.has(u.hostname) && u.pathname.startsWith("/openid");
}

// After a sign-in the site lands on the admin hub; the app always wants the console.
function consoleRedirect(url, site = SITE) {
  const u = parse(url);
  const s = parse(site);
  if (!u || !s || u.origin !== s.origin) return null;
  if (u.pathname === "/admin" || u.pathname === "/admin/" || u.pathname === "/") return s.origin + "/console";
  return null;
}

// Buttons on the app's own screens (start.html) are hv-console: links.
const LOCAL_PATHS = Object.freeze({
  steam: "/auth/steam?returnTo=/console",
  owner: "/owner-login",
  retry: "/console",
});
function localAction(url) {
  const m = /^hv-console:([a-z]+)$/.exec(String(url));
  return m && (m[1] === "switch" || Object.hasOwn(LOCAL_PATHS, m[1])) ? m[1] : null;
}

// The site hides the console behind a 404 for anyone who may not open it.
function accessDenied(url, httpStatus, site = SITE) {
  const u = parse(url);
  const s = parse(site);
  if (!u || !s || u.origin !== s.origin) return false;
  return /^\/console(\/|$)/.test(u.pathname) && [401, 403, 404].includes(httpStatus);
}

// Compare two status readings and return the alerts worth a desktop notification.
function statusAlerts(prev, next) {
  const alerts = [];
  if (!next) return alerts;
  if (prev && prev.serverUp === true && next.serverUp === false) {
    alerts.push({ title: "Server is down", body: "The Isle server process stopped." });
  }
  if (prev && prev.serverUp === false && next.serverUp === true) {
    alerts.push({ title: "Server is back", body: "The Isle server process is running again." });
  }
  if (prev && prev.agentUp === true && next.agentUp === false) {
    alerts.push({ title: "VPS agent offline", body: "Console actions can't reach the VPS until the agent reconnects." });
  }
  const seen = new Set((prev?.jobs || []).filter((j) => isFinal(j.state)).map((j) => j.id));
  if (prev) {
    for (const job of next.jobs || []) {
      if (isFinal(job.state) && !seen.has(job.id)) {
        const ok = job.state === "succeeded";
        alerts.push({ title: `${job.label || job.action}: ${ok ? "done" : job.state}`, body: String(job.result || "").slice(0, 180) });
      }
    }
  }
  return alerts;
}
function isFinal(state) { return ["succeeded", "failed", "expired", "unknown"].includes(state); }

// Reduce the site's management overview to what the tray needs.
function summarize(overview) {
  if (!overview || typeof overview !== "object") return null;
  const count = overview.snapshot?.server?.processCount;
  return {
    agentUp: overview.connected === true,
    serverUp: overview.connected === true ? count === 1 : null,
    jobs: (Array.isArray(overview.jobs) ? overview.jobs : [])
      .filter((j) => j && j.target === "console")
      .map((j) => ({ id: j.id, action: j.action, label: j.label, state: j.state, result: j.result })),
  };
}

function trayText(summary) {
  if (!summary) return "Hollow Valley Console: sign in to see status";
  const server = summary.serverUp === null ? "unknown" : summary.serverUp ? "online" : "OFFLINE";
  return `Hollow Valley: server ${server}, VPS agent ${summary.agentUp ? "connected" : "offline"}`;
}

module.exports = { SITE, LOCAL_PATHS, isAppUrl, localAction, accessDenied, consoleRedirect, statusAlerts, summarize, trayText };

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

// Only the site's own voice page may use the microphone. Nothing else gets any permission.
function allowPermission(permission, requestingUrl, site = SITE) {
  const u = parse(requestingUrl), s = parse(site);
  if (!u || !s || u.origin !== s.origin) return false;
  return permission === "media" && u.pathname.startsWith("/voice");
}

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
  return out;
}

function trayText(summary) {
  if (!summary) return "Hollow Valley Companion";
  const s = summary.server || {};
  const server = !s.known ? "status unknown" : s.online ? `online${s.playerCount !== null && s.playerCount !== undefined ? ", " + s.playerCount + " players" : ""}` : "offline";
  const friends = summary.friends ? `, ${summary.friends.online.length} friend(s) online` : "";
  return `Hollow Valley: ${server}${friends}`;
}

module.exports = { SITE, EVENT_SOON_MS, isAppUrl, allowPermission, alerts, trayText };

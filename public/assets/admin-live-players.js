const { api } = window.HDS;

let liveView = null;
let liveError = "";
let refreshTimer = 0;

function text(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value ?? "—";
}

function formatWhen(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function formatMinutes(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value)) return "Time unknown";
  if (value < 60) return `${value}m tracked`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours}h ${rest}m tracked` : `${hours}h tracked`;
}

function sourceLabel(source) {
  if (source === "external-presence") return "Presence feed";
  if (source === "rcon") return "RCON read";
  if (source === "rcon-fallback") return "RCON read, presence feed delayed";
  return "Automation";
}

function emptyRow(message) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = 5;
  cell.className = "ops-empty";
  cell.textContent = message;
  row.append(cell);
  return row;
}

function badge(label, kind) {
  const el = document.createElement("span");
  el.className = kind ? `live-badge ${kind}` : "live-badge";
  el.textContent = label;
  return el;
}

function matchesFilter(player) {
  const query = String(document.getElementById("live-search")?.value || "").trim().toLowerCase();
  const attentionOnly = Boolean(document.getElementById("live-attention")?.checked);
  if (attentionOnly && !player.attention) return false;
  if (!query) return true;
  return String(player.name || "").toLowerCase().includes(query) ||
    String(player.species || "").toLowerCase().includes(query) ||
    String(player.steamId || "").includes(query) ||
    String(player.account?.username || "").toLowerCase().includes(query);
}

function renderAccount(cell, player) {
  if (!liveView?.accounts?.available || !player.account) {
    cell.append(badge("Unavailable", "warn"));
    const note = document.createElement("span");
    note.className = "live-sub";
    note.textContent = "Account link status could not be loaded.";
    cell.append(note);
    return;
  }
  const account = player.account;
  if (account.website) {
    const name = document.createElement("span");
    name.className = "live-name";
    name.textContent = account.username || "Website account";
    cell.append(name);
  } else {
    cell.append(badge("No website account", "warn"));
  }
  cell.append(document.createElement("br"));
  cell.append(badge(account.discord ? "Discord linked" : "Discord not linked", account.discord ? "ok" : "warn"));
  if (player.attention) {
    const note = document.createElement("span");
    note.className = "live-sub";
    note.textContent = player.attention;
    cell.append(note);
  }
}

function renderSession(cell, player) {
  if (!liveView?.presence?.available) {
    cell.append(badge("Unavailable", "warn"));
    const note = document.createElement("span");
    note.className = "live-sub";
    note.textContent = "Session history could not be loaded.";
    cell.append(note);
    return;
  }
  if (liveView.presence.enabled === false) {
    cell.append(badge("Tracking off", "warn"));
    const note = document.createElement("span");
    note.className = "live-sub";
    note.textContent = "Session tracking is turned off.";
    cell.append(note);
    return;
  }
  if (!player.session) {
    cell.textContent = "No open session recorded";
    return;
  }
  const length = document.createElement("span");
  length.className = "live-name";
  length.textContent = formatMinutes(player.session.trackedMinutes);
  const started = document.createElement("span");
  started.className = "live-sub";
  started.textContent = `Started ${formatWhen(player.session.startedAt)}`;
  const seen = document.createElement("span");
  seen.className = "live-sub";
  seen.textContent = `Last seen ${formatWhen(player.session.lastSeenAt)}`;
  cell.append(length, started, seen);
}

function renderPlayers() {
  const body = document.getElementById("live-players");
  if (!body) return;
  body.replaceChildren();
  if (liveError) {
    body.append(emptyRow(liveError));
    return;
  }
  const players = (liveView?.players || []).filter(matchesFilter);
  if (!liveView?.server?.online) {
    body.append(emptyRow("The Isle server is not reporting as online."));
    return;
  }
  if (!players.length) {
    const query = String(document.getElementById("live-search")?.value || "").trim();
    const attentionOnly = Boolean(document.getElementById("live-attention")?.checked);
    body.append(emptyRow(
      query || attentionOnly ? "No online players match that filter." : "No players are online."
    ));
    return;
  }

  for (const player of players) {
    const row = document.createElement("tr");

    const who = document.createElement("td");
    const name = document.createElement("span");
    name.className = "live-name";
    name.textContent = player.name || "Unknown player";
    const steam = document.createElement("code");
    steam.className = "live-steam";
    steam.textContent = player.steamId || "";
    who.append(name, steam);

    const dino = document.createElement("td");
    dino.textContent = player.species || "Species unknown";
    if (player.isPrime) dino.append(" ", badge("Prime", "ok"));

    const growth = document.createElement("td");
    growth.textContent = Number.isFinite(player.growthPercent) ? `${player.growthPercent}%` : "Unknown";

    const account = document.createElement("td");
    renderAccount(account, player);
    const session = document.createElement("td");
    renderSession(session, player);
    row.append(who, dino, growth, account, session);
    body.append(row);
  }
}

function renderSummary() {
  const server = liveView?.server || {};
  const players = Array.isArray(liveView?.players) ? liveView.players : [];
  text("live-server", !server.configured ? "Not configured" : server.online ? "Online" : "Offline");
  text("live-server-detail", server.checkedAt
    ? `${sourceLabel(server.source)} · ${formatWhen(server.checkedAt)}`
    : sourceLabel(server.source));
  const count = server.online ? `${players.length}` : "0";
  text("live-count", server.maxPlayers ? `${count}/${server.maxPlayers}` : count);
  text("live-count-detail", server.source === "rcon-fallback"
    ? "Presence feed delayed, using RCON read"
    : server.delayed ? "Snapshot is older than usual" : "Current snapshot");

  if (!liveView?.accounts?.available) {
    text("live-website", "Unavailable");
    text("live-website-detail", "Link status was not loaded");
    text("live-discord", "Unavailable");
    text("live-discord-detail", "Link status was not loaded");
  } else {
    const website = players.filter((player) => player.account?.website).length;
    const discord = players.filter((player) => player.account?.discord).length;
    text("live-website", String(website));
    text("live-website-detail", `${players.length - website} without a website account`);
    text("live-discord", String(discord));
    text("live-discord-detail", `${players.length - discord} without a Discord link`);
  }

  if (!liveView?.presence?.available) {
    text("live-sessions", "Unavailable");
    text("live-sessions-detail", "Presence history was not loaded");
  } else if (liveView.presence.enabled === false) {
    text("live-sessions", "Off");
    text("live-sessions-detail", "Session tracking is turned off");
  } else {
    const open = players.filter((player) => player.session).length;
    text("live-sessions", String(open));
    text("live-sessions-detail", "Open presence sessions");
  }

  const notes = [];
  if (!liveView?.accounts?.available) notes.push("Account links could not be checked, so nobody is marked unlinked.");
  if (!liveView?.presence?.available) notes.push("Session times could not be loaded. The dinosaur list is still current.");
  else if (liveView.presence.enabled === false) notes.push("Session tracking is turned off, so visit times are not shown.");
  if (server.source === "rcon-fallback") notes.push("The presence feed was delayed, so this list came from the RCON read.");
  else if (server.delayed) notes.push("This snapshot is older than the usual presence update.");
  notes.push("Steam IDs stay on this admin page.");
  text("live-message", notes.join(" "));
  text("live-updated", `Updated ${new Date().toLocaleTimeString()}`);
}

async function loadLivePlayers() {
  const button = document.getElementById("live-refresh");
  if (button) button.disabled = true;
  text("live-updated", "Refreshing…");
  try {
    liveError = "";
    liveView = await api("/api/admin-operations/live-players");
    renderSummary();
    renderPlayers();
  } catch (error) {
    liveView = null;
    liveError = error.message || "Could not load live players.";
    text("live-updated", liveError);
    text("live-server", "Unavailable");
    text("live-server-detail", "—");
    text("live-count", "—");
    text("live-count-detail", "—");
    text("live-website", "—");
    text("live-website-detail", "—");
    text("live-discord", "—");
    text("live-discord-detail", "—");
    text("live-sessions", "—");
    text("live-sessions-detail", "—");
    text("live-message", "");
    renderPlayers();
  } finally {
    if (button) button.disabled = false;
  }
}

function scheduleRefresh() {
  window.clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => {
    if (document.hidden) return;
    loadLivePlayers();
  }, 30000);
}

async function init() {
  const me = await window.HDS.loadMe();
  const guard = document.getElementById("live-guard");
  const content = document.getElementById("live-content");
  if (!me.loggedIn || !me.user?.is_admin) {
    guard.hidden = false;
    guard.replaceChildren();
    const denied = document.createElement("p");
    denied.className = "section-intro";
    denied.textContent = "Admin access is required.";
    guard.append(denied);
    content.hidden = true;
    return;
  }
  guard.hidden = true;
  content.hidden = false;
  document.getElementById("live-refresh")?.addEventListener("click", loadLivePlayers);
  document.getElementById("live-search")?.addEventListener("input", renderPlayers);
  document.getElementById("live-attention")?.addEventListener("change", renderPlayers);
  await loadLivePlayers();
  scheduleRefresh();
}

init();

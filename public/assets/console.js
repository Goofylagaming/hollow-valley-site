(() => {
  "use strict";

  // Every tool the admin hub and operations page already offer, in one place.
  // Native sections render here; the rest load the existing page in a frame
  // so their own permission checks and actions keep working unchanged.
  const SECTIONS = [
    { group: "Server" },
    { id: "overview", label: "Overview", icon: "◎", native: true },
    { id: "server", label: "Server management", icon: "⚙", url: "/admin/server" },
    { id: "operations", label: "Operations & health", icon: "♥", url: "/adminoperations" },
    { id: "chat", label: "In-game chat", icon: "✉", url: "/adminoperations#game-chat" },
    { id: "incidents", label: "Incidents", icon: "!", url: "/adminincidents" },
    { group: "Players" },
    { id: "players", label: "Live players", icon: "●", url: "/adminlive" },
    { id: "records", label: "Player records & tools", icon: "☰", url: "/admin" },
    { id: "restore", label: "Dino restore", icon: "↺", url: "/adminrestore" },
    { id: "supporters", label: "Supporters", icon: "★", url: "/adminsupporters" },
    { id: "support", label: "Support tickets", icon: "?", url: "/adminsupport" },
    { id: "reports", label: "Reports", icon: "⚑", url: "/adminreports" },
    { group: "Gameplay" },
    { id: "growth", label: "Growth", icon: "↗", url: "/adminoperations#growth-controls" },
    { id: "bodydrop", label: "Body drop", icon: "⇣", url: "/adminoperations#ops-global-bodydrop-toggle" },
    { id: "species-events", label: "Species coin events", icon: "◆", url: "/adminoperations#species-events" },
    { id: "territory", label: "Territory Wars", icon: "⚔", url: "/adminterritorywars" },
    { id: "event-rewards", label: "Event rewards", icon: "✦", url: "/events#event-admin-panel" },
    { id: "arcade", label: "Valley Arcade", icon: "♠", url: "/admin/arcade" },
    { id: "skins", label: "Skins", icon: "✎", url: "/skins" },
    { group: "Community" },
    { id: "comms", label: "Discord & HerbyBot", icon: "✆", url: "/admincomms" },
    { id: "announcements", label: "Feature announcements", icon: "✸", url: "/adminoperations#feature-announcements" },
    { id: "updates", label: "Site updates", icon: "✚", url: "/adminupdates" },
    { id: "roadmap", label: "Roadmap ideas", icon: "◇", url: "/adminroadmap" },
    { id: "rules", label: "Rules", icon: "§", url: "/adminrules" },
    { id: "activity", label: "Activity", icon: "≈", url: "/adminactivity" },
    { group: "Owner" },
    { id: "finance", label: "Finance", icon: "$", url: "/admin/finance" },
  ];
  const byId = new Map(SECTIONS.filter((s) => s.id).map((s) => [s.id, s]));

  const $ = (id) => document.getElementById(id);
  const nav = $("hvc-nav");
  const frame = $("hvc-frame");
  const side = $("hvc-side");
  const menu = $("hvc-menu");

  function text(el, value) { if (el) el.textContent = value == null || value === "" ? "—" : String(value); }

  for (const section of SECTIONS) {
    if (section.group) {
      const h = document.createElement("div");
      h.className = "hvc-group";
      h.textContent = section.group;
      nav.appendChild(h);
      continue;
    }
    const a = document.createElement("a");
    a.className = "hvc-link";
    a.href = "#" + section.id;
    a.dataset.section = section.id;
    const icon = document.createElement("i");
    icon.textContent = section.icon;
    a.append(icon, document.createTextNode(section.label));
    nav.appendChild(a);
  }

  // Strip the public site chrome from framed pages so they sit inside the console.
  frame.addEventListener("load", () => {
    try {
      const doc = frame.contentDocument;
      if (!doc || doc.getElementById("hvc-embed-style")) return;
      const style = doc.createElement("style");
      style.id = "hvc-embed-style";
      style.textContent = "#nav-slot,.topbar,footer{display:none!important}.app-shell{box-shadow:none!important}";
      doc.head.appendChild(style);
      // Links that leave the admin area open in a new tab, not inside the frame.
      doc.addEventListener("click", (event) => {
        const link = event.target.closest && event.target.closest("a[href]");
        if (!link || link.target) return;
        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin) { link.target = "_blank"; link.rel = "noopener"; }
      });
    } catch { /* cross-origin page: leave it as is */ }
    scrollFrameToHash();
  });

  // Admin pages reveal their panels only after the access check finishes, so
  // wait for the target panel to become visible before scrolling to it.
  let scrollTimer = null;
  function scrollFrameToHash() {
    clearInterval(scrollTimer);
    let tries = 0;
    scrollTimer = setInterval(() => {
      tries += 1;
      try {
        const win = frame.contentWindow;
        const hash = win.location.hash.slice(1);
        if (!hash) { clearInterval(scrollTimer); return; }
        const el = win.document.getElementById(decodeURIComponent(hash));
        if (el && el.getClientRects().length) {
          el.scrollIntoView({ block: "start" });
          clearInterval(scrollTimer);
        }
      } catch { clearInterval(scrollTimer); }
      if (tries > 40) clearInterval(scrollTimer);
    }, 150);
  }

  function show(id) {
    const section = byId.get(id) || byId.get("overview");
    for (const link of nav.querySelectorAll(".hvc-link")) {
      link.classList.toggle("active", link.dataset.section === section.id);
    }
    text($("hvc-title"), section.label);
    document.title = section.label + " | Hollow Valley Console";
    const open = $("hvc-open");
    if (section.native) {
      $("hvc-overview").hidden = false;
      $("hvc-frame-view").hidden = true;
      open.hidden = true;
      refreshOverview();
    } else {
      $("hvc-overview").hidden = true;
      $("hvc-frame-view").hidden = false;
      open.hidden = false;
      open.href = section.url;
      if (frame.dataset.src !== section.url) {
        const samePage = (frame.dataset.src || "").split("#")[0] === section.url.split("#")[0];
        frame.dataset.src = section.url;
        if (samePage && frame.contentWindow) {
          // Same page, different panel: jump without reloading it.
          try { frame.contentWindow.location.hash = section.url.split("#")[1] || ""; } catch {}
          scrollFrameToHash();
        } else {
          frame.src = section.url;
        }
      }
    }
    side.classList.remove("open");
    menu.setAttribute("aria-expanded", "false");
  }

  function route() { show(location.hash.replace(/^#/, "") || "overview"); }
  window.addEventListener("hashchange", route);
  document.addEventListener("click", (event) => {
    const go = event.target.closest && event.target.closest("[data-go]");
    if (go) { event.preventDefault(); location.hash = go.dataset.go; }
  });
  menu.addEventListener("click", () => {
    const open = side.classList.toggle("open");
    menu.setAttribute("aria-expanded", String(open));
  });

  async function getJson(url) {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error(url + " " + res.status);
    return res.json();
  }

  function pill(id, state, label) {
    const el = $(id);
    if (!el) return;
    el.classList.remove("ok", "bad", "warn");
    if (state) el.classList.add(state);
    el.querySelector("span").textContent = label;
  }

  function duration(fromIso) {
    const ms = Date.now() - Date.parse(fromIso);
    if (!Number.isFinite(ms) || ms < 0) return null;
    const m = Math.floor(ms / 60000);
    const h = Math.floor(m / 60);
    return h ? `${h}h ${m % 60}m` : `${m}m`;
  }

  function renderPlayers(view) {
    const body = $("ov-player-rows");
    body.textContent = "";
    const players = Array.isArray(view?.players) ? view.players : [];
    if (!players.length) {
      const tr = body.insertRow();
      const td = tr.insertCell();
      td.colSpan = 4;
      td.textContent = view?.server?.online ? "Nobody online right now." : "Player feed unavailable.";
      return;
    }
    for (const p of players.slice(0, 40)) {
      const tr = body.insertRow();
      tr.insertCell().textContent = p.name || p.steamId || "Unknown";
      tr.insertCell().textContent = (p.species || "—") + (p.isPrime ? " · Prime" : "");
      tr.insertCell().textContent = p.growthPercent == null ? "—" : p.growthPercent + "%";
      tr.insertCell().textContent = p.session?.trackedMinutes == null ? "—" : p.session.trackedMinutes + " min";
    }
  }

  function renderManagement(m) {
    const list = $("ov-tasks");
    list.textContent = "";
    const tasks = m?.snapshot?.tasks || {};
    const names = m?.taskNames || {};
    const keys = Object.keys(names);
    if (!keys.length) {
      const li = document.createElement("li");
      li.textContent = "No task data yet.";
      list.appendChild(li);
    }
    for (const key of keys) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = names[key];
      const state = document.createElement("b");
      const value = tasks[key] || "Unknown";
      state.textContent = value;
      state.className = value === "Running" || value === "Ready" ? "hvc-state-ok"
        : value === "Missing" ? "hvc-state-bad" : "hvc-state-muted";
      li.append(name, state);
      list.appendChild(li);
    }
    const log = m?.snapshot?.logs?.restart;
    $("ov-restart-log").textContent = Array.isArray(log) && log.length ? log.join("\n") : "No restart log lines reported.";

    const server = m?.snapshot?.server || {};
    text($("ov-uptime"), server.startedAt ? duration(server.startedAt) : "—");
    text($("ov-uptime-detail"), server.startedAt ? "Since " + new Date(server.startedAt).toLocaleString() : "Game process start");
    if (m?.connected) {
      text($("ov-agent"), "Connected");
      text($("ov-agent-detail"), `Heartbeat ${m.ageSeconds ?? "?"}s ago · ${m.writesEnabled ? "actions on" : "read-only"}`);
      pill("hvc-pill-agent", "ok", "VPS agent: connected");
    } else {
      text($("ov-agent"), m?.featureEnabled === false ? "Disabled" : "Offline");
      text($("ov-agent-detail"), m?.receivedAt ? "Last heartbeat " + new Date(m.receivedAt).toLocaleString() : "No heartbeat received");
      pill("hvc-pill-agent", "bad", "VPS agent: offline");
    }
  }

  let loading = false;
  async function refreshOverview() {
    if (loading) return;
    loading = true;
    const [live, management] = await Promise.allSettled([
      getJson("/api/admin-operations/live-players"),
      getJson("/api/admin/server-management"),
    ]);
    loading = false;

    if (live.status === "fulfilled") {
      const s = live.value.server || {};
      const count = s.playerCount ?? 0;
      const max = s.maxPlayers ? " / " + s.maxPlayers : "";
      text($("ov-server"), s.online ? "Online" : "Offline");
      text($("ov-server-detail"), s.checkedAt ? "Checked " + new Date(s.checkedAt).toLocaleTimeString() + (s.delayed ? " · delayed" : "") : "—");
      text($("ov-players"), count + max);
      text($("ov-players-detail"), live.value.presence?.enabled ? "Presence tracking on" : "Presence tracking off");
      pill("hvc-pill-server", s.online ? "ok" : "bad", "Server: " + (s.online ? "online" : "offline"));
      pill("hvc-pill-players", s.online ? "ok" : "", "Players: " + count + max);
      renderPlayers(live.value);
    } else {
      text($("ov-server"), "Unknown");
      text($("ov-server-detail"), "Player feed unavailable");
      pill("hvc-pill-server", "warn", "Server: unknown");
      renderPlayers(null);
    }

    if (management.status === "fulfilled") renderManagement(management.value);
    else renderManagement(null);

    text($("ov-updated"), "Updated " + new Date().toLocaleTimeString() + " · refreshes every 30 seconds");
  }

  setInterval(() => { if (!$("hvc-overview").hidden) refreshOverview(); }, 30000);
  route();
  if (location.hash && location.hash !== "#overview") refreshOverview();
})();

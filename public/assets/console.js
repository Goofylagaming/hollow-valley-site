(() => {
  "use strict";

  // Every tool the admin hub and operations page already offer, in one place.
  // Native sections render here; the rest load the existing page in a frame
  // so their own permission checks and actions keep working unchanged.
  const SECTIONS = [
    { group: "Server" },
    { id: "overview", label: "Overview", icon: "◎", native: "hvc-overview" },
    { id: "controls", label: "Server controls", icon: "⏻", native: "hvc-controls" },
    { id: "server", label: "Server management", icon: "⚙", url: "/admin/server" },
    { id: "operations", label: "Operations & health", icon: "♥", url: "/adminoperations" },
    { id: "chat", label: "In-game chat", icon: "✉", url: "/adminoperations#game-chat" },
    { id: "incidents", label: "Incidents", icon: "!", url: "/adminincidents" },
    { group: "Players" },
    { id: "player-actions", label: "Player actions", icon: "☺", native: "hvc-playeractions" },
    { id: "players", label: "Live players", icon: "●", url: "/adminlive" },
    { id: "records", label: "Player records & tools", icon: "☰", url: "/admin" },
    { id: "restore", label: "Dino restore", icon: "↺", url: "/adminrestore" },
    { id: "supporters", label: "Supporters", icon: "★", url: "/adminsupporters" },
    { id: "support", label: "Support tickets", icon: "?", url: "/adminsupport" },
    { id: "reports", label: "Reports", icon: "⚑", url: "/adminreports" },
    { group: "Gameplay" },
    { id: "growth-ai", label: "Growth & AI", icon: "↗", native: "hvc-growthai" },
    { id: "ai-event", label: "AI event", icon: "☄", native: "hvc-aievent" },
    { id: "growth", label: "Growth test tools", icon: "⚗", url: "/adminoperations#growth-controls" },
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
  const NATIVE_VIEWS = SECTIONS.filter((s) => s.native).map((s) => s.native);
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
    for (const view of NATIVE_VIEWS) $(view).hidden = view !== section.native;
    if (section.native) {
      $("hvc-frame-view").hidden = true;
      open.hidden = true;
      refreshOverview();
    } else {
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
      // Fall back to the VPS agent's process check when the player feed is down.
      const m = management.status === "fulfilled" ? management.value : null;
      const count = m?.connected ? m.snapshot?.server?.processCount : null;
      const known = Number.isInteger(count);
      text($("ov-server"), known ? (count === 1 ? "Online" : "Offline") : "Unknown");
      text($("ov-server-detail"), known ? "From the VPS agent · player feed unavailable" : "Player feed unavailable");
      pill("hvc-pill-server", known ? (count === 1 ? "ok" : "bad") : "warn",
        "Server: " + (known ? (count === 1 ? "online" : "offline") : "unknown"));
      renderPlayers(null);
    }

    if (management.status === "fulfilled") renderManagement(management.value);
    else renderManagement(null);
    mgmt = management.status === "fulfilled" ? management.value : null;
    livePlayers = live.status === "fulfilled" ? (live.value.players || []) : [];
    renderConsole();

    text($("ov-updated"), "Updated " + new Date().toLocaleTimeString() + " · refreshes every 30 seconds");
  }

  // ------------------------------------------------------------ console actions
  let mgmt = null;
  let livePlayers = [];
  const AI_SPECIES = ["Boar", "Compsognathus", "Deer", "Goat", "Pterodactylus", "Seaturtle", "Rabbit", "Crab", "Chicken", "Frog", "Piranha", "Turtle"];

  function toast(message, kind) {
    const el = $("hvc-toast");
    el.textContent = message;
    el.className = "hvc-toast" + (kind ? " " + kind : "");
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, kind === "bad" ? 12000 : 8000);
  }

  function blockedReason() {
    if (!mgmt) return "Console status is unavailable. Refresh the page.";
    if (!mgmt.featureEnabled) return "Server management is switched off on the website (HV_MANAGEMENT_ENABLED).";
    if (!mgmt.connected) return "The VPS agent is offline, so actions can't be sent. Check the \"Hollow Valley Server Management Agent - Production\" task on the VPS.";
    if (!mgmt.writeGates?.render) return "Actions are switched off on the website (HV_MANAGEMENT_WRITES_ENABLED).";
    if (!mgmt.writeGates?.local) return "The VPS agent is running read-only. Turn on its write mode to use these controls.";
    if (!mgmt.consoleReady) return "The VPS agent needs updating to v0.3 before these controls work.";
    if (mgmt.snapshot?.server?.processCount !== 1) return "The game server isn't running right now.";
    return null;
  }

  function renderConsole() {
    const reason = blockedReason();
    for (const el of document.querySelectorAll("[data-console-banner]")) {
      el.hidden = !reason;
      el.textContent = reason || "";
    }
    for (const view of ["hvc-controls", "hvc-playeractions", "hvc-growthai", "hvc-aievent"]) {
      for (const b of $(view).querySelectorAll("button:not(#pa-refresh)")) {
        if (!b.dataset.slay) b.disabled = Boolean(reason);
      }
    }

    const settings = mgmt?.snapshot?.settings || {};
    text($("ga-growth-now"), "Now: " + (settings.growthMultiplier == null ? "—" : settings.growthMultiplier + "x"));
    text($("ga-density-now"), "Now: " + (settings.aiDensity ?? "—"));
    text($("ga-spawn-now"), "Now: " + (settings.spawnAi == null ? "—" : settings.spawnAi ? "on" : "off")
      + (settings.aiSpawnInterval == null ? "" : ", every " + settings.aiSpawnInterval + "s"));
    if (settings.growthMultiplier != null && !$("ga-growth").dataset.touched) $("ga-growth").value = String(settings.growthMultiplier);
    if (settings.aiDensity != null && !$("ga-density").dataset.touched) $("ga-density").value = String(settings.aiDensity);
    if (settings.aiSpawnInterval != null && !$("ga-interval").dataset.touched) $("ga-interval").value = String(settings.aiSpawnInterval);
    const classes = $("ga-classes");
    if (!classes.childElementCount) {
      for (const name of AI_SPECIES) {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = name;
        label.append(box, document.createTextNode(name));
        classes.appendChild(label);
      }
      for (const name of settings.disabledAiClasses || []) {
        const box = classes.querySelector(`input[value="${name}"]`);
        if (box) box.checked = true;
      }
    }

    const ev = mgmt?.snapshot?.eventAi || {};
    text($("ev-mod"), "EventAI: " + (mgmt?.snapshot?.eventAi ? (ev.modEnabled ? "loaded" : "not enabled in mods.txt") : "—"));
    text($("ev-wild-now"), "Now: " + (ev.wildEnabled == null ? "—" : (ev.wildEnabled ? "on" : "off")
      + (ev.wildBudget == null ? "" : ", budget " + ev.wildBudget)
      + (ev.wildFlank == null ? "" : ", flanking " + (ev.wildFlank ? "on" : "off"))));
    if (ev.wildBudget != null && !$("ev-budget").dataset.touched) $("ev-budget").value = String(ev.wildBudget);
    $("ev-last").textContent = (ev.lastAction || []).join("\n") || "—";

    const anchor = $("ev-anchor");
    const keep = anchor.value;
    anchor.textContent = "";
    if (!livePlayers.length) anchor.add(new Option("No players online", ""));
    for (const p of livePlayers) {
      anchor.add(new Option(`${p.name || p.steamId} (${p.species || "?"})`, p.steamId));
    }
    if (keep && [...anchor.options].some((o) => o.value === keep)) anchor.value = keep;

    renderJobs();
    renderPlayerActions();
  }

  function renderJobs() {
    const body = $("ctl-jobs");
    body.textContent = "";
    const jobs = (mgmt?.jobs || []).filter((j) => j.target === "console").slice(0, 15);
    if (!jobs.length) {
      const td = body.insertRow().insertCell();
      td.colSpan = 4;
      td.textContent = "No console actions yet.";
      return;
    }
    for (const j of jobs) {
      const tr = body.insertRow();
      tr.insertCell().textContent = new Date(j.createdAt).toLocaleString();
      tr.insertCell().textContent = j.label || j.action;
      const st = tr.insertCell();
      st.textContent = j.state;
      st.className = j.state === "succeeded" ? "hvc-state-ok" : j.state === "failed" || j.state === "unknown" ? "hvc-state-bad"
        : j.state === "expired" ? "hvc-state-muted" : "hvc-state-run";
      tr.insertCell().textContent = j.result || "";
    }
  }

  function renderPlayerActions() {
    const body = $("pa-rows");
    body.textContent = "";
    if (!livePlayers.length) {
      const td = body.insertRow().insertCell();
      td.colSpan = 5;
      td.textContent = "Nobody online, or the player feed is unavailable.";
      return;
    }
    const blocked = Boolean(blockedReason());
    for (const p of livePlayers) {
      const tr = body.insertRow();
      tr.insertCell().textContent = p.name || "Unknown";
      tr.insertCell().textContent = p.steamId;
      tr.insertCell().textContent = (p.species || "—") + (p.isPrime ? " · Prime" : "");
      tr.insertCell().textContent = p.growthPercent == null ? "—" : p.growthPercent + "%";
      const cell = tr.insertCell();
      const wrap = document.createElement("div");
      wrap.className = "hvc-actions";
      const mk = (label, fn, danger, agent) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "hvc-btn hvc-small" + (danger ? " hvc-danger" : "");
        b.textContent = label;
        if (!agent) b.dataset.slay = "1";
        b.disabled = agent && blocked;
        b.addEventListener("click", fn);
        wrap.appendChild(b);
      };
      mk("Message", () => {
        const message = prompt(`Private message to ${p.name || p.steamId}:`);
        if (message) runAction("direct_message", { steamId: p.steamId, message });
      }, false, true);
      mk("Kick", () => {
        const reason = prompt(`Kick ${p.name || p.steamId}? Reason shown to them:`, "Kicked by an admin");
        if (reason !== null) runAction("kick", { steamId: p.steamId, reason: reason || "Kicked by an admin" });
      }, true, true);
      mk("Slay", () => slay(p), true, false);
      mk("AI event here", () => { location.hash = "ai-event"; setTimeout(() => { $("ev-anchor").value = p.steamId; }, 50); }, false, true);
      cell.appendChild(wrap);
    }
  }

  async function slay(p) {
    const typed = prompt(`Slay ${p.name || p.steamId}'s ${p.species || "dinosaur"}? Type SLAY to confirm.`);
    if (typed !== "SLAY") { if (typed !== null) toast("Slay cancelled: confirmation didn't match.", "bad"); return; }
    try {
      const res = await fetch("/api/admin-operations/slay", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steamId: p.steamId, confirm: "SLAY" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Slay failed.");
      toast(`Slay sent for ${p.name || p.steamId}.`, "ok");
    } catch (error) {
      toast(error.message, "bad");
    }
  }

  async function runAction(action, params = {}) {
    const spec = mgmt?.consoleActions?.[action];
    let confirmation;
    if (spec?.confirm) {
      const typed = prompt(`${spec.label}: type ${spec.confirm} to confirm.`);
      if (typed === null) return;
      if (typed.trim().toUpperCase() !== spec.confirm) { toast("Cancelled: confirmation didn't match.", "bad"); return; }
      confirmation = spec.confirm;
    }
    try {
      const res = await fetch("/api/admin/server-management/console", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-HV-Owner-Action": "console-v1" },
        body: JSON.stringify({ action, params, confirmation }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "The action was refused.");
      toast(`${spec?.label || action}: sent, waiting for the VPS…`);
      watchJob(data.job);
    } catch (error) {
      toast(error.message, "bad");
    }
  }

  async function watchJob(job) {
    const label = job.label || job.action;
    for (let i = 0; i < 70; i += 1) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await fetch("/api/admin/server-management/jobs/" + encodeURIComponent(job.id), { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) continue;
        const current = (await res.json()).job;
        if (current.state === "succeeded") { toast(`${label}: ${current.result || "done"}`, "ok"); refreshOverview(); return; }
        if (["failed", "expired", "unknown"].includes(current.state)) {
          toast(`${label} ${current.state}: ${current.result || "the VPS agent didn't pick it up in time."}`, "bad");
          refreshOverview();
          return;
        }
      } catch { /* keep waiting */ }
    }
    toast(`${label}: still waiting. Check Recent console actions.`, "bad");
  }

  document.addEventListener("click", (event) => {
    const btn = event.target.closest && event.target.closest("[data-action]");
    if (btn && !btn.disabled) { event.preventDefault(); runAction(btn.dataset.action); }
    const wild = event.target.closest && event.target.closest("[data-wild]");
    if (wild && !wild.disabled) runAction("wild_ai", { mode: wild.dataset.wild });
    const flank = event.target.closest && event.target.closest("[data-flank]");
    if (flank && !flank.disabled) runAction("wild_ai", { mode: "flank", enabled: flank.dataset.flank === "true" });
  });
  for (const id of ["ga-growth", "ga-density", "ga-interval", "ev-budget"]) {
    $(id).addEventListener("input", () => { $(id).dataset.touched = "1"; });
  }
  $("ctl-announce-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const message = $("ctl-announce").value.trim();
    if (message) runAction("announce", { message }).then(() => { $("ctl-announce").value = ""; });
  });
  $("ga-growth-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("set_growth", { value: Number($("ga-growth").value) }); });
  $("ga-density-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("set_ai_density", { value: Number($("ga-density").value) }); });
  $("ga-interval-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("set_ai_spawn_interval", { seconds: Number($("ga-interval").value) }); });
  $("ga-spawn-on").addEventListener("click", () => runAction("set_ai_spawning", { enabled: true }));
  $("ga-spawn-off").addEventListener("click", () => runAction("set_ai_spawning", { enabled: false }));
  $("ga-classes-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const picked = [...$("ga-classes").querySelectorAll("input:checked")].map((b) => b.value);
    const extra = $("ga-classes-extra").value.split(",").map((x) => x.trim()).filter(Boolean);
    runAction("disable_ai_classes", { classes: [...new Set([...picked, ...extra])] });
  });
  $("ev-budget-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("wild_ai", { mode: "budget", value: Number($("ev-budget").value) }); });
  $("ev-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const anchorSteamId = $("ev-anchor").value;
    if (!anchorSteamId) { toast("Pick an online player to spawn the event near.", "bad"); return; }
    runAction("aievent_start", {
      minutes: Number($("ev-minutes").value), interval: Number($("ev-interval").value),
      perWave: Number($("ev-perwave").value), cap: Number($("ev-cap").value), anchorSteamId,
    });
  });
  $("pa-refresh").addEventListener("click", () => refreshOverview());

  setInterval(() => { if (NATIVE_VIEWS.some((v) => !$(v).hidden)) refreshOverview(); }, 30000);
  route();
  if (!byId.get(location.hash.slice(1))?.native) refreshOverview();
})();

(() => {
  "use strict";

  // ---------------------------------------------------------------- structure
  // Sections on the left, their pages in the middle column, the page on the right.
  // Native pages render here; the rest load the existing admin page in a frame,
  // so their own permission checks and actions keep working unchanged.
  const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    players: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
    growth: '<path d="M3 17 9 11l4 4 8-8M15 7h6v6"/>',
    events: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    fun: '<rect x="2" y="7" width="20" height="11" rx="4"/><path d="M7 11v3M5.5 12.5h3M15 12h.01M18 13.5h.01"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.3A8 8 0 1 1 21 12z"/>',
    site: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    money: '<path d="M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.6 7 6.5 9.2 9.6 12 10.5s5 1.9 5 4-2.2 3.5-5 3.5-5-1.1-5-3"/>',
    page: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
    action: '<path d="m9 18 6-6-6-6"/>',
    quick: '<path d="M4 6h10M4 12h7M4 18h10M17 4l3 3-3 3M17 14l3 3-3 3"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24">${ICONS[name] || ICONS.page}</svg>`;

  const SECTIONS = [
    { group: "Do it" },
    { id: "s-quick", label: "Quick actions", icon: "quick", pages: [
      { id: "quick", label: "Quick actions", view: "v-quick" },
    ] },
    { group: "Your server" },
    { id: "s-overview", label: "Overview", icon: "overview", pages: [
      { id: "overview", label: "Overview", view: "v-overview", perm: "players.view" },
    ] },
    { id: "s-server", label: "Server", icon: "server", pages: [
      { id: "controls", label: "Controls", view: "v-controls", perm: "server.save" },
      { id: "management", label: "Management", url: "/admin/server" },
      { id: "operations", label: "Operations & health", url: "/adminoperations" },
      { id: "incidents", label: "Incidents", url: "/adminincidents" },
      { id: "backups", label: "Save backups & alerts", url: "/console/backups", perm: "backups.manage" },
      { id: "all-settings", label: "All server settings", url: "/console/settings", perm: "settings.all" },
    ] },
    { id: "s-players", label: "Players", icon: "players", pages: [
      { id: "players", label: "Players", view: "v-players", perm: "players.view" },
      { id: "bans", label: "Bans & strikes", url: "/console/bans", perm: "players.view" },
      { id: "live", label: "Live players", url: "/adminlive" },
      { id: "records", label: "Records & tools", url: "/admin" },
      { id: "restore", label: "Dino restore", url: "/adminrestore" },
      { id: "support", label: "Support tickets", url: "/adminsupport" },
      { id: "reports", label: "Reports", url: "/adminreports" },
    ] },
    { group: "Gameplay" },
    { id: "s-growth", label: "Growth & AI", icon: "growth", pages: [
      { id: "growth-ai", label: "Growth & AI", view: "v-growth-ai", perm: "settings.edit" },
      { id: "growth-tools", label: "Growth test tools", url: "/adminoperations#growth-controls" },
      { id: "bodydrop", label: "Body drop", url: "/adminoperations#ops-global-bodydrop-toggle" },
      { id: "world-rules", label: "World rules & fair play", url: "/console/world", perm: "*", keep: true },
    ] },
    { id: "s-events", label: "Events", icon: "events", pages: [
      { id: "ai-event", label: "AI event", view: "v-ai-event", perm: "ai.events" },
      { id: "species-events", label: "Species coin events", url: "/adminoperations#species-events" },
      { id: "event-rewards", label: "Event rewards", url: "/events#event-admin-panel" },
      { id: "territory", label: "Territory Wars", url: "/adminterritorywars", keep: true },
    ] },
    { id: "s-fun", label: "Arcade & skins", icon: "fun", pages: [
      { id: "arcade", label: "Valley Arcade", url: "/admin/arcade" },
      { id: "skins", label: "Skins", url: "/skins" },
    ] },
    { group: "Community" },
    { id: "s-chat", label: "Chat & Discord", icon: "chat", pages: [
      { id: "chat", label: "In-game chat", url: "/adminoperations#game-chat" },
      { id: "comms", label: "Discord & HerbyBot", url: "/admincomms" },
      { id: "announcements", label: "Feature announcements", url: "/adminoperations#feature-announcements" },
    ] },
    { id: "s-site", label: "Website", icon: "site", pages: [
      { id: "updates", label: "Site updates", url: "/adminupdates" },
      { id: "roadmap", label: "Roadmap ideas", url: "/adminroadmap" },
      { id: "rules", label: "Rules", url: "/adminrules" },
      { id: "activity", label: "Activity", url: "/adminactivity" },
      { id: "streamers", label: "Streamers", url: "/console/streamers", perm: "streamers.manage" },
      { id: "community", label: "Community", url: "/console/community", perm: "chat.moderate" },
    ] },
    { id: "s-staff", label: "Staff team", icon: "players", pages: [
      { id: "staff", label: "Staff, duty & log", url: "/console/staff", perm: "*" },
    ] },
    { id: "s-money", label: "Supporters & finance", icon: "money", pages: [
      { id: "supporters", label: "Supporters", url: "/adminsupporters" },
      { id: "finance", label: "Finance", url: "/admin/finance" },
    ] },
  ];
  // The console's own tools come first. Pages that just show the website's
  // admin screens move into one "Website pages" section at the bottom, so the
  // console isn't a mirror of the site, but nothing is lost. Pages marked
  // keep stay in their own section (Goofy's choice).
  {
    const web = [];
    for (const s of SECTIONS) {
      if (!s.pages) continue;
      const framed = s.pages.filter((p) => p.url && !p.keep);
      if (!framed.length) continue;
      const solo = framed.length === 1 && framed[0].label === s.label;
      for (const p of framed) web.push({ ...p, label: solo ? p.label : `${s.label}: ${p.label}` });
      s.pages = s.pages.filter((p) => !p.url || p.keep);
    }
    for (let i = SECTIONS.length - 1; i >= 0; i -= 1) if (SECTIONS[i].pages && !SECTIONS[i].pages.length) SECTIONS.splice(i, 1);
    for (let i = SECTIONS.length - 1; i >= 0; i -= 1) {
      const next = SECTIONS[i + 1];
      if (SECTIONS[i].group && (!next || next.group)) SECTIONS.splice(i, 1);
    }
    SECTIONS.push({ group: "On the website" }, { id: "s-web", label: "Website pages", icon: "site", pages: web });
  }
  const PAGES = new Map();
  for (const s of SECTIONS) for (const p of s.pages || []) PAGES.set(p.id, { ...p, section: s });
  // Staff (#37) see only pages their role allows; pages without a perm stay owner-only.
  let me = { owner: true, permissions: [] };
  const mayOpen = (p) => me.owner || p.perm === "*" || (p.perm && me.permissions.includes(p.perm));
  const NATIVE = [...PAGES.values()].filter((p) => p.view).map((p) => p.view);

  const $ = (id) => document.getElementById(id);
  const text = (el, v) => { if (el) el.textContent = v == null || v === "" ? "–" : String(v); };
  const el = (tag, cls, content) => { const e = document.createElement(tag); if (cls) e.className = cls; if (content != null) e.textContent = content; return e; };
  const shell = document.querySelector(".shell");
  const frame = $("frame");

  if (/HollowValleyConsole/.test(navigator.userAgent)) document.documentElement.classList.add("in-app");

  // ---------------------------------------------------------------- navigation
  const nav = $("nav");
  function buildNav() {
  nav.textContent = "";
  for (const s of SECTIONS) {
    if (s.group) { nav.appendChild(el("div", "nav-group", s.group)); continue; }
    if (!s.pages.length) continue;
    const b = el("button", "nav-link");
    b.type = "button";
    b.dataset.section = s.id;
    b.title = s.label;
    b.innerHTML = svg(s.icon) + `<span></span><em>${s.pages.length > 1 ? s.pages.length : ""}</em>`;
    b.querySelector("span").textContent = s.label;
    b.addEventListener("click", () => { location.hash = s.pages[0].id; });
    nav.appendChild(b);
  }
  }
  buildNav();
  // Ask who is signed in; for staff, drop pages they can't use and rebuild.
  // The first status refresh waits for this, so staff never hit the owner-only
  // route (which answers 404) before their role is known.
  const whoReady = fetch("/api/console/me", { credentials: "same-origin", cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((who) => {
      if (!who || who.owner) return;
      me = who;
      for (const s of SECTIONS) if (s.pages) s.pages = s.pages.filter(mayOpen);
      for (const [id, p] of [...PAGES]) if (!mayOpen(p)) PAGES.delete(id);
      for (let i = SECTIONS.length - 1; i >= 0; i -= 1) {
        const next = SECTIONS[i + 1];
        if (SECTIONS[i].group && (!next || next.group)) SECTIONS.splice(i, 1);
      }
      document.querySelector(".avatar")?.setAttribute("title", "Staff: " + who.role);
      buildNav();
      current = null;
      route();
    })
    .catch(() => {});

  let current = null;
  function renderSubnav() {
    const s = current.section;
    const q = $("subnav-filter").value.trim().toLowerCase();
    text($("subnav-title"), s.label);
    text($("subnav-count"), s.pages.length + (s.pages.length === 1 ? " page" : " pages"));
    const list = $("subnav-list");
    list.textContent = "";
    const shown = s.pages.filter((p) => !q || p.label.toLowerCase().includes(q));
    for (const p of shown) {
      const li = el("li");
      const a = el("a");
      a.href = "#" + p.id;
      if (p.id === current.id) a.className = "active";
      a.append(el("span", null, p.label), el("small", null, p.view ? "Live" : "Page"));
      li.appendChild(a);
      list.appendChild(li);
    }
    if (!shown.length) list.appendChild(el("li", "none", "No matching pages"));
  }

  function show(id) {
    const page = PAGES.get(id) || PAGES.get("overview") || PAGES.values().next().value;
    const changedSection = !current || current.section !== page.section;
    current = page;
    if (changedSection) $("subnav-filter").value = "";
    for (const b of nav.querySelectorAll(".nav-link")) b.classList.toggle("active", b.dataset.section === page.section.id);
    renderSubnav();
    text($("top-page"), page.label);
    document.title = page.label + " | Hollow Valley Console";
    for (const v of NATIVE) $(v).hidden = v !== page.view;
    $("v-frame").hidden = Boolean(page.view);
    if (page.view) {
      refresh();
    } else if (frame.dataset.src !== page.url) {
      const samePage = (frame.dataset.src || "").split("#")[0] === page.url.split("#")[0];
      frame.dataset.src = page.url;
      if (samePage && frame.contentWindow) {
        try { frame.contentWindow.location.hash = page.url.split("#")[1] || ""; } catch { /* ignore */ }
        scrollFrameToHash();
      } else {
        $("frame-loading").hidden = false;
        frame.src = page.url;
      }
    }
    $("content").scrollTop = 0;
    shell.classList.remove("open");
    $("menu-btn").setAttribute("aria-expanded", "false");
  }
  const route = () => show(location.hash.replace(/^#/, "") || (PAGES.has("quick") ? "quick" : "overview"));
  window.addEventListener("hashchange", route);
  $("subnav-filter").addEventListener("input", renderSubnav);
  $("subnav-filter").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const a = $("subnav-list").querySelector("a"); if (a) location.hash = a.getAttribute("href").slice(1); }
  });
  $("menu-btn").addEventListener("click", () => {
    const open = shell.classList.toggle("open");
    $("menu-btn").setAttribute("aria-expanded", String(open));
  });
  $("refresh-btn").addEventListener("click", () => {
    if (current?.view) refresh(true);
    else { $("frame-loading").hidden = false; try { frame.contentWindow.location.reload(); } catch { frame.src = frame.dataset.src; } }
  });

  // ---------------------------------------------------------------- framed pages
  // Dress the existing admin pages in the console's look. console-embed.css
  // covers the shared styles; recolour() then neutralises any green-tinted
  // surface, line or text the older page-specific styles still paint.
  function parseRgb(value) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(value || "");
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] } : null;
  }
  // Green or teal tint: green clearly above red, and the colour isn't grey.
  const tinted = (c) => c.g - c.r > 10 && c.g >= c.b - 6 && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) > 14;
  const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const rgba = (r, g, b, a) => a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`;
  function neutralSurface(c) {
    // Map dark green panels onto the console's grey card scale by brightness.
    const l = lum(c);
    const v = l < 14 ? 10 : l < 22 ? 18 : l < 32 ? 23 : l < 48 ? 30 : Math.min(60, Math.round(l * 0.7));
    return rgba(v, v + 2, v + 6, c.a);
  }
  function recolour(root) {
    const win = root.ownerDocument ? root.ownerDocument.defaultView : root.defaultView;
    const nodes = root.querySelectorAll ? root.querySelectorAll("body *") : [];
    for (const node of nodes) {
      if (node.dataset && node.dataset.hvc === "1") continue;
      // Controls keep their own state styles; console-embed.css themes them.
      if (/^(BUTTON|INPUT|SELECT|TEXTAREA|OPTION|SVG|PATH|SCRIPT|STYLE)$/i.test(node.tagName)) continue;
      const cs = win.getComputedStyle(node);
      const bg = parseRgb(cs.backgroundColor);
      if (bg && bg.a > 0.02 && tinted(bg)) {
        const sat = Math.max(bg.r, bg.g, bg.b) - Math.min(bg.r, bg.g, bg.b);
        if (lum(bg) > 120 && sat > 80) node.style.setProperty("background-color", "rgb(61, 220, 132)", "important");
        else if (lum(bg) < 90) node.style.setProperty("background-color", neutralSurface(bg), "important");
      }
      const img = cs.backgroundImage;
      if (img && img !== "none" && (/gradient/.test(img) || /hollow-valley-(banner|home-art)/.test(img)) && !/url\(/.test(img.replace(/url\([^)]*hollow-valley-[^)]*\)/g, "")) ) {
        node.style.setProperty("background-image", "none", "important");
        if (!bg || bg.a < 0.05) node.style.setProperty("background-color", "rgb(18, 20, 24)", "important");
      }
      const bc = parseRgb(cs.borderTopColor);
      if (bc && bc.a > 0.02 && tinted(bc) && parseFloat(cs.borderTopWidth) > 0) {
        node.style.setProperty("border-color", lum(bc) > 150 && bc.a > 0.6 ? "rgb(31, 107, 67)" : "rgb(42, 46, 54)", "important");
      }
      const fg = parseRgb(cs.color);
      if (fg && tinted(fg)) {
        const sat = Math.max(fg.r, fg.g, fg.b) - Math.min(fg.r, fg.g, fg.b);
        if (sat < 70) {
          const v = Math.round(lum(fg));
          node.style.setProperty("color", rgba(Math.max(0, v - 4), v, Math.min(255, v + 8), fg.a), "important");
        } else if (lum(fg) > 120) {
          node.style.setProperty("color", "rgb(61, 220, 132)", "important");
        }
      }
      if (cs.boxShadow !== "none") {
        const sh = parseRgb(cs.boxShadow);
        if (sh && tinted(sh)) node.style.setProperty("box-shadow", "none", "important");
      }
      // Some older pages use 8-10px text; keep everything readable.
      const size = parseFloat(cs.fontSize);
      if (size && size < 11.5 && node.childElementCount === 0 && (node.textContent || "").trim()) {
        node.style.setProperty("font-size", cs.textTransform === "uppercase" ? "11px" : "12px", "important");
      }
      if (node.dataset) node.dataset.hvc = "1";
    }
  }
  function themeFrame(doc) {
    if (doc.getElementById("hvc-embed-style")) return;
    doc.documentElement.classList.add("hv-console");
    const link = doc.createElement("link");
    link.id = "hvc-embed-style";
    link.rel = "stylesheet";
    link.href = "/assets/console-embed.css?v=1";
    const run = () => { try { recolour(doc); } catch { /* keep the page usable */ } };
    link.addEventListener("load", run);
    doc.head.appendChild(link);
    // Pages fill in panels after their data loads: recolour what they add.
    let pending = null;
    new doc.defaultView.MutationObserver(() => {
      clearTimeout(pending);
      pending = setTimeout(run, 120);
    }).observe(doc.body, { childList: true, subtree: true });
    doc.addEventListener("click", (event) => {
      const a = event.target.closest && event.target.closest("a[href]");
      if (!a || a.target) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) { a.target = "_blank"; a.rel = "noopener"; }
    });
    doc.addEventListener("keydown", paletteShortcut);
  }
  frame.addEventListener("load", () => {
    try {
      const doc = frame.contentDocument;
      if (doc && /json/.test(doc.contentType || "")) {
        // A switched-off feature answers with JSON: show a plain notice instead.
        let msg = "";
        try { msg = JSON.parse(doc.body.innerText).error || ""; } catch { /* ignore */ }
        doc.open();
        doc.write("<!doctype html><title>Unavailable</title>");
        doc.close();
        doc.documentElement.classList.add("hv-console");
        const st = doc.createElement("link"); st.rel = "stylesheet"; st.href = "/assets/console-embed.css?v=1"; doc.head.appendChild(st);
        const main = doc.createElement("main");
        const h = doc.createElement("h1"); h.textContent = (current && current.label) || "Unavailable";
        const p = doc.createElement("p"); p.textContent = (msg ? msg.replace(/\.$/, "") + "." : "This page isn't available right now.") + " It shows here once the feature is switched on.";
        p.style.cssText = "color:#8b919c;font:14px Inter,'Segoe UI',system-ui,sans-serif";
        main.append(h, p);
        doc.body.appendChild(main);
      } else if (doc && doc.head) themeFrame(doc);
    } catch { /* not our page: leave it */ }
    setTimeout(() => { $("frame-loading").hidden = true; }, 120);
    scrollFrameToHash();
  });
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
        const target = win.document.getElementById(decodeURIComponent(hash));
        if (target && target.getClientRects().length) { target.scrollIntoView({ block: "start" }); clearInterval(scrollTimer); }
      } catch { clearInterval(scrollTimer); }
      if (tries > 40) clearInterval(scrollTimer);
    }, 150);
  }

  // ---------------------------------------------------------------- toasts + modal
  function toast(message, kind) {
    const t = el("div", "toast" + (kind ? " " + kind : ""));
    t.append(el("i"), el("span", null, message));
    $("toasts").appendChild(t);
    setTimeout(() => t.remove(), kind === "bad" ? 12000 : 7000);
    while ($("toasts").childElementCount > 4) $("toasts").firstChild.remove();
  }

  // Electron has no window.prompt, so every confirmation uses this dialog.
  let modalDone = null;
  function ask({ title, body, input = false, placeholder = "", value = "", match = null, ok = "Confirm", danger = false }) {
    return new Promise((resolve) => {
      if (modalDone) modalDone(null);
      text($("modal-title"), title);
      const b = $("modal-body");
      b.textContent = "";
      if (body) b.append(body);
      if (match) { b.append(" Type "); b.append(el("b", null, match)); b.append(" to confirm."); }
      const inp = $("modal-input");
      inp.hidden = !(input || match);
      inp.value = value;
      inp.placeholder = match || placeholder;
      inp.maxLength = 200;
      const okBtn = $("modal-ok");
      okBtn.textContent = ok;
      okBtn.className = "btn " + (danger ? "danger" : "primary");
      const check = () => { okBtn.disabled = Boolean(match) && inp.value.trim().toUpperCase() !== match; };
      inp.oninput = check;
      check();
      $("modal").hidden = false;
      setTimeout(() => (inp.hidden ? okBtn : inp).focus(), 20);
      modalDone = (result) => { $("modal").hidden = true; modalDone = null; resolve(result); };
    });
  }
  $("modal-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if ($("modal-ok").disabled || !modalDone) return;
    modalDone($("modal-input").hidden ? true : $("modal-input").value.trim());
  });
  $("modal-cancel").addEventListener("click", () => modalDone && modalDone(null));
  $("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal") && modalDone) modalDone(null); });

  // ---------------------------------------------------------------- Ctrl+K palette
  const ACTIONS = [
    { label: "Coin boost for every dinosaur", hint: "Quick action", run: () => { location.hash = "quick"; setTimeout(() => openTask("coins"), 60); } },
    { label: "Send an announcement (Discord + in game)", hint: "Quick action", run: () => { location.hash = "quick"; setTimeout(() => openTask("announce"), 60); } },
    { label: "Save world", hint: "Action", run: () => runAction("save") },
    { label: "Restart with warnings", hint: "Action", run: () => runAction("restart") },
    { label: "Restart now (server empty)", hint: "Action", run: () => runAction("restart_now") },
    { label: "Wipe corpses", hint: "Action", run: () => runAction("wipe_corpses") },
    { label: "Message everyone in game", hint: "Action", run: () => announcePrompt() },
    { label: "Start AI event", hint: "Action", run: () => { location.hash = "ai-event"; setTimeout(() => $("ev-minutes").focus(), 60); } },
    { label: "Stop AI event", hint: "Action", run: () => runAction("aievent_stop") },
    { label: "Spawn AI at a saved point", hint: "Action", run: () => { location.hash = "ai-event"; setTimeout(() => $("sp-species").focus(), 60); } },
    { label: "Change growth rate", hint: "Action", run: () => { location.hash = "growth-ai"; } },
    { label: "Change AI density", hint: "Action", run: () => { location.hash = "growth-ai"; } },
  ];
  let paletteItems = [];
  let paletteIndex = 0;
  function openPalette() {
    $("palette").hidden = false;
    $("palette-input").value = "";
    renderPalette();
    $("palette-input").focus();
  }
  const closePalette = () => { $("palette").hidden = true; };
  function renderPalette() {
    const q = $("palette-input").value.trim().toLowerCase();
    const pages = [...PAGES.values()].map((p) => ({ label: p.label, hint: p.section.label, icon: p.section.icon, run: () => { location.hash = p.id; } }));
    const players = livePlayers.map((p) => ({ label: p.name || p.steamId, hint: "Player · " + (p.species || "online"), icon: "players",
      run: () => { location.hash = "players"; setTimeout(() => pickPlayer(p.steamId), 60); } }));
    const all = [...pages, ...ACTIONS.map((a) => ({ ...a, icon: "action" })), ...players];
    const rank = (i) => (i.label.toLowerCase().startsWith(q) ? 0 : i.label.toLowerCase().split(/\W+/).some((w) => w.startsWith(q)) ? 1 : 2);
    paletteItems = (q ? all.filter((i) => (i.label + " " + i.hint).toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b)) : all).slice(0, 40);
    paletteIndex = 0;
    drawPalette();
  }
  function drawPalette() {
    const list = $("palette-list");
    list.textContent = "";
    paletteItems.forEach((item, i) => {
      const li = el("li", i === paletteIndex ? "on" : "");
      li.innerHTML = svg(item.icon);
      li.append(el("span", null, item.label), el("small", null, item.hint));
      li.addEventListener("mouseenter", () => { paletteIndex = i; for (const n of list.children) n.classList.remove("on"); li.classList.add("on"); });
      li.addEventListener("click", () => { closePalette(); item.run(); });
      list.appendChild(li);
    });
    if (!paletteItems.length) list.appendChild(el("li", "none", "Nothing matches"));
    const on = list.querySelector(".on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }
  $("palette-input").addEventListener("input", renderPalette);
  $("palette-input").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); paletteIndex = Math.min(paletteIndex + 1, paletteItems.length - 1); drawPalette(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); paletteIndex = Math.max(paletteIndex - 1, 0); drawPalette(); }
    else if (e.key === "Enter") { e.preventDefault(); const item = paletteItems[paletteIndex]; if (item) { closePalette(); item.run(); } }
  });
  $("palette").addEventListener("mousedown", (e) => { if (e.target === $("palette")) closePalette(); });
  $("search-open").addEventListener("click", openPalette);
  function paletteShortcut(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("palette").hidden ? openPalette() : closePalette(); return; }
    if (e.key === "Escape") { if (!$("palette").hidden) closePalette(); else if (modalDone) modalDone(null); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "") || (e.target && e.target.isContentEditable);
    if (e.key === "/" && !typing && e.currentTarget === document) { e.preventDefault(); $("subnav-filter").focus(); }
  }
  document.addEventListener("keydown", paletteShortcut);

  // ---------------------------------------------------------------- data
  let mgmt = null;
  let live = null;
  let livePlayers = [];
  let selected = null;
  const AI_SPECIES = ["Boar", "Compsognathus", "Deer", "Goat", "Pterodactylus", "Seaturtle", "Rabbit", "Crab", "Chicken", "Frog", "Piranha", "Turtle"];
  const GROWTH_STEPS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

  async function getJson(url) {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error(url + " " + res.status);
    return res.json();
  }
  function since(iso) {
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms) || ms < 0) return null;
    const m = Math.floor(ms / 60000);
    const h = Math.floor(m / 60);
    const d = Math.floor(h / 24);
    return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
  }
  const setDot = (id, state) => { const d = $(id); if (d) d.className = "dot" + (state ? " " + state : ""); };

  let loading = false;
  let mgmtSignedOut = false;
  async function refresh(manual) {
    if (loading) return;
    loading = true;
    $("refresh-btn").classList.add("spin");
    await whoReady;
    const [l, m] = await Promise.allSettled([getJson("/api/admin-operations/live-players"), getJson(me.owner ? "/api/admin/server-management" : "/api/console/overview")]);
    loading = false;
    $("refresh-btn").classList.remove("spin");
    live = l.status === "fulfilled" ? l.value : null;
    mgmt = m.status === "fulfilled" ? m.value : null;
    // Owner-only routes answer 404 to anyone else, including an expired owner sign-in.
    mgmtSignedOut = m.status === "rejected" && / 40[134]$/.test(String(m.reason?.message || ""));
    livePlayers = Array.isArray(live?.players) ? live.players : [];
    render();
    if (manual) toast("Refreshed.");
  }

  function gameState() {
    if (live) return { online: Boolean(live.server?.online), source: "feed" };
    const count = mgmt?.connected ? mgmt.snapshot?.server?.processCount : null;
    return Number.isInteger(count) ? { online: count === 1, source: "agent" } : { online: null, source: null };
  }

  function blockedReason() {
    if (!mgmt && mgmtSignedOut) return me.owner ? "Your owner sign-in has expired or this is not the owner Steam account. Sign in again to use these controls." : "Your staff role can't see server status.";
    if (!mgmt) return "Console status is unavailable. Press refresh.";
    if (!mgmt.featureEnabled) return "Server management is switched off on the website (HV_MANAGEMENT_ENABLED).";
    if (!mgmt.connected) return "The VPS agent is offline, so actions can't be sent. Check the \"Hollow Valley Server Management Agent - Production\" task on the VPS.";
    if (!mgmt.writeGates?.render) return "Actions are switched off on the website (HV_MANAGEMENT_WRITES_ENABLED).";
    if (!mgmt.writeGates?.local) return "The VPS agent is running read-only. Turn on its write mode to use these controls.";
    if (!mgmt.consoleReady) return "The VPS agent needs updating to v0.3 before these controls work.";
    if (mgmt.snapshot?.server?.processCount !== 1) return "The game server isn't running right now.";
    return null;
  }

  function render() {
    const settings = mgmt?.snapshot?.settings || {};
    const game = gameState();
    const count = livePlayers.length;
    const max = live?.server?.maxPlayers ?? settings.maxPlayers ?? null;

    // top bar
    text($("server-name"), settings.serverName || "Hollow Valley");
    text($("ov-name"), settings.serverName || "Hollow Valley");
    text($("count-pill-n"), live ? count + (max ? " / " + max : "") : game.online ? "Online" : game.online === false ? "Offline" : "–");
    $("count-pill").className = "count-pill" + (game.online ? " ok" : game.online === false ? " bad" : "");

    // status cards
    setDot("ov-game-dot", game.online ? "ok" : game.online === false ? "bad" : "warn");
    text($("ov-game"), game.online ? "Game online" : game.online === false ? "Game offline" : "Game unknown");
    text($("ov-game-sub"), live?.server?.checkedAt
      ? "Checked " + new Date(live.server.checkedAt).toLocaleTimeString() + (live.server.delayed ? " · delayed" : "")
      : game.source === "agent" ? "From the VPS agent · player feed down" : "Player feed unavailable");
    if (mgmt?.connected) {
      setDot("ov-agent-dot", mgmt.consoleReady ? "ok" : "warn");
      text($("ov-agent"), "VPS agent connected");
      text($("ov-agent-sub"), `Heartbeat ${mgmt.ageSeconds ?? "?"}s ago · ${mgmt.consoleReady ? "controls on" : "read-only"}${mgmt.snapshot?.agentVersion ? " · v" + mgmt.snapshot.agentVersion.replace(/^v/, "") : ""}`);
    } else {
      setDot("ov-agent-dot", "bad");
      text($("ov-agent"), mgmt?.featureEnabled === false ? "VPS agent disabled" : "VPS agent offline");
      text($("ov-agent-sub"), mgmt?.receivedAt ? "Last heartbeat " + new Date(mgmt.receivedAt).toLocaleString() : "No heartbeat received");
    }

    // stat strips
    const started = mgmt?.snapshot?.server?.startedAt;
    text($("ov-uptime"), started ? since(started) : null);
    text($("ov-growth"), settings.growthMultiplier == null ? null : settings.growthMultiplier + "x");
    text($("ov-max"), max);
    text($("ov-now"), live ? count : null);
    text($("ov-prime"), live ? livePlayers.filter((p) => p.isPrime).length : null);
    text($("ov-linked"), live?.accounts?.available ? livePlayers.filter((p) => p.account?.discord).length : null);
    text($("ov-density"), settings.aiDensity);
    text($("ov-spawning"), settings.spawnAi == null ? null : settings.spawnAi ? "On" : "Off");
    const ev = mgmt?.snapshot?.eventAi || {};
    text($("ov-packs"), ev.wildEnabled == null ? null : ev.wildEnabled ? "On" : "Off");

    renderTerminal();
    renderOverviewPlayers();
    renderTasks();
    renderJobs();
    renderPlayers();
    renderGrowthAi(settings);
    renderEvent(ev);

    const reason = blockedReason();
    for (const b of document.querySelectorAll("[data-banner]")) { b.hidden = !reason; b.textContent = reason || ""; }
    for (const view of NATIVE) {
      for (const b of $(view).querySelectorAll("button[data-action], .ctl[data-action], #v-growth-ai button, #v-ai-event button, #pa-kick, #pa-event, form button[type=submit]")) {
        if (b.closest("#pa-tabs, #pa-who, .seg#pa-online, #v-quick") || b.id === "pa-slay") continue;
        b.disabled = Boolean(reason);
      }
    }
    // Restart now only works on an empty server: say why when it can't.
    const online = live ? livePlayers.length : null;
    const agentHas = /^v0\.(?:[4-9]|\d{2,})/.test(mgmt?.snapshot?.agentVersion || "") || /^v[1-9]/.test(mgmt?.snapshot?.agentVersion || "");
    const emptyNote = !agentHas ? "Needs the v0.4 VPS agent" : online == null ? "VPS checks nobody is on" : online > 0 ? `${online} online: use Restart` : "Nobody on: ready";
    for (const n of document.querySelectorAll("[data-empty-note]")) n.textContent = emptyNote;
    for (const c of document.querySelectorAll("[data-empty-chip]")) {
      c.textContent = online > 0 ? `${online} online` : online === 0 ? "Server empty" : "Server must be empty";
      c.className = "chip" + (online > 0 ? " red" : online === 0 ? " ok" : "");
    }
    for (const b of document.querySelectorAll("[data-empty-only]")) {
      if (!reason && (!agentHas || online > 0)) b.disabled = true;
      b.title = online > 0 ? "Players are online. Use Restart with warnings." : !agentHas ? "Update the VPS agent to v0.4 first." : "";
    }
    updatePicked();
  }

  function renderTerminal() {
    const term = $("ov-term");
    const logs = mgmt?.snapshot?.logs || {};
    const lines = [...(logs.console || []), ...(logs.restart || [])].slice(-14);
    const jobs = (mgmt?.jobs || []).filter((j) => j.target === "console").slice(0, 6).reverse();
    term.textContent = "";
    for (const j of jobs) {
      const span = el("span", j.state === "succeeded" ? "t-ok" : ["failed", "unknown"].includes(j.state) ? "t-bad" : "t-dim");
      span.textContent = `[${new Date(j.createdAt).toLocaleTimeString()}] ${j.label || j.action}: ${j.state}${j.result ? " · " + j.result : ""}\n`;
      term.appendChild(span);
    }
    for (const line of lines) term.appendChild(document.createTextNode(line + "\n"));
    if (!term.childNodes.length) term.textContent = mgmt?.connected ? "No console activity yet." : "Waiting for the VPS agent…";
    term.scrollTop = term.scrollHeight;
  }

  function playerCell(p) {
    const d = el("div", "pname");
    d.append(el("i"), el("span", null, p.name || p.steamId || "Unknown"));
    return d;
  }
  function speciesText(td, p) {
    td.textContent = p.species || "–";
    if (p.isPrime) td.appendChild(el("span", "tag", "Prime"));
  }
  function emptyRow(body, cols, msg) {
    const td = body.insertRow().insertCell();
    td.colSpan = cols;
    td.className = "empty";
    td.textContent = msg;
  }

  function renderOverviewPlayers() {
    const body = $("ov-players");
    body.textContent = "";
    if (!livePlayers.length) return emptyRow(body, 4, live ? "Nobody online right now." : "Player feed unavailable.");
    for (const p of livePlayers.slice(0, 12)) {
      const tr = body.insertRow();
      tr.insertCell().appendChild(playerCell(p));
      speciesText(tr.insertCell(), p);
      tr.insertCell().textContent = p.growthPercent == null ? "–" : p.growthPercent + "%";
      tr.insertCell().textContent = p.session?.trackedMinutes == null ? "–" : p.session.trackedMinutes + " min";
    }
  }

  function renderTasks() {
    const list = $("ov-tasks");
    list.textContent = "";
    const tasks = mgmt?.snapshot?.tasks || {};
    const names = mgmt?.taskNames || {};
    const keys = Object.keys(names);
    if (!keys.length) { list.appendChild(el("li", "empty", "No task data yet.")); return; }
    for (const key of keys) {
      const li = el("li");
      const value = tasks[key] || "Unknown";
      const dot = el("i", "dot " + (value === "Running" || value === "Ready" ? "ok" : value === "Missing" ? "bad" : ""));
      const state = el("b", value === "Running" || value === "Ready" ? "st-ok" : value === "Missing" ? "st-bad" : "st-muted", value);
      li.append(dot, el("span", null, names[key]), state);
      list.appendChild(li);
    }
  }

  function renderJobs() {
    const body = $("ctl-jobs");
    body.textContent = "";
    const jobs = (mgmt?.jobs || []).filter((j) => j.target === "console").slice(0, 15);
    if (!jobs.length) return emptyRow(body, 4, "No console actions yet.");
    for (const j of jobs) {
      const tr = body.insertRow();
      tr.insertCell().textContent = new Date(j.createdAt).toLocaleString();
      tr.insertCell().textContent = j.label || j.action;
      const st = tr.insertCell();
      st.textContent = j.state;
      st.className = j.state === "succeeded" ? "st-ok" : ["failed", "unknown"].includes(j.state) ? "st-bad" : j.state === "expired" ? "st-muted" : "st-run";
      const r = tr.insertCell();
      r.className = "wrap";
      r.textContent = j.result || "";
    }
  }

  // ---------------------------------------------------------------- players page
  let who = "one";
  function renderPlayers() {
    text($("pa-count"), livePlayers.length);
    const q = $("pa-filter").value.trim().toLowerCase();
    const body = $("pa-rows");
    body.textContent = "";
    if (selected && !livePlayers.some((p) => p.steamId === selected)) selected = null;
    const rows = livePlayers.filter((p) => !q || [p.name, p.steamId, p.species].some((v) => String(v || "").toLowerCase().includes(q)));
    if (!rows.length) return emptyRow(body, 5, livePlayers.length ? "No players match." : live ? "Nobody online right now." : "Player feed unavailable.");
    for (const p of rows) {
      const tr = body.insertRow();
      tr.dataset.steam = p.steamId;
      if (p.steamId === selected) tr.className = "sel";
      tr.insertCell().appendChild(playerCell(p));
      const sid = tr.insertCell(); sid.className = "mono"; sid.textContent = p.steamId;
      speciesText(tr.insertCell(), p);
      tr.insertCell().textContent = p.growthPercent == null ? "–" : p.growthPercent + "%";
      tr.insertCell().textContent = p.session?.trackedMinutes == null ? "–" : p.session.trackedMinutes + " min";
    }
  }
  function pickPlayer(steamId) {
    selected = selected === steamId ? null : steamId;
    who = "one";
    for (const b of $("pa-who").querySelectorAll("button")) b.classList.toggle("on", b.dataset.who === "one");
    renderPlayers();
    updatePicked();
  }
  const selectedPlayer = () => livePlayers.find((p) => p.steamId === selected) || null;
  function updatePicked() {
    const p = selectedPlayer();
    const out = $("pa-picked");
    out.textContent = "";
    if (who === "all") out.append("Everyone online (" + livePlayers.length + ")");
    else if (p) { out.append("Selected: "); out.append(el("b", null, p.name || p.steamId)); }
    else out.append("Pick a player in the list above");
    const allMode = who === "all";
    const tab = $("pa-tabs").querySelector(".on")?.dataset.tab;
    $("pa-msg").placeholder = allMode ? "Message everyone in game" : "Private message to the selected player";
    $("pa-kick").hidden = allMode; $("pa-slay").hidden = allMode;
    $("pa-event").textContent = allMode ? "Pick one player to anchor the event" : "Start an AI event near this player";

  }
  $("pa-rows").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-steam]"); if (tr) pickPlayer(tr.dataset.steam); });
  $("pa-filter").addEventListener("input", renderPlayers);
  $("pa-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    for (const x of $("pa-tabs").children) x.classList.toggle("on", x === b);
    for (const body of document.querySelectorAll("#v-players .tab-body")) body.hidden = body.dataset.body !== b.dataset.tab;
    updatePicked();
  });
  $("pa-who").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-who]");
    if (!b) return;
    who = b.dataset.who;
    for (const x of $("pa-who").children) x.classList.toggle("on", x === b);
    updatePicked();
  });
  const needPlayer = () => { const p = selectedPlayer(); if (!p) toast("Pick a player in the list first.", "bad"); return p; };
  $("pa-msg-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = $("pa-msg").value.trim();
    if (!message) return;
    if (who === "all") { if (await runAction("announce", { message })) $("pa-msg").value = ""; return; }
    const p = needPlayer();
    if (p && await runAction("direct_message", { steamId: p.steamId, message })) $("pa-msg").value = "";
  });
  $("pa-kick").addEventListener("click", async () => {
    const p = needPlayer();
    if (!p) return;
    const reason = await ask({ title: `Kick ${p.name || p.steamId}?`, body: "They can rejoin straight away. This reason is shown to them.", input: true, value: "Kicked by an admin", ok: "Kick", danger: true });
    if (reason === null) return;
    runAction("kick", { steamId: p.steamId, reason: reason || "Kicked by an admin" }, { confirmed: true });
  });
  $("pa-slay").addEventListener("click", () => { const p = needPlayer(); if (p) slay(p); });
  $("pa-event").addEventListener("click", () => {
    const p = who === "one" ? needPlayer() : null;
    if (who === "all") { toast("An AI event spawns near one player. Pick one first.", "bad"); return; }
    if (!p) return;
    location.hash = "ai-event";
    setTimeout(() => { $("ev-anchor").value = p.steamId; $("ev-minutes").focus(); }, 60);
  });

  async function slay(p) {
    const ok = await ask({ title: `Slay ${p.name || p.steamId}?`, body: `Kills their ${p.species || "dinosaur"} right away.`, match: "SLAY", ok: "Slay", danger: true });
    if (!ok) return;
    try {
      const res = await fetch("/api/admin-operations/slay", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steamId: p.steamId, confirm: "SLAY" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Slay failed.");
      toast(`Slay sent for ${p.name || p.steamId}.`, "ok");
    } catch (error) { toast(error.message, "bad"); }
  }

  // ---------------------------------------------------------------- growth & AI
  let growthPick = null;
  function renderGrowthAi(settings) {
    const seg = $("ga-growth-seg");
    if (!seg.childElementCount) {
      for (const v of GROWTH_STEPS) {
        const b = el("button", null, v + "x");
        b.type = "button";
        b.dataset.value = String(v);
        b.addEventListener("click", () => { growthPick = v; paintGrowth(settings.growthMultiplier); });
        seg.appendChild(b);
      }
    }
    paintGrowth(settings.growthMultiplier);
    text($("ga-growth-now"), "Now " + (settings.growthMultiplier == null ? "–" : settings.growthMultiplier + "x"));
    text($("ga-density-now"), "Now " + (settings.aiDensity ?? "–"));
    text($("ga-spawn-now"), "Now " + (settings.spawnAi == null ? "–" : settings.spawnAi ? "on" : "off") + (settings.aiSpawnInterval == null ? "" : ", every " + settings.aiSpawnInterval + "s"));
    $("ga-spawn-on").classList.toggle("on", settings.spawnAi === true);
    $("ga-spawn-off").classList.toggle("on", settings.spawnAi === false);
    if (settings.aiDensity != null && !$("ga-density").dataset.touched) { $("ga-density").value = String(Math.min(2, settings.aiDensity)); paintDensity(); }
    if (settings.aiSpawnInterval != null && !$("ga-interval").dataset.touched) $("ga-interval").value = String(settings.aiSpawnInterval);
    const classes = $("ga-classes");
    if (!classes.childElementCount) {
      const blocked = new Set(settings.disabledAiClasses || []);
      for (const name of AI_SPECIES) {
        const b = el("button", "pill-btn" + (blocked.has(name) ? " on" : ""), name);
        b.type = "button";
        b.dataset.species = name;
        b.setAttribute("aria-pressed", String(blocked.has(name)));
        b.addEventListener("click", () => { const on = b.classList.toggle("on"); b.setAttribute("aria-pressed", String(on)); });
        classes.appendChild(b);
      }
    }
  }
  function paintGrowth(now) {
    const pick = growthPick ?? now;
    for (const b of $("ga-growth-seg").children) {
      const v = Number(b.dataset.value);
      b.classList.toggle("on", v === pick);
      b.classList.toggle("live", v === now);
    }
  }
  const paintDensity = () => { $("ga-density-out").textContent = Number($("ga-density").value).toFixed(1); };
  $("ga-density").addEventListener("input", () => { $("ga-density").dataset.touched = "1"; paintDensity(); });
  $("ga-interval").addEventListener("input", () => { $("ga-interval").dataset.touched = "1"; });
  $("ga-growth-apply").addEventListener("click", () => {
    const value = growthPick ?? mgmt?.snapshot?.settings?.growthMultiplier;
    if (value == null) { toast("Pick a growth rate first.", "bad"); return; }
    runAction("set_growth", { value });
  });
  $("ga-density-apply").addEventListener("click", () => runAction("set_ai_density", { value: Number($("ga-density").value) }));
  $("ga-spawn-on").addEventListener("click", () => runAction("set_ai_spawning", { enabled: true }));
  $("ga-spawn-off").addEventListener("click", () => runAction("set_ai_spawning", { enabled: false }));
  $("ga-interval-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("set_ai_spawn_interval", { seconds: Number($("ga-interval").value) }); });
  $("ga-classes-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const picked = [...$("ga-classes").querySelectorAll(".pill-btn.on")].map((b) => b.dataset.species);
    const extra = $("ga-classes-extra").value.split(",").map((x) => x.trim()).filter(Boolean);
    runAction("disable_ai_classes", { classes: [...new Set([...picked, ...extra])] });
  });

  // ---------------------------------------------------------------- AI event
  function renderEvent(ev) {
    const has = Boolean(mgmt?.snapshot?.eventAi);
    text($("ev-mod"), "EventAI " + (has ? (ev.modEnabled ? "loaded" : "not enabled") : "–"));
    $("ev-mod").className = "chip" + (has && ev.modEnabled ? " ok" : "");
    text($("ev-wild-now"), "Now " + (ev.wildEnabled == null ? "–" : (ev.wildEnabled ? "on" : "off") + (ev.wildBudget == null ? "" : ", budget " + ev.wildBudget)));
    for (const b of document.querySelectorAll("[data-wild=on],[data-wild=off]")) b.classList.toggle("on", ev.wildEnabled === (b.dataset.wild === "on"));
    for (const b of document.querySelectorAll("[data-flank]")) b.classList.toggle("on", ev.wildFlank === (b.dataset.flank === "true"));
    if (ev.wildBudget != null && !$("ev-budget").dataset.touched) $("ev-budget").value = String(ev.wildBudget);
    $("ev-last").textContent = (ev.lastAction || []).join("\n") || "Nothing yet.";
    const anchor = $("ev-anchor");
    const keep = anchor.value || selected || "";
    anchor.textContent = "";
    if (!livePlayers.length) anchor.add(new Option("No players online", ""));
    else anchor.add(new Option("Choose a player", ""));
    for (const p of livePlayers) anchor.add(new Option(`${p.name || p.steamId} (${p.species || "?"})`, p.steamId));
    if (keep && [...anchor.options].some((o) => o.value === keep)) anchor.value = keep;
    renderSpawnPoints(ev.anchors || []);
    renderBoss(ev.anchors || []);
    fillPlayers($("wg-player"), "Near a random player");
    for (const id of ["dw-player", "pt-player", "at-player"]) fillPlayers($(id), livePlayers.length ? "Choose a player" : "No players online");
  }
  function fillPlayers(sel, first) {
    const keep = sel.value;
    sel.textContent = "";
    sel.add(new Option(first, ""));
    for (const p of livePlayers) sel.add(new Option(`${p.name || p.steamId} (${p.species || "?"})`, p.steamId));
    if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  }
  $("pt-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const steamId = $("pt-player").value;
    if (!steamId) { toast("Pick the online player standing where AI should appear.", "bad"); return; }
    runAction("spawn_point", { mode: "add", name: $("pt-name").value.trim(), steamId });
  });
  $("pt-clear-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("pt-clear").value;
    if (!name) { toast("There are no saved points to remove.", "bad"); return; }
    const ok = await ask({ title: "Remove this spawn point?", body: `"${name}" is deleted from the server.`, ok: "Remove", danger: true });
    if (ok) runAction("spawn_point", { mode: "clear", name });
  });
  function renderTest() {
    const mode = $("at-mode").value;
    $("at-ability").closest("label").hidden = mode !== "ability";
    for (const id of ["at-species", "at-growth"]) $(id).closest("label").hidden = mode !== "spawn";
  }
  $("at-mode").addEventListener("change", renderTest);
  renderTest();
  $("at-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const mode = $("at-mode").value;
    const params = { mode, steamId: $("at-player").value };
    if (mode === "ability") params.ability = $("at-ability").value.trim();
    if (mode === "spawn") Object.assign(params, { species: $("at-species").value, growth: Number($("at-growth").value) });
    runAction("ai_test", params);
  });
  $("wg-now-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const steamId = $("wg-player").value;
    const who = steamId ? (livePlayers.find((p) => p.steamId === steamId)?.name || steamId) : "a random player";
    const ok = await ask({ title: "Send a wild pack now?",
      body: `3 or 4 hunting carnivores spawn near ${who}. At most 2 packs can be out.`, ok: "Send pack", danger: true });
    if (ok) runAction("wild_groups", steamId ? { mode: "now", steamId } : { mode: "now" });
  });
  $("as-ctrl-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runAction("ai_species", { mode: "ctrl", species: $("as-species").value, controller: $("as-ctrl").value });
  });
  $("dw-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const steamId = $("dw-player").value;
    if (!steamId) { toast("Pick an online player who is swimming.", "bad"); return; }
    runAction("deino_water", { mode: "add", steamId });
  });
  $("dw-list").addEventListener("click", () => runAction("deino_water", { mode: "list" }));
  function renderBoss(points) {
    const who = $("boss-player");
    const keepWho = who.value || selected || "";
    who.textContent = "";
    who.add(new Option(livePlayers.length ? "Choose a player" : "No players online", ""));
    for (const p of livePlayers) who.add(new Option(`${p.name || p.steamId} (${p.species || "?"})`, p.steamId));
    if (keepWho && [...who.options].some((o) => o.value === keepWho)) who.value = keepWho;
    const at = $("boss-anchor");
    const keepAt = at.value;
    at.textContent = "";
    if (!points.length) at.add(new Option("No saved points", ""));
    for (const name of points) at.add(new Option(name, name));
    if (keepAt && points.includes(keepAt)) at.value = keepAt;
    const point = $("boss-where").value === "point";
    who.closest("label").hidden = point;
    at.closest("label").hidden = !point;
  }
  $("boss-where").addEventListener("change", () => renderBoss([...$("boss-anchor").options].map((o) => o.value).filter(Boolean)));
  $("boss-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const where = $("boss-where").value;
    const params = where === "point" ? { where, anchor: $("boss-anchor").value } : { where, steamId: $("boss-player").value };
    if (where === "point" && !params.anchor) { toast("Save a spawn point in game first with !aianchor add name.", "bad"); return; }
    if (where === "player" && !params.steamId) { toast("Pick an online player for the boss Rex.", "bad"); return; }
    const label = where === "point" ? `spawn point "${params.anchor}"` : (livePlayers.find((p) => p.steamId === params.steamId)?.name || params.steamId);
    const ok = await ask({ title: "Spawn the boss Rex?",
      body: `One relentless Rex with double health on ${label}. Only one boss can be alive at a time.`,
      ok: "Spawn boss", danger: true });
    if (ok) runAction("ai_boss", params);
  });
  function renderSpawnPoints(points) {
    text($("sp-count"), points.length + (points.length === 1 ? " point" : " points"));
    const sel = $("sp-anchor");
    const keep = sel.value;
    sel.textContent = "";
    if (!points.length) sel.add(new Option("No saved points", ""));
    for (const name of points) sel.add(new Option(name, name));
    if (keep && points.includes(keep)) sel.value = keep;
    const gone = $("pt-clear");
    const keepGone = gone.value;
    gone.textContent = "";
    if (!points.length) gone.add(new Option("No saved points", ""));
    for (const name of points) gone.add(new Option(name, name));
    if (keepGone && points.includes(keepGone)) gone.value = keepGone;
    const quick = $("sp-quick");
    quick.textContent = "";
    for (const name of points) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "btn sm"; b.textContent = "1 Rex at " + name;
      b.addEventListener("click", () => spawnAt({ species: "rex", anchor: name, count: 1, growth: 100 }));
      quick.appendChild(b);
    }
  }
  async function spawnAt(params) {
    if (!params.anchor) { toast("Save a spawn point in game first with !aianchor add name.", "bad"); return; }
    const what = $("sp-species").querySelector(`option[value="${params.species}"]`)?.textContent || params.species;
    const ok = await ask({ title: "Spawn aggressive AI?",
      body: `${params.count} × ${what} at ${params.growth}% growth at "${params.anchor}". They hunt the nearest player.`,
      ok: "Spawn", danger: true });
    if (ok) runAction("ai_spawn", params);
  }
  $("sp-form").addEventListener("submit", (e) => {
    e.preventDefault();
    spawnAt({ species: $("sp-species").value, anchor: $("sp-anchor").value,
      count: Number($("sp-count-in").value), growth: Number($("sp-growth").value) });
  });
  $("ev-budget").addEventListener("input", () => { $("ev-budget").dataset.touched = "1"; });
  $("ev-budget-form").addEventListener("submit", (e) => { e.preventDefault(); runAction("wild_ai", { mode: "budget", value: Number($("ev-budget").value) }); });
  $("ev-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const anchorSteamId = $("ev-anchor").value;
    if (!anchorSteamId) { toast("Pick an online player to spawn the event near.", "bad"); return; }
    const params = { minutes: Number($("ev-minutes").value), interval: Number($("ev-interval").value),
      perWave: Number($("ev-perwave").value), cap: Number($("ev-cap").value), anchorSteamId };
    const who = livePlayers.find((p) => p.steamId === anchorSteamId);
    const ok = await ask({ title: "Start the AI event?",
      body: `${params.perWave} Rex every ${params.interval}s for ${params.minutes} min near ${who?.name || anchorSteamId}, at most ${params.cap} alive.`,
      ok: "Start event", danger: true });
    if (ok) runAction("aievent_start", params);
  });

  // ---------------------------------------------------------------- quick actions
  // Task-based shortcuts: say what you want ("every dino +100 coins from 5 PM
  // until Sunday night", "tell Discord and the kill feed") and the console
  // fills in the website's rules for you. Brisbane has no daylight saving, so
  // every time here is UTC+10 whatever the PC's clock says.
  const AEST = 10 * 3600 * 1000;
  const MIN = 60000;
  const aestParts = (ms) => { const d = new Date(ms + AEST); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
  const aestMs = (y, mo, d, h, mi) => Date.UTC(y, mo, d, h, mi) - AEST;
  const toLocalInput = (ms) => new Date(ms + AEST).toISOString().slice(0, 16);
  const fromLocalInput = (v) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v || "") ? Date.parse(v + ":00+10:00") : NaN);
  const fmtAest = (ms) => {
    const p = aestParts(ms);
    const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][p.dow];
    const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][p.mo];
    const h12 = p.h % 12 || 12;
    return `${day} ${p.d} ${mon}, ${h12}:${String(p.mi).padStart(2, "0")} ${p.h < 12 ? "AM" : "PM"}`;
  };
  const fmtSpan = (min) => { const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60; return [d && d + "d", h && h + "h", m && m + "m"].filter(Boolean).join(" ") || "0m"; };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  async function postJson(url, body) {
    const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Refused (${res.status}).`);
    return data;
  }

  const qa = { species: [], picked: new Set(), start: "now", end: "sunday", ping: "none", pending: null, events: [] };
  function openTask(name) {
    for (const t of document.querySelectorAll("#qa-tiles [data-qa]")) t.classList.toggle("on", t.dataset.qa === name);
    $("qa-coins").hidden = name !== "coins";
    $("qa-announce").hidden = name !== "announce";
    if (name === "coins") { $("cb-form").hidden = false; $("cb-next").hidden = true; coinSummary(); setTimeout(() => $("cb-coins").focus(), 30); }
    if (name === "announce") setTimeout(() => $("an-message").focus(), 30);
    if (name) $(name === "coins" ? "qa-coins" : "qa-announce").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest("[data-qa], [data-qa-close]");
    if (!t) return;
    openTask(t.dataset.qa || null);
  });

  // ---- coin boost
  for (const n of [25, 50, 100, 200, 500]) {
    const b = el("button", "pill-btn", "+" + n);
    b.type = "button";
    b.addEventListener("click", () => { $("cb-coins").value = n; coinSummary(); });
    $("cb-presets").appendChild(b);
  }
  function seg(id, key, attr) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      for (const x of $(id).querySelectorAll("button")) x.classList.toggle("on", x === b);
      qa[key] = b.dataset[attr];
      coinSummary();
    });
  }
  seg("cb-start-seg", "start", "start");
  seg("cb-end-seg", "end", "end");
  seg("cb-ping", "ping", "ping");
  $("cb-all").addEventListener("click", () => { $("cb-all").classList.add("on"); $("cb-pick").classList.remove("on"); $("cb-dinos").hidden = true; qa.picked = new Set(qa.species.map((s) => s.id)); drawDinos(); coinSummary(); });
  $("cb-pick").addEventListener("click", () => { $("cb-pick").classList.add("on"); $("cb-all").classList.remove("on"); $("cb-dinos").hidden = false; drawDinos(); coinSummary(); });
  for (const id of ["cb-coins", "cb-title", "cb-start", "cb-end", "cb-announce"]) $(id).addEventListener("input", coinSummary);
  $("cb-announce").addEventListener("change", () => { for (const b of $("cb-ping").querySelectorAll("button")) b.disabled = !$("cb-announce").checked; coinSummary(); });
  function drawDinos() {
    const box = $("cb-dinos");
    box.textContent = "";
    for (const s of qa.species) {
      const b = el("button", "pill-btn" + (qa.picked.has(s.id) ? " on" : ""), s.name);
      b.type = "button";
      b.addEventListener("click", () => { qa.picked.has(s.id) ? qa.picked.delete(s.id) : qa.picked.add(s.id); drawDinos(); coinSummary(); });
      box.appendChild(b);
    }
    const all = qa.species.length && qa.picked.size === qa.species.length;
    text($("cb-dino-count"), all ? `All ${qa.species.length}` : `${qa.picked.size} of ${qa.species.length}`);
  }

  // Whole minutes only: the website measures events in whole minutes.
  function coinWindow(now = Date.now()) {
    const p = aestParts(now);
    let start;
    if (qa.start === "now") start = Math.ceil((now + 1000) / MIN) * MIN;
    else if (qa.start === "5pm") start = aestMs(p.y, p.mo, p.d, 17, 0);
    else start = fromLocalInput($("cb-start").value);
    let end;
    if (qa.end === "tonight") end = aestMs(p.y, p.mo, p.d, 23, 59);
    else if (qa.end === "sunday") { const days = (7 - p.dow) % 7; end = aestMs(p.y, p.mo, p.d + days, 23, 59); }
    else end = fromLocalInput($("cb-end").value);
    return { start, end };
  }
  function coinDraft() {
    const { start, end } = coinWindow();
    const coins = Number($("cb-coins").value);
    const title = $("cb-title").value.trim();
    const species = qa.species.filter((s) => qa.picked.has(s.id));
    let problem = null;
    if (!qa.species.length) problem = "Loading the dinosaur list…";
    else if (!title) problem = "Give the event a name.";
    else if (!Number.isSafeInteger(coins) || coins < 1 || coins > 1000) problem = "Extra coins must be a whole number from 1 to 1,000.";
    else if (!species.length) problem = "Pick at least one dinosaur.";
    else if (!Number.isFinite(start)) problem = "Pick a start time.";
    else if (!Number.isFinite(end)) problem = "Pick an end time.";
    else if (start < Date.now() - 30000) problem = `The start (${fmtAest(start)}) has already passed. Choose Now or a later time.`;
    else if (end - start < 5 * MIN) problem = "The end must be at least 5 minutes after the start.";
    else if (end - start > 30 * 1440 * MIN) problem = "Events can run for at most 30 days.";
    return { title, coins, species, start, end, problem };
  }
  function coinSummary() {
    if (qa.start === "custom" || qa.end === "custom") {
      const w = coinWindow();
      if (qa.start === "custom" && !$("cb-start").value) $("cb-start").value = toLocalInput(Number.isFinite(w.start) ? w.start : Math.ceil(Date.now() / MIN) * MIN);
      if (qa.end === "custom" && !$("cb-end").value) { const s = qa.end; qa.end = "sunday"; $("cb-end").value = toLocalInput(coinWindow().end); qa.end = s; }
    }
    $("cb-start").hidden = qa.start !== "custom";
    $("cb-end").hidden = qa.end !== "custom";
    const d = coinDraft();
    const s = $("cb-summary");
    s.classList.toggle("bad", Boolean(d.problem));
    $("cb-go").disabled = Boolean(d.problem);
    if (d.problem) { s.textContent = d.problem; return; }
    const who = d.species.length === qa.species.length ? `Every dinosaur (${d.species.length})` : d.species.map((x) => x.name).join(", ");
    const mins = (d.end - d.start) / MIN;
    s.textContent = `${who} earns +${d.coins} Valley Coins per minute played, from ${qa.start === "now" ? "now" : fmtAest(d.start)} to ${fmtAest(d.end)} AEST (${fmtSpan(mins)}). ` +
      `Up to ${(d.coins * mins).toLocaleString()} extra coins per player. ` +
      ($("cb-announce").checked ? `HerbyBot posts the start and end in the events channel${qa.ping === "none" ? "" : qa.ping === "everyone" ? " and pings @everyone at the start" : " and pings Community Member at the start"}.` : "No automatic Discord posts.");
  }
  $("cb-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = coinDraft();
    if (d.problem) { toast(d.problem, "bad"); return; }
    const ok = await ask({ title: "Create this coin boost?", body: $("cb-summary").textContent, ok: "Create coin boost" });
    if (!ok) return;
    const fresh = coinDraft();
    if (fresh.problem) { toast(fresh.problem, "bad"); return; }
    const autoAnnounce = $("cb-announce").checked;
    const form = { title: fresh.title, coins: fresh.coins, species: fresh.species.map((s) => s.id), start: fresh.start, end: fresh.end, autoAnnounce, ping: qa.ping };
    // Reuse the request ID when retrying the same draft so a timeout can't make two events.
    if (!qa.pending || JSON.stringify(qa.pending.form) !== JSON.stringify(form)) qa.pending = { form, requestId: uuid() };
    const payload = {
      title: fresh.title,
      species: form.species[0], coinsPerMinute: fresh.coins,
      speciesBonuses: form.species.map((id) => ({ species: id, coinsPerMinute: fresh.coins })),
      scheduleMode: "range", timezone: "Australia/Brisbane",
      startsAt: new Date(fresh.start).toISOString(), endsAt: new Date(fresh.end).toISOString(),
      durationMinutes: (fresh.end - fresh.start) / MIN,
      autoAnnounce, pingMode: autoAnnounce ? qa.ping : "none",
      requestId: qa.pending.requestId,
    };
    $("cb-go").disabled = true;
    try {
      const res = await postJson("/api/admin-operations/species-coin-events", payload);
      qa.pending = null;
      const ev = res.event || {};
      toast(`Coin boost "${ev.title || fresh.title}" ${ev.status === "active" ? "is live" : "is scheduled"}.`, "ok");
      $("cb-form").hidden = true;
      $("cb-next").hidden = false;
      text($("cb-next-text"), `${fmtAest(fresh.start)} to ${fmtAest(fresh.end)} AEST.`);
      qa.lastBoost = fresh;
      loadCoinEvents();
    } catch (error) {
      toast(error.message + " Press Create again to retry safely.", "bad");
    } finally { coinSummary(); }
  });
  $("cb-to-announce").addEventListener("click", () => {
    const b = qa.lastBoost;
    openTask("announce");
    if (!b) return;
    const who = b.species.length === qa.species.length ? "every dinosaur" : b.species.map((x) => x.name).join(", ");
    $("an-title").value = b.title;
    $("an-message").value = `🦖 ${b.title} is on! Play ${who} and earn an extra ${b.coins} Valley Coins for every minute you're in game, from ${fmtAest(b.start)} until ${fmtAest(b.end)} AEST. Jump in and stack those coins!`;
    $("an-step").textContent = "Step 2 of 2";
    anCount();
  });

  // ---- coin events list
  async function loadCoinEvents() {
    try {
      const data = await getJson("/api/admin-operations/species-coin-events");
      if (Array.isArray(data.species) && !qa.species.length) {
        qa.species = data.species.slice().sort((a, b) => a.name.localeCompare(b.name));
        qa.picked = new Set(qa.species.map((s) => s.id));
        drawDinos();
        coinSummary();
      }
      qa.events = Array.isArray(data.events) ? data.events : [];
      drawCoinEvents(data.enabled === false ? "Coin event payouts are switched off on the automation service." : null);
    } catch (error) {
      drawCoinEvents("Couldn't load coin events: " + error.message);
    }
  }
  function drawCoinEvents(note) {
    const body = $("ce-rows");
    body.textContent = "";
    const rows = qa.events.filter((e) => e.status === "active" || e.status === "scheduled").concat(qa.events.filter((e) => e.status !== "active" && e.status !== "scheduled").slice(0, 5));
    if (note) { const tr = el("tr"); const td = el("td", "empty", note); td.colSpan = 5; tr.appendChild(td); body.appendChild(tr); }
    if (!rows.length && !note) { const tr = el("tr"); const td = el("td", "empty", "No coin events yet"); td.colSpan = 5; tr.appendChild(td); body.appendChild(tr); }
    for (const e of rows) {
      const tr = el("tr");
      const bon = Array.isArray(e.speciesBonuses) && e.speciesBonuses.length ? e.speciesBonuses : [{ species: e.species, coinsPerMinute: e.coinsPerMinute }];
      const rates = [...new Set(bon.map((b) => b.coinsPerMinute))];
      const who = qa.species.length && bon.length >= qa.species.length ? "Every dinosaur" : bon.length > 3 ? `${bon.length} dinosaurs` : bon.map((b) => qa.species.find((x) => x.id === b.species)?.name || b.species).join(", ");
      tr.append(el("td", null, e.title), el("td", null, `${who} · +${rates.join("/")}/min`),
        el("td", null, `${fmtAest(Date.parse(e.startsAt))} → ${fmtAest(Date.parse(e.endsAt))}`));
      const st = el("td");
      st.appendChild(el("span", "tag" + (e.status === "active" ? " st-ok" : ""), e.status === "expired" ? "finished" : e.status));
      tr.appendChild(st);
      const act = el("td");
      if (e.status === "active" || e.status === "scheduled") {
        const b = el("button", "btn sm ghost-danger", e.status === "active" ? "Stop" : "Cancel");
        b.type = "button";
        b.addEventListener("click", async () => {
          const ok = await ask({ title: `Stop "${e.title}"?`, body: "Players stop earning the bonus straight away. Coins already earned stay.", match: "STOP EVENT", ok: "Stop event", danger: true });
          if (!ok) return;
          try { await postJson("/api/admin-operations/species-coin-events/" + encodeURIComponent(e.id) + "/stop", { confirm: "STOP EVENT" }); toast("Event stopped.", "ok"); }
          catch (error) { toast(error.message, "bad"); }
          loadCoinEvents();
        });
        act.appendChild(b);
      }
      tr.appendChild(act);
      body.appendChild(tr);
    }
  }
  $("ce-refresh").addEventListener("click", loadCoinEvents);

  // ---- announce
  const anCount = () => {
    const n = $("an-message").value.trim().length;
    text($("an-count"), `${n.toLocaleString()} / 1,800`);
    $("an-ingame-note").hidden = !($("an-ingame").checked && n > 200);
  };
  $("an-message").addEventListener("input", anCount);
  $("an-ingame").addEventListener("change", anCount);
  let anPending = null;
  $("an-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("an-title").value.trim();
    const message = $("an-message").value.trim();
    const picked = [...$("an-form").querySelectorAll(".checks input:checked")].map((i) => i.value);
    const targets = picked.filter((v) => v !== "ingame");
    const ingame = picked.includes("ingame");
    if (!message) { toast("Write the announcement first.", "bad"); return; }
    if (!picked.length) { toast("Tick at least one place to send it.", "bad"); return; }
    const names = { events: "Discord events channel", "kill-feed": "Discord kill feed", announcements: "Discord community announcements", ingame: "in game" };
    const ok = await ask({ title: "Send this announcement?", body: `To ${picked.map((p) => names[p]).join(", ")}. Nobody is pinged.`, ok: "Send" });
    if (!ok) return;
    let sent = [];
    if (targets.length) {
      const key = JSON.stringify({ title, message, targets });
      if (!anPending || anPending.key !== key) anPending = { key, requestId: uuid() };
      try {
        await postJson("/api/admin-operations/console-announcement", { title, message, targets, requestId: anPending.requestId });
        anPending = null;
        sent = targets.map((t) => names[t]);
        toast("Queued for HerbyBot: " + sent.join(", ") + ".", "ok");
      } catch (error) {
        toast("Discord: " + error.message, "bad");
        return;
      }
    }
    if (ingame) {
      const line = (title ? title + ": " : "") + message.replace(/\s+/g, " ");
      await runAction("announce", { message: line.slice(0, 200) });
    }
    $("an-message").value = "";
    $("an-title").value = "";
    $("an-step").textContent = "One message, everywhere you tick";
    anCount();
  });

  loadCoinEvents();
  setInterval(() => { if (current?.view === "v-quick" && !document.hidden) loadCoinEvents(); }, 60000);

  // ---------------------------------------------------------------- actions
  async function announcePrompt() {
    const message = await ask({ title: "Message everyone", body: "Shown to every player in game.", input: true, placeholder: "Your message", ok: "Send" });
    if (message) runAction("announce", { message });
  }

  async function runAction(action, params = {}, opts = {}) {
    const reason = blockedReason();
    if (reason) { toast(reason, "bad"); return false; }
    const spec = mgmt?.consoleActions?.[action];
    let confirmation;
    if (spec?.confirm) {
      const ok = await ask({ title: spec.label + "?", body: opts.confirmed ? "Last check." : "", match: spec.confirm, ok: spec.label, danger: true });
      if (!ok) return false;
      confirmation = spec.confirm;
    }
    try {
      const res = await fetch(me.owner ? "/api/admin/server-management/console" : "/api/console/jobs", {
        method: "POST", credentials: "same-origin",
        headers: me.owner
          ? { "Content-Type": "application/json", "X-HV-Owner-Action": "console-v1" }
          : { "Content-Type": "application/json", "X-HV-Console-Action": "console-team-v1" },
        body: JSON.stringify({ action, params, confirmation }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "The action was refused.");
      toast(`${spec?.label || action}: sent, waiting for the VPS…`);
      watchJob(data.job);
      return true;
    } catch (error) {
      toast(error.message, "bad");
      return false;
    }
  }

  async function watchJob(job) {
    const label = job.label || job.action;
    for (let i = 0; i < 70; i += 1) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await fetch((me.owner ? "/api/admin/server-management/jobs/" : "/api/console/jobs/") + encodeURIComponent(job.id), { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) continue;
        const cur = (await res.json()).job;
        if (cur.state === "succeeded") { toast(`${label}: ${cur.result || "done"}`, "ok"); refresh(); return; }
        if (["failed", "expired", "unknown"].includes(cur.state)) {
          toast(`${label} ${cur.state}: ${cur.result || "the VPS agent didn't pick it up in time."}`, "bad");
          refresh();
          return;
        }
      } catch { /* keep waiting */ }
    }
    toast(`${label}: still waiting. Check Recent console actions.`, "bad");
  }

  document.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target : null;
    if (!t) return;
    const go = t.closest("[data-go]");
    if (go) { e.preventDefault(); location.hash = go.dataset.go; return; }
    const btn = t.closest("[data-action]");
    if (btn && !btn.disabled) { e.preventDefault(); runAction(btn.dataset.action); return; }
    const wild = t.closest("[data-wild]");
    if (wild && !wild.disabled) { runAction("wild_ai", { mode: wild.dataset.wild }); return; }
    const deinoLand = t.closest("[data-deinoland]");
    if (deinoLand && !deinoLand.disabled) { runAction("deino_land", { mode: deinoLand.dataset.deinoland }); return; }
    const wildGroup = t.closest("[data-wildgroup]");
    const packs = t.closest("[data-aipacks]");
    if (packs && !packs.disabled) { runAction("ai_packs", { mode: packs.dataset.aipacks }); return; }
    const speciesBtn = t.closest("[data-aispecies]");
    if (speciesBtn && !speciesBtn.disabled) {
      const mode = speciesBtn.dataset.aispecies;
      runAction("ai_species", mode === "all" ? { mode: "list" } : { mode, species: $("as-species").value });
      return;
    }
    if (wildGroup && !wildGroup.disabled) { runAction("wild_groups", { mode: wildGroup.dataset.wildgroup }); return; }
    const herd = t.closest("[data-herd]");
    if (herd && !herd.disabled) { runAction("herd_event", { mode: herd.dataset.herd }); return; }
    const flank = t.closest("[data-flank]");
    if (flank && !flank.disabled) runAction("wild_ai", { mode: "flank", enabled: flank.dataset.flank === "true" });
  });
  for (const [form, input] of [["ov-announce-form", "ov-announce"], ["ctl-announce-form", "ctl-announce"]]) {
    $(form).addEventListener("submit", async (e) => {
      e.preventDefault();
      const message = $(input).value.trim();
      if (message && await runAction("announce", { message })) $(input).value = "";
    });
  }

  setInterval(() => { if (current?.view && !document.hidden) refresh(); }, 20000);
  route();
  if (!current?.view) refresh();
})();

/* Hollow Valley Companion (#30). One page with a sidebar, used inside the Windows app
   and at /companion in a browser. The app adds window.hvCompanion (voice, overlay,
   hotkeys, window buttons); without it those panels say they need the app. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const app = window.hvCompanion && window.hvCompanion.app === true && window.hvCompanion.role === "main" ? window.hvCompanion : null;
  const api = (path) => window.HDS.api(path, { cache: "no-store" });
  const SECTIONS = ["dashboard", "dinos", "events", "map", "territory", "news", "quests", "friends", "voice", "overlay", "hotkeys", "supporter", "settings"];
  const tz = { timeZone: "Australia/Brisbane" };
  let me = null, settings = null, hotkeyErrors = {}, voice = { state: "off" }, overlayOpen = false, arranging = false, overlayData = null;

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const pct = (a, b) => `${Math.max(0, Math.min(100, b > 0 ? (a / b) * 100 : 0))}%`;
  const holdLabel = (k) => (!k ? "Not set" : /^Mouse\d$/.test(k) ? "Mouse " + k.slice(5) : k.replace(/^Ctrl$/, "Left Ctrl").replace(/^Alt$/, "Left Alt").replace(/^Shift$/, "Left Shift").replace(/Right$/, " (right)"));
  const keyLabel = (accel) => (accel ? accel.replace(/CommandOrControl|Control/g, "Ctrl").replace(/\+/g, " + ") : "Not set");
  const when = (iso) => new Date(iso).toLocaleString("en-AU", { ...tz, weekday: "short", hour: "numeric", minute: "2-digit" });
  const growthPct = (g) => Math.round((Number(g) || 0) * ((Number(g) || 0) <= 1.5 ? 100 : 1));

  // ---- App shell ------------------------------------------------------------
  if (!app) $("hvc-voice-key").textContent = "Runs on the voice page in a browser";
  if (app) {
    document.body.classList.add("in-app");
    $("hvc-window").hidden = false;
    $("hvc-version").textContent = app.version ? "v" + app.version : "";
    $("hvc-window").addEventListener("click", (e) => {
      const action = e.target.closest("button")?.dataset.window;
      if (action) app.window[action]();
    });
  }

  function showSection() {
    const wanted = location.hash.slice(1);
    const name = SECTIONS.includes(wanted) && (wanted !== "territory" || me?.territoryWarsVisible) ? wanted : "dashboard";
    for (const s of SECTIONS) $("section-" + s).hidden = s !== name;
    for (const a of document.querySelectorAll(".hvc-nav a")) a.classList.toggle("active", a.dataset.section === name);
    document.querySelector(".hvc-main").scrollTop = 0;
    if (name === "news") loadNews();
    if (name === "quests") loadQuests();
    if (name === "friends") loadFriends();
    if (name === "dinos") loadDinos();
    if (name === "events") loadEvents();
    if (name === "map" && !$("hvc-livemap").src) $("hvc-livemap").src = "/livemap?embed=1";
    if (name === "dinos") loadRecaps();
    if (name === "voice") loadPack();
    if (name === "territory") loadTerritory();
  }
  window.addEventListener("hashchange", showSection);

  // ---- Profile --------------------------------------------------------------
  async function loadProfile() {
    me = await window.HDS.loadMe(true).catch(() => ({ loggedIn: false }));
    const user = me && me.user;
    $("hvc-signin").hidden = Boolean(me?.loggedIn);
    $("hvc-signout").hidden = !me?.loggedIn;
    if (!user) {
      $("hvc-name").textContent = "Guest";
      $("hvc-presence-text").textContent = "Sign in to see friends and voice";
      $("hvc-account-line").textContent = "Not signed in.";
      return;
    }
    const name = user.username || "Survivor";
    $("hvc-name").textContent = name;
    $("hvc-avatar-initial").textContent = name.slice(0, 1).toUpperCase();
    if (typeof user.avatar === "string" && /^https:\/\//.test(user.avatar)) {
      $("hvc-avatar").style.backgroundImage = `url("${user.avatar.replace(/["\\]/g, "")}")`;
      $("hvc-avatar").classList.add("has-image");
    }
    $("hvc-account-line").textContent = user.steam_id ? `Signed in as ${name} with Steam.` : `Signed in as ${name}. Link Steam to use voice and the overlay.`;
  }
  $("hvc-signout").addEventListener("click", async () => {
    if (app) { await app.signOut(); return; }
    try { await window.HDS.api("/auth/logout", { method: "POST" }); } finally { location.reload(); }
  });

  // ---- Dashboard: summary (server, events, friends) --------------------------
  async function loadSummary() {
    let s;
    try { s = await api("/api/companion/summary"); } catch { $("hvc-server-state").textContent = "Unavailable"; return; }
    const server = s.server || {};
    const state = !server.known ? "unknown" : server.online ? "online" : "offline";
    $("hvc-server-state").dataset.state = state;
    $("hvc-server-state").textContent = { unknown: "Unknown", online: "Online", offline: "Offline" }[state];
    $("hvc-server-detail").textContent = server.known && server.online && server.playerCount !== null
      ? `${server.playerCount}${server.maxPlayers ? " / " + server.maxPlayers : ""} players on Hollow Valley` : "";
    const next = (s.events || [])[0];
    $("hvc-next-event").textContent = next ? next.title : "Nothing in the next 24 hours";
    $("hvc-next-event-when").textContent = next ? (next.live ? "Live now" : when(next.startTime)) : "";
    if (s.friends) { requestCount = Number(s.friends.incomingRequests || 0); }
    if (s.messages) { unreadCount = Number(s.messages.unread || 0); }
    renderBadges();
    const tw = s.territory;
    $("hvc-tw-dot").hidden = !(tw && (tw.zones || []).some((z) => z.attack && (z.attack.side || z.mine)));
    $("hvc-updated").textContent = "Updated " + new Date(s.generatedAt).toLocaleTimeString("en-AU", tz);
  }

  // ---- Dashboard: in-game card and minimap (/api/overlay/state, #34) ---------
  async function loadGame() {
    let s = null;
    try { s = await api("/api/overlay/state"); } catch (e) { s = { error: e.status || true }; }
    overlayData = s;
    const map = $("hvc-map"), img = map.querySelector("img");
    map.querySelectorAll(".dot").forEach((d) => d.remove());
    drawMapLayers();
    const svg = map.querySelector(".hv-layers");
    const title = $("hvc-game-title"), detail = $("hvc-game-detail");
    $("hvc-share").disabled = true;
    if (!s || s.error === 401 || !me?.loggedIn) {
      title.textContent = "Not signed in";
      detail.textContent = "Sign in with Steam and your dinosaur shows up here while you play.";
      setPresence("offline", "Online, not signed in");
    } else if (s.error || s.enabled === false) {
      title.textContent = "Not in game";
      detail.textContent = "Join Hollow Valley and your dinosaur appears here.";
      setPresence("online", "Online, not in game");
    } else if (!s.me) {
      title.textContent = "Not in game";
      detail.textContent = s.serverOnline ? `Join Hollow Valley and your dinosaur appears here. ${s.playerCount} playing now.` : "The server is offline right now.";
      setPresence("online", "Online, not in game");
    } else {
      const m = s.me;
      title.textContent = `${m.species || "Dinosaur"}${m.isPrime ? " · Prime" : ""}`;
      detail.textContent = [`${growthPct(m.growth)}% grown`, D?.growthStage(m.growth, m.isPrime), dietLabel(m.species), m.region, m.grid ? "grid " + m.grid : ""].filter(Boolean).join(" · ");
      setPresence("ingame", `In game as ${m.species || "a dinosaur"}`);
    }
    document.querySelector(".hvc-game .hvc-icon").classList.toggle("live", Boolean(s?.me));
    renderDino(s?.me || null);
    if (s && !s.error && s.enabled !== false) watchForDeath(Boolean(s.me));
    // Minimap: zoom in around your dinosaur, like a game minimap.
    const pos = s?.me?.position;
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      const zoom = 2.6;
      img.style.transition = map.classList.contains("zoomed") ? "transform 1.8s linear" : "";
      img.style.transformOrigin = "0 0";
      img.style.transform = `translate(${(0.5 - pos.left * zoom) * 100}%, ${(0.5 - pos.top * zoom) * 100}%) scale(${zoom})`;
      if (svg) { svg.style.transition = img.style.transition; svg.style.transform = img.style.transform; }
      map.classList.add("zoomed");
      const dot = el("div", "dot me"); dot.style.left = "50%"; dot.style.top = "50%"; map.append(dot);
      for (const mate of s.groupMembers || []) {
        if (!mate.position) continue;
        const dx = (mate.position.left - pos.left) * zoom, dy = (mate.position.top - pos.top) * zoom;
        if (Math.hypot(dx, dy) > 0.48) continue;
        const d = el("div", "dot"); d.title = mate.name || "Group member";
        d.style.left = `${50 + dx * 100}%`; d.style.top = `${50 + dy * 100}%`; map.append(d);
      }
      $("hvc-map-label").hidden = true;
      $("hvc-map-meta").textContent = [s.me.region, s.me.grid, s.positionSource === "snapshot" ? "updates every ~15 s" : ""].filter(Boolean).join(" · ");
    } else {
      img.style.transform = ""; map.classList.remove("zoomed");
      if (svg) svg.style.transform = "";
      $("hvc-map-label").hidden = false;
      $("hvc-map-meta").textContent = "";
    }
    if (s && !s.error && s.enabled !== false) {
      $("hvc-share").disabled = !s.group;
      $("hvc-share").checked = Boolean(s.shareWithGroup);
      $("hvc-share-note").textContent = s.group
        ? `Your group: ${s.group.name}. Members show on your minimap only when you both switch this on.`
        : "Join a website group to share positions with it.";
    } else if (s && s.enabled === false) {
      $("hvc-share-note").textContent = "The minimap isn't switched on for the server yet.";
    }
    renderOverlay();
  }
  // Portrait, diet, growth stage and survival bars (dashboard card + My Dinosaur).
  const D = window.HVDino;
  function dietLabel(species) {
    const d = D?.diet(species);
    return d ? d[0].toUpperCase() + d.slice(1) : "";
  }
  function renderDino(m) {
    if (!D) return;
    const pic = m ? D.portrait(m.species) : null;
    const icon = document.querySelector(".hvc-game .hvc-icon");
    const gp = $("hvc-game-portrait");
    gp.hidden = !pic; icon.classList.toggle("has-portrait", Boolean(pic));
    if (pic && gp.getAttribute("src") !== pic) gp.src = pic;
    $("hvc-game-bars").replaceChildren(...[m && D.statBars(m)].filter(Boolean));
    const now = $("hvc-now-img");
    now.hidden = !pic;
    if (pic && now.getAttribute("src") !== pic) now.src = pic;
    if (!m) {
      $("hvc-now-title").textContent = "Not in game";
      $("hvc-now-meta").textContent = "Join Hollow Valley and your dinosaur shows here with its health, stamina, hunger and thirst.";
      $("hvc-now-bars").replaceChildren();
      return;
    }
    $("hvc-now-title").textContent = `${m.species || "Dinosaur"}${m.isPrime ? " · Prime" : ""}`;
    $("hvc-now-meta").textContent = [`${growthPct(m.growth)}% grown`, D.growthStage(m.growth, m.isPrime), dietLabel(m.species), m.gender, m.region].filter(Boolean).join(" · ");
    const bars = D.statBars(m);
    $("hvc-now-bars").replaceChildren(...(bars ? [bars] : [Object.assign(document.createElement("p"), { className: "hvc-note", textContent: "Health and hunger show after the next server check (about 30 seconds)." })]));
  }
  // Map layers (migrations, sanctuaries, patrol zones, salt licks) from /api/mapdata.
  let layerData = null;
  function drawMapLayers() {
    if (!D || !layerData) return;
    const map = $("hvc-map"), old = map.querySelector(".hv-layers");
    const svg = D.layersSvg(layerData, D.prefs());
    if (old) { svg.style.transform = old.style.transform; old.replaceWith(svg); }
    else map.querySelector("img").after(svg);
  }
  function renderOverlayPrefs() {
    if (!D) return;
    const p = D.prefs();
    for (const box of document.querySelectorAll("[data-ovpref]")) box.checked = Boolean(p[box.dataset.ovpref]);
  }
  if (D) {
    D.mapData().then((d) => { layerData = d; drawMapLayers(); });
    renderOverlayPrefs();
    for (const box of document.querySelectorAll("[data-ovpref]")) {
      box.addEventListener("change", () => { D.setPrefs({ [box.dataset.ovpref]: box.checked }); drawMapLayers(); });
    }
    window.addEventListener("storage", (e) => { if (e.key === D.PREFS_KEY) { renderOverlayPrefs(); drawMapLayers(); } });
  }
  function setPresence(state, text) {
    $("hvc-presence").dataset.state = state;
    if (me?.loggedIn) $("hvc-presence-text").textContent = text;
  }
  $("hvc-share").addEventListener("change", async (e) => {
    try { await window.HDS.api("/api/overlay/share", { method: "POST", body: JSON.stringify({ share: e.target.checked }) }); } catch { /* reload shows the real value */ }
    loadGame();
  });

  // ---- Voice ------------------------------------------------------------------
  const VOICE_LABEL = { off: "Off", checking: "Checking", connecting: "Connecting", on: "On", muted: "Muted", offline: "Waiting", "not-on-server": "Waiting", blocked: "Mic blocked", mic: "Mic unavailable", livekit: "Unreachable", "signed-out": "Sign in", steam: "Steam needed", disabled: "Not enabled" };
  function renderVoice() {
    const st = voice.state || "off";
    const connected = st !== "off";
    $("hvc-voice-state").textContent = VOICE_LABEL[st] || "Off";
    $("hvc-voice-state").dataset.state = st === "not-on-server" ? "offline" : st;
    $("hvc-voice-dot").hidden = st !== "on" && st !== "muted";
    const detail = connected ? (voice.detail || "") : "Voice is off. Connect while you're on the server and nearby players can hear you.";
    const nearby = st === "on" || st === "muted"
      ? (voice.nearby ? `${voice.nearby} nearby can hear you${voice.someoneTalking ? " · someone is talking" : ""}` : "Nobody close enough to hear you") : "";
    $("hvc-voice-detail").textContent = nearby ? `${nearby}. ${voice.muted ? "You're muted." : ""}` : detail;
    $("hvc-voice-label").textContent = connected ? (voice.label || VOICE_LABEL[st]) : "Voice is off";
    $("hvc-voice-detail2").textContent = connected ? detail : "Connect while you're on the server. People near your dinosaur hear you, and voice fades out by 100 metres.";
    $("hvc-voice-nearby").textContent = nearby;
    for (const id of ["hvc-voice-connect", "hvc-voice-connect2"]) {
      $(id).textContent = connected ? "Disconnect" : "Connect";
      $(id).classList.toggle("danger", connected);
    }
    const mute = $("hvc-voice-mute");
    mute.disabled = !(st === "on" || st === "muted");
    mute.setAttribute("aria-pressed", voice.muted ? "true" : "false");
    mute.classList.toggle("on", st === "on" && !voice.muted);
    $("hvc-voice-popout").classList.toggle("on", Boolean(voice.poppedOut));
    $("hvc-voice-icon").classList.toggle("live", st === "on");
    if (!connected) { $("hvc-mic-level").style.width = "0"; $("hvc-in-level").style.width = "0"; }
  }
  async function voiceConnectClick() {
    if (!app) { location.href = "/voice"; return; }
    if ((voice.state || "off") === "off") { voice = { state: "checking" }; renderVoice(); await app.voice.connect(); }
    else await app.voice.disconnect();
  }
  $("hvc-voice-connect").addEventListener("click", voiceConnectClick);
  $("hvc-voice-connect2").addEventListener("click", voiceConnectClick);
  $("hvc-voice-mute").addEventListener("click", () => app && app.voice.toggleMute());
  $("hvc-voice-popout").addEventListener("click", () => { if (app) app.voice.popOut(); else location.href = "/voice"; });
  if (app) {
    app.voice.onState((s) => { voice = s || { state: "off" }; renderVoice(); });
    app.voice.onLevels((l) => {
      $("hvc-mic-level").style.width = `${Math.round((l.mic || 0) * 100)}%`;
      $("hvc-in-level").style.width = `${Math.round((l.incoming || 0) * 100)}%`;
    });
    app.overlay.onState((s) => {
      overlayOpen = Boolean(s && s.open);
      arranging = Boolean(s && s.arranging);
      $("hvc-overlay-arrange").textContent = arranging ? "Done moving" : "Move the overlay";
      renderOverlay();
    });
  }

  // ---- Settings, hotkeys, overlay (app only) -----------------------------------
  function renderSettings() {
    if (!settings) return;
    const talk = keyLabel(settings.hotkeys.talk);
    const modeText = settings.voice.mode === "toggle" ? "press to talk, press again to stop" : "mutes and unmutes";
    const hold = settings.voice.mode === "hold";
    $("hvc-voice-key").textContent = hold ? `Hold to talk (${holdLabel(settings.voice.holdKey)})` : settings.hotkeys.talk ? `${settings.voice.mode === "toggle" ? "Press to talk" : "Open mic"} (${talk})` : "No talk key set";
    $("hvc-talk-key-note").hidden = hold;
    $("hvc-hold-key-note").hidden = !hold;
    $("hvc-hold-key2").textContent = holdLabel(settings.voice.holdKey);
    $("hvc-hold-error").hidden = !hotkeyErrors.hold;
    $("hvc-hold-error").textContent = hotkeyErrors.hold || "";
    if (!$("hvc-hold-cap").classList.contains("recording")) $("hvc-hold-cap").textContent = holdLabel(settings.voice.holdKey);
    $("hvc-hold-msg").textContent = hotkeyErrors.hold || (hold ? "" : "Not in use: How you talk isn't Hold to talk.");
    $("hvc-voice-key").title = settings.hotkeys.talk ? `${talk} ${modeText}` : "";
    $("hvc-voice-key2").textContent = talk;
    $("hvc-overlay-key").textContent = keyLabel(settings.hotkeys.overlay);
    for (const r of document.querySelectorAll('input[name="voice-mode"]')) r.checked = r.value === settings.voice.mode;
    $("hvc-voice-auto").checked = settings.voice.autoConnect;
    $("hvc-overlay-click").checked = settings.overlay.clickThrough;
    $("hvc-overlay-corner").value = settings.overlay.corner;
    $("hvc-overlay-reset").hidden = !Number.isFinite(settings.overlay.x);
    $("hvc-overlay-size").value = settings.overlay.size;
    $("hvc-overlay-opacity").value = settings.overlay.opacity;
    $("hvc-set-tray").checked = settings.app.closeToTray;
    $("hvc-set-login").checked = settings.app.launchAtLogin;
    $("hvc-set-alerts").checked = settings.app.alerts;
    $("hvc-alert-kinds").dataset.off = settings.app.alerts ? "0" : "1";
    for (const box of document.querySelectorAll("[data-alert]")) {
      box.checked = settings.alerts ? settings.alerts[box.dataset.alert] !== false : true;
      box.disabled = !settings.app.alerts;
    }
    $("hvc-set-hidden").checked = settings.app.startInTray;
    // Older app versions don't have Discord presence; show the switch only when they do.
    $("hvc-set-discord-row").hidden = typeof settings.app.discordPresence !== "boolean";
    $("hvc-set-discord").checked = settings.app.discordPresence === true;
    if (settings.game) {
      $("hvc-set-game-voice").checked = settings.game.autoVoice;
      $("hvc-set-game-overlay").checked = settings.game.autoOverlay;
    }
    $("hvc-voice-volume").value = settings.voice.volume;
    renderDevices();
    for (const row of document.querySelectorAll(".hvc-key-row[data-hotkey]")) {
      const name = row.dataset.hotkey;
      const cap = row.querySelector(".hvc-keycap");
      if (!cap.classList.contains("recording")) cap.textContent = keyLabel(settings.hotkeys[name]);
      row.querySelector("em").textContent = hotkeyErrors[name] || "";
    }
    overlayOpen = overlayOpen || settings.overlay.enabled;
    renderOverlay();
  }
  let devices = [];
  function renderDevices() {
    if (!settings) return;
    const put = (id, kind, chosen) => {
      const sel = $(id);
      const opts = [el("option", "", "System default")];
      opts[0].value = "";
      for (const d of devices.filter((x) => x.kind === kind && x.id && x.id !== "default" && x.id !== "communications")) {
        const o = el("option", "", d.label || "Unnamed device"); o.value = d.id; opts.push(o);
      }
      if (chosen && !opts.some((o) => o.value === chosen)) { const o = el("option", "", "Saved device (not connected)"); o.value = chosen; opts.push(o); }
      sel.replaceChildren(...opts);
      sel.value = chosen || "";
    };
    put("hvc-voice-mic", "audioinput", settings.voice.micId);
    put("hvc-voice-speaker", "audiooutput", settings.voice.speakerId);
    $("hvc-devices-note").textContent = devices.length ? "Changing the microphone reconnects voice." : "Connect voice once and your devices appear here.";
  }
  function renderOverlay() {
    const on = settings ? settings.overlay.enabled : overlayOpen;
    $("hvc-overlay-toggle").textContent = on ? "Hide overlay" : "Show overlay";
    $("hvc-overlay-chip-text").textContent = !app ? "app only" : on ? (overlayData?.me ? "showing" : "on, waiting for The Isle") : "off";
    $("hvc-overlay-chip-text").dataset.on = on ? "1" : "0";
  }
  async function save(patch) {
    if (!app) return;
    const r = await app.setSettings(patch);
    if (r) { settings = r.settings; hotkeyErrors = r.hotkeyErrors || {}; renderSettings(); }
  }
  if (app) {
    app.onSettings((r) => { if (r) { settings = r.settings; hotkeyErrors = r.hotkeyErrors || {}; renderSettings(); } });
    app.getSettings().then((r) => { if (r) { settings = r.settings; hotkeyErrors = r.hotkeyErrors || {}; renderSettings(); } });
    for (const r of document.querySelectorAll('input[name="voice-mode"]')) r.addEventListener("change", () => save({ voice: { mode: r.value } }));
    $("hvc-voice-auto").addEventListener("change", (e) => save({ voice: { autoConnect: e.target.checked } }));
    $("hvc-overlay-toggle").addEventListener("click", () => save({ overlay: { enabled: !settings.overlay.enabled } }));
    $("hvc-overlay-click").addEventListener("change", (e) => save({ overlay: { clickThrough: e.target.checked } }));
    $("hvc-overlay-corner").addEventListener("change", (e) => save({ overlay: { corner: e.target.value, x: null, y: null } }));
    // Older app versions can't move the overlay.
    $("hvc-overlay-arrange-row").hidden = !app.overlay.arrange;
    $("hvc-overlay-arrange").addEventListener("click", () => app.overlay.arrange(!arranging));
    $("hvc-overlay-reset").addEventListener("click", () => save({ overlay: { x: null, y: null } }));
    $("hvc-overlay-size").addEventListener("change", (e) => save({ overlay: { size: Number(e.target.value) } }));
    $("hvc-overlay-opacity").addEventListener("change", (e) => save({ overlay: { opacity: Number(e.target.value) } }));
    $("hvc-set-tray").addEventListener("change", (e) => save({ app: { closeToTray: e.target.checked } }));
    $("hvc-set-login").addEventListener("change", (e) => save({ app: { launchAtLogin: e.target.checked } }));
    $("hvc-set-alerts").addEventListener("change", (e) => save({ app: { alerts: e.target.checked } }));
    $("hvc-set-hidden").addEventListener("change", (e) => save({ app: { startInTray: e.target.checked } }));
    $("hvc-set-discord").addEventListener("change", (e) => save({ app: { discordPresence: e.target.checked } }));
    for (const box of document.querySelectorAll("[data-alert]")) box.addEventListener("change", (e) => save({ alerts: { [box.dataset.alert]: e.target.checked } }));
    $("hvc-set-game-voice").addEventListener("change", (e) => save({ game: { autoVoice: e.target.checked } }));
    $("hvc-set-game-overlay").addEventListener("change", (e) => save({ game: { autoOverlay: e.target.checked } }));
    // Play button and "The Isle is running" (the app looks for the game every 10 s).
    if (app.game) {
      const play = $("hvc-play");
      const renderGame = (g) => {
        if (!g || !g.supported) { play.hidden = true; return; }
        play.hidden = false;
        play.disabled = g.running;
        play.textContent = g.running ? "The Isle is running" : "Play The Isle";
      };
      app.game.onState(renderGame);
      app.game.get().then(renderGame).catch(() => {});
      play.addEventListener("click", () => {
        play.disabled = true;
        play.textContent = "Starting through Steam…";
        app.game.launch();
        setTimeout(() => app.game.get().then(renderGame).catch(() => {}), 20000);
      });
    }
    if (app.diagnostics) {
      $("hvc-diag-copy").addEventListener("click", async () => {
        const ok = await app.diagnostics.copy().catch(() => false);
        $("hvc-diag-note").textContent = ok ? "Copied. Paste it into your message to staff." : "Couldn't copy right now.";
      });
      $("hvc-diag-open").addEventListener("click", () => app.diagnostics.openFolder());
    }
    $("hvc-voice-mic").addEventListener("change", (e) => save({ voice: { micId: e.target.value } }));
    $("hvc-voice-speaker").addEventListener("change", (e) => save({ voice: { speakerId: e.target.value } }));
    $("hvc-voice-volume").addEventListener("input", (e) => save({ voice: { volume: Number(e.target.value) } }));
    if (app.voice.onDevices) app.voice.onDevices((list) => { devices = Array.isArray(list) ? list : []; renderDevices(); });
    $("hvc-about").textContent = `Hollow Valley Companion ${app.version ? "v" + app.version : ""}`;
    if (app.update) {
      let upd = { state: "idle" };
      const renderUpdate = () => {
        const t = {
          idle: "Updates download by themselves and install when you restart the app.",
          checking: "Checking for updates…",
          current: "You're on the latest version.",
          downloading: `Downloading version ${upd.version || ""}${Number.isFinite(upd.percent) ? ` (${upd.percent}%)` : ""}…`,
          ready: `Version ${upd.version || ""} is ready. Restart to update, or it installs next time you close the app.`,
          error: "Couldn't check for updates right now. It will try again later.",
          unavailable: "Updates aren't available in this build.",
        }[upd.state] || "";
        $("hvc-update-text").textContent = t;
        const btn = $("hvc-update-btn");
        btn.textContent = upd.state === "ready" ? "Restart to update" : "Check now";
        btn.disabled = upd.state === "checking" || upd.state === "downloading" || upd.state === "unavailable";
        const badge = document.querySelector('[data-section="settings"]');
        if (badge) badge.classList.toggle("has-update", upd.state === "ready");
      };
      app.update.onState((u) => { upd = u || upd; renderUpdate(); });
      app.update.get().then((u) => { if (u) { upd = u; renderUpdate(); } }).catch(() => {});
      $("hvc-update-btn").addEventListener("click", () => {
        if (upd.state === "ready") app.update.install();
        else app.update.check().then((u) => { if (u) { upd = u; renderUpdate(); } }).catch(() => {});
      });
    }
  }

  // Hotkey recording: click a keycap, then press the new key (Esc cancels).
  const CODE_KEYS = { Space: "Space", Tab: "Tab", Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Delete: "Delete", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backslash: "\\", NumpadAdd: "numadd", NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv", NumpadDecimal: "numdec" };
  function accelFromEvent(e) {
    let key = null;
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (/^Numpad\d$/.test(e.code)) key = "Num" + e.code.slice(6);
    else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
    else key = CODE_KEYS[e.code] || null;
    if (!key) return null;
    const mods = [];
    if (e.ctrlKey) mods.push("CommandOrControl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey) mods.push("Shift");
    return [...mods, key].join("+");
  }
  let recording = null;
  document.getElementById("hvc-keys").addEventListener("click", (e) => {
    const row = e.target.closest(".hvc-key-row");
    if (!row || !app) return;
    if (e.target.closest(".hvc-clear")) { save({ hotkeys: { [row.dataset.hotkey]: "" } }); return; }
    if (!e.target.closest(".hvc-keycap")) return;
    if (recording) recording.querySelector(".hvc-keycap").classList.remove("recording");
    recording = row;
    const cap = row.querySelector(".hvc-keycap");
    cap.classList.add("recording");
    cap.textContent = "Press a key…";
  });
  document.addEventListener("keydown", (e) => {
    if (!recording) return;
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
    e.preventDefault();
    const row = recording; recording = null;
    row.querySelector(".hvc-keycap").classList.remove("recording");
    if (e.key === "Escape") { renderSettings(); return; }
    const accel = accelFromEvent(e);
    const valid = accel && (/^(F\d+|Num\d|num\w+|Insert|Home|End|PageUp|PageDown|Delete)$/.test(accel) || accel.includes("+"));
    if (!valid) { renderSettings(); row.querySelector("em").textContent = "Letters and numbers need Ctrl, Alt or Shift. F-keys work on their own."; return; }
    save({ hotkeys: { [row.dataset.hotkey]: accel } });
  });

  // Hold-to-talk key: any key or the middle/side mouse buttons, recorded here and
  // watched system-wide by the app.
  const HOLD_CODES = { Space: "Space", Tab: "Tab", Enter: "Enter", CapsLock: "CapsLock", Backspace: "Backspace", Insert: "Insert", Delete: "Delete", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", Backquote: "Backquote", Minus: "Minus", Equal: "Equal", BracketLeft: "BracketLeft", BracketRight: "BracketRight", Backslash: "Backslash", Semicolon: "Semicolon", Quote: "Quote", Comma: "Comma", Period: "Period", Slash: "Slash", ControlLeft: "Ctrl", ControlRight: "CtrlRight", AltLeft: "Alt", AltRight: "AltRight", ShiftLeft: "Shift", ShiftRight: "ShiftRight", NumpadAdd: "NumpadAdd", NumpadSubtract: "NumpadSubtract", NumpadMultiply: "NumpadMultiply", NumpadDivide: "NumpadDivide", NumpadDecimal: "NumpadDecimal", NumpadEnter: "NumpadEnter" };
  function holdKeyFromCode(code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Numpad\d$/.test(code)) return code;
    if (/^F\d{1,2}$/.test(code)) return code;
    return HOLD_CODES[code] || null;
  }
  let holdRecording = false;
  function stopHoldRecording() { holdRecording = false; $("hvc-hold-cap").classList.remove("recording"); }
  $("hvc-hold-cap").addEventListener("click", (e) => {
    if (!app || holdRecording) return;
    e.stopPropagation();
    holdRecording = true;
    $("hvc-hold-cap").classList.add("recording");
    $("hvc-hold-cap").textContent = "Press a key or mouse button…";
  });
  document.addEventListener("keydown", (e) => {
    if (!holdRecording) return;
    e.preventDefault(); e.stopImmediatePropagation();
    stopHoldRecording();
    if (e.code === "Escape") { renderSettings(); return; }
    const key = holdKeyFromCode(e.code);
    if (!key) { renderSettings(); $("hvc-hold-msg").textContent = "That key can't be used. Try another."; return; }
    save({ voice: { holdKey: key } });
  }, true);
  document.addEventListener("mousedown", (e) => {
    if (!holdRecording || e.button === 0 || e.button === 2) return;
    e.preventDefault();
    stopHoldRecording();
    // Browser buttons: 1 middle, 3 back (Mouse 4), 4 forward (Mouse 5).
    const key = { 1: "Mouse3", 3: "Mouse4", 4: "Mouse5" }[e.button];
    if (key) save({ voice: { holdKey: key } }); else renderSettings();
  }, true);
  // Stop the side buttons from acting as Back/Forward while recording.
  document.addEventListener("mouseup", (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); }, true);

  // ---- News -------------------------------------------------------------------
  let newsLoaded = false;
  async function loadNews() {
    if (newsLoaded) return;
    const list = $("hvc-news-list");
    try {
      const data = await api("/api/site-updates?page=0");
      const updates = Array.isArray(data.updates) ? data.updates.slice(0, 12) : [];
      list.replaceChildren(...updates.map((u) => {
        const card = el("article", "hvc-item");
        const head = el("header");
        head.append(el("h3", "", u.title || "Update"), el("time", "", u.publishedAt ? new Date(u.publishedAt).toLocaleDateString("en-AU", { ...tz, day: "numeric", month: "short" }) : ""));
        card.append(head, el("p", "", u.summary || ""));
        return card;
      }));
      if (!updates.length) list.replaceChildren(el("p", "hvc-empty", "No published updates yet."));
      newsLoaded = true;
    } catch { list.replaceChildren(el("p", "hvc-empty", "Updates couldn't be loaded right now.")); }
  }

  // ---- Quests -----------------------------------------------------------------
  function questProgress(q) {
    if (Number.isFinite(q.thresholdSeconds)) return [Number(q.progressSeconds) || 0, q.thresholdSeconds];
    const cur = Number(q.progressCount ?? q.progressSeconds ?? q.progressGrowth ?? q.progressValue) || 0;
    const tgt = Number(q.targetCount ?? q.targetSeconds ?? q.targetGrowth ?? q.targetValue) || 1;
    return [cur, tgt];
  }
  async function loadQuests() {
    if (!me?.loggedIn) {
      $("hvc-quest-list").replaceChildren(el("p", "hvc-empty", "Sign in to see your quests."));
      $("hvc-quest-count").textContent = "–";
      return;
    }
    try {
      const r = await api("/api/quests");
      const all = [...(r.quests || []), ...(r.challenges || [])];
      const done = all.filter((q) => q.completed).length;
      $("hvc-quest-count").textContent = `${done} / ${all.length}`;
      $("hvc-quest-bar").style.width = pct(done, all.length);
      $("hvc-quests-done").textContent = `${done} / ${all.length}`;
      $("hvc-quests-boost").textContent = `+${Number(r.activeBoostPercent || 0)}%`;
      $("hvc-quests-streak").textContent = r.streak ? `${Number(r.streak.currentDays || 0)} days` : "–";
      $("hvc-quest-list").replaceChildren(...all.map((q) => {
        const [cur, tgt] = questProgress(q);
        const card = el("article", "hvc-item");
        const head = el("header");
        head.append(el("h3", "", q.title || q.name || "Quest"), el("span", "tag" + (q.completed ? " done" : ""), q.completed ? "Done" : (q.cadence || (q.metric ? "challenge" : "daily"))));
        const bar = el("div", "hvc-meter thin"); const fill = el("span"); fill.style.width = q.completed ? "100%" : pct(cur, tgt); bar.append(fill);
        card.append(head, el("p", "", q.description || ""), bar);
        return card;
      }));
      if (!all.length) $("hvc-quest-list").replaceChildren(el("p", "hvc-empty", "No quests right now."));
    } catch {
      $("hvc-quest-list").replaceChildren(el("p", "hvc-empty", "Quests couldn't be loaded right now."));
    }
  }

  // ---- Friends ----------------------------------------------------------------
  // Everything happens here: friends online, requests (accept, decline, cancel)
  // and finding players, so nobody has to open the website.
  const post = (path, body) => window.HDS.api(path, { method: "POST", body: JSON.stringify(body || {}) });
  function friendAlert(text, kind) {
    const a = $("hvc-friend-alert");
    a.hidden = !text; a.textContent = text || ""; a.dataset.kind = kind || "";
  }
  function person(user, sub, actions = []) {
    const li = el("li");
    li.append(el("i", user.online ? "on" : ""), el("span", "", user.username || "Player"));
    if (sub) li.append(el("small", "", sub));
    if (actions.length) {
      const box = el("span", "hvc-actions");
      for (const [label, fn, cls, ask] of actions) {
        const b = el("button", "hvc-mini-btn" + (cls ? " " + cls : ""), label);
        b.type = "button";
        b.addEventListener("click", async () => {
          // Removing a friend takes a second click.
          if (ask && b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = ask; setTimeout(() => { b.dataset.armed = ""; b.textContent = label; }, 4000); return; }
          b.disabled = true;
          try { await fn(); friendAlert(""); } catch (e) { friendAlert(e.message || "That didn't work.", "error"); }
          await loadFriends();
        });
        box.append(b);
      }
      li.append(box);
    }
    return li;
  }
  const lastSeen = (u) => {
    if (u.online) return "Online";
    const m = Math.floor((Date.now() - Number(u.lastSeenAt || 0)) / 60000);
    if (!u.lastSeenAt || m < 0) return "";
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
  };
  const fill = (id, items, empty) => $(id).replaceChildren(...(items.length ? items : [el("li", "hvc-empty", empty)]));
  async function loadFriends() {
    if (!me?.user?.steam_id) {
      fill("hvc-friends-online", [], "Sign in with Steam to see friends.");
      return;
    }
    try {
      const s = await api("/api/friends");
      const friends = Array.isArray(s.friends) ? s.friends : [];
      const incoming = Array.isArray(s.incoming) ? s.incoming : [];
      const outgoing = Array.isArray(s.outgoing) ? s.outgoing : [];
      const remove = (f) => ["Remove", () => window.HDS.api(`/api/friends/${encodeURIComponent(f.steamId)}`, { method: "DELETE" }), "quiet", "Click again to remove"];
      const message = (f) => ["Message", () => { openChat(f.steamId, f.username); }];
      fill("hvc-friends-online", friends.filter((f) => f.online).map((f) => person(f, "Online", dmOn ? [message(f)] : [])), friends.length ? "No friends online right now." : "Add friends to see them here.");
      fill("hvc-friends-all", friends.map((f) => person(f, lastSeen(f), dmOn ? [message(f), remove(f)] : [remove(f)])), "No friends yet. Find someone under Add a friend.");
      fill("hvc-friends-incoming", incoming.map((r) => person(r.user || {}, "", [
        ["Accept", () => post(`/api/friends/requests/${encodeURIComponent(r.requestId)}/accept`)],
        ["Decline", () => post(`/api/friends/requests/${encodeURIComponent(r.requestId)}/decline`), "quiet"],
      ])), "No requests waiting.");
      fill("hvc-friends-outgoing", outgoing.map((r) => person(r.user || {}, "Waiting", [
        ["Cancel", () => post(`/api/friends/requests/${encodeURIComponent(r.requestId)}/cancel`), "quiet"],
      ])), "You haven't asked anyone.");
      $("hvc-req-count").hidden = !incoming.length;
      $("hvc-req-count").textContent = String(incoming.length);
      requestCount = incoming.length;
      renderBadges();
    } catch {
      fill("hvc-friends-online", [], "Friends couldn't be loaded right now.");
    }
  }
  function showFtab(name) {
    for (const t of document.querySelectorAll("[data-ftab]")) t.classList.toggle("active", t.dataset.ftab === name);
    for (const p of document.querySelectorAll("[data-fpanel]")) p.hidden = p.dataset.fpanel !== name;
    friendAlert("");
    if (name === "messages") loadConvos();
  }
  for (const tab of document.querySelectorAll("[data-ftab]")) tab.addEventListener("click", () => showFtab(tab.dataset.ftab));

  // ---- Messages between friends (1.5.0) ----------------------------------------
  let requestCount = 0, unreadCount = 0, dmOn = false, chatWith = null, chatName = "", chatLastId = 0, chatBusy = false;
  function renderBadges() {
    const badge = $("hvc-friend-badge"), total = requestCount + unreadCount;
    badge.hidden = !total; badge.textContent = String(total || "");
    $("hvc-msg-count").hidden = !unreadCount; $("hvc-msg-count").textContent = String(unreadCount || "");
  }
  const timeShort = (iso) => {
    const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
    return d.toLocaleString("en-AU", today ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  };
  async function dmStatus() {
    try { dmOn = (await api("/api/direct-messages/status")).enabled === true; } catch { dmOn = false; }
    document.querySelector('[data-ftab="messages"]').hidden = !dmOn;
  }
  async function loadConvos() {
    if (!dmOn || !me?.user?.steam_id) {
      fill("hvc-convos", [], me?.user?.steam_id ? "Messages aren't switched on yet." : "Sign in with Steam to message friends.");
      return;
    }
    try {
      const r = await api("/api/direct-messages");
      unreadCount = Number(r.unread || 0); renderBadges();
      fill("hvc-convos", (r.conversations || []).map((c) => {
        const li = person(c.friend, `${c.last.fromMe ? "You: " : ""}${c.last.body.slice(0, 40)}`);
        li.classList.add("hvc-convo");
        li.classList.toggle("active", c.friend.steamId === chatWith);
        if (c.unread) li.append(el("em", "hvc-unread", String(c.unread)));
        li.tabIndex = 0;
        li.addEventListener("click", () => openChat(c.friend.steamId, c.friend.username));
        li.addEventListener("keydown", (e) => { if (e.key === "Enter") openChat(c.friend.steamId, c.friend.username); });
        return li;
      }), "No messages yet. Press Message next to a friend to start.");
    } catch { fill("hvc-convos", [], "Messages couldn't be loaded right now."); }
  }
  function openChat(steamId, name) {
    if (location.hash !== "#friends") location.hash = "friends";
    showFtab("messages");
    chatWith = steamId; chatName = name || "Friend"; chatLastId = -1;
    $("hvc-chat-name").textContent = chatName;
    $("hvc-chat-log").replaceChildren(el("p", "hvc-empty", "Loading…"));
    $("hvc-chat-form").hidden = false;
    loadChat().then(() => { loadConvos(); $("hvc-chat-input").focus(); });
  }
  async function loadChat() {
    if (!chatWith || chatBusy) return;
    chatBusy = true;
    try {
      const r = await api(`/api/direct-messages/${encodeURIComponent(chatWith)}`);
      if (r.friend?.steamId !== chatWith) return;
      $("hvc-chat-status").textContent = r.friend.online ? "Online" : "";
      $("hvc-chat-form").hidden = !r.canReply;
      const last = r.messages.length ? r.messages[r.messages.length - 1].id : 0;
      if (last === chatLastId) return;
      chatLastId = last;
      const log = $("hvc-chat-log");
      log.replaceChildren(...(r.messages.length ? r.messages.map((m) => {
        const b = el("div", "hvc-bubble" + (m.fromMe ? " mine" : ""));
        b.append(el("p", "", m.body), el("small", "", timeShort(m.at)));
        return b;
      }) : [el("p", "hvc-empty", `Say hello to ${chatName}.`)]));
      if (!r.canReply) log.append(el("p", "hvc-empty", "You can't reply: you're no longer friends."));
      log.scrollTop = log.scrollHeight;
    } catch (e) {
      $("hvc-chat-log").replaceChildren(el("p", "hvc-empty", e.message || "This conversation couldn't be loaded."));
    } finally { chatBusy = false; }
  }
  $("hvc-chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("hvc-chat-input"), body = input.value.trim();
    if (!body || !chatWith) return;
    const btn = e.target.querySelector("button"); btn.disabled = true;
    try {
      await window.HDS.api(`/api/direct-messages/${encodeURIComponent(chatWith)}`, { method: "POST", body: JSON.stringify({ body }) });
      input.value = "";
      await loadChat(); loadConvos();
    } catch (err) { friendAlert(err.message || "That message didn't send.", "error"); }
    finally { btn.disabled = false; input.focus(); }
  });
  $("hvc-chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("hvc-chat-form").requestSubmit(); }
  });
  // While the conversation is on screen, check for replies every 5 s.
  setInterval(() => {
    if (document.hidden || $("section-friends").hidden || document.querySelector('[data-fpanel="messages"]').hidden) return;
    loadChat(); if (Date.now() % 15000 < 5000) loadConvos();
  }, 5000);
  if (app?.onOpenSection) app.onOpenSection((name) => {
    if (!SECTIONS.includes(name)) return;
    location.hash = name;
    if (name === "friends" && dmOn) showFtab("messages");
  });

  // ---- Pack voice: hear your website group anywhere (both must switch it on) ----
  async function loadPack() {
    const box = $("hvc-pack");
    if (!me?.user?.steam_id) { $("hvc-pack-card").hidden = true; return; }
    let r;
    try { r = await api("/api/voice/pack"); } catch { $("hvc-pack-card").hidden = true; return; }
    $("hvc-pack-card").hidden = false;
    box.checked = Boolean(r.enabled);
    box.disabled = !r.group && !r.enabled;
    $("hvc-pack-note").textContent = !r.group
      ? "Join a website group first. Group members who also switch this on hear you anywhere on the map."
      : `Group: ${r.group.name}. ${r.matesOn === 1 ? "1 other member has" : `${r.matesOn} other members have`} pack voice on. You hear each other anywhere on the map; everyone else still needs to be nearby.`;
  }
  $("hvc-pack").addEventListener("change", async (e) => {
    e.target.disabled = true;
    try { await window.HDS.api("/api/voice/pack", { method: "POST", body: JSON.stringify({ enabled: e.target.checked }) }); } catch { /* reload shows the real value */ }
    loadPack();
  });

  // ---- Death recaps (My Dinosaur, and a card on the dashboard after a death) ----
  const recapKey = (r) => String(r.occurredAt || "");
  async function fetchRecaps() {
    if (!me?.user?.steam_id || !Number.isSafeInteger(me.user.id)) return null;
    const cap = await api("/api/death-recaps/capabilities").catch(() => null);
    if (!cap?.enabled) return null;
    const binding = `${me.user.id}:${me.user.steam_id}`;
    const r = await window.HDS.api("/api/death-recaps", { cache: "no-store", headers: { "X-Death-Recap-Actor": binding } });
    return Array.isArray(r.recaps) ? r.recaps : [];
  }
  function recapLine(r) {
    const by = r.attackerName ? `${r.attackerName}${r.attackerSpecies ? " (" + r.attackerSpecies + ")" : ""}` : r.attackerSpecies || "";
    return {
      title: by ? `Killed by ${by}` : `Your ${r.victimSpecies || "dinosaur"} died`,
      detail: [r.victimSpecies, r.growth != null ? `${growthPct(r.growth)}% grown` : "", r.location, r.survivalSeconds != null ? `lived ${lived(r.survivalSeconds)}` : "", when(r.occurredAt)].filter(Boolean).join(" · "),
    };
  }
  function lived(sec) {
    const m = Math.round(Number(sec) / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }
  async function loadRecaps() {
    const box = $("hvc-recaps");
    let recaps;
    try { recaps = await fetchRecaps(); } catch { box.replaceChildren(el("p", "hvc-empty", "Death recaps couldn't be loaded right now.")); return; }
    $("hvc-recaps-card").hidden = recaps === null;
    if (!recaps) return;
    box.replaceChildren(...(recaps.length ? recaps.slice(0, 5).map((r) => {
      const t = recapLine(r), item = el("article", "hvc-item");
      const head = el("header"); head.append(el("h3", "", t.title));
      item.append(head, el("p", "", t.detail));
      const fight = window.HVFightRecap?.render(r.fight);
      if (fight) item.append(fight);
      return item;
    }) : [el("p", "hvc-empty", "No deaths recorded recently. Stay alive out there.")]));
  }
  // When your dinosaur leaves the server snapshot, check for a fresh recap.
  let wasInGame = false, recapTimer = null;
  function watchForDeath(inGame) {
    if (wasInGame && !inGame && !recapTimer) recapTimer = setTimeout(showLatestDeath, 20000);
    wasInGame = inGame;
  }
  async function showLatestDeath() {
    recapTimer = null;
    let recaps; try { recaps = await fetchRecaps(); } catch { return; }
    const r = recaps && recaps[0];
    if (!r || Date.now() - Date.parse(r.occurredAt) > 15 * 60000) return;
    if (localStorage.getItem("hv-death-seen") === recapKey(r)) return;
    const t = recapLine(r);
    $("hvc-death-title").textContent = t.title; $("hvc-death-detail").textContent = t.detail;
    $("hvc-death").hidden = false; $("hvc-death").dataset.key = recapKey(r);
  }
  $("hvc-death-close").addEventListener("click", () => {
    try { localStorage.setItem("hv-death-seen", $("hvc-death").dataset.key || ""); } catch {}
    $("hvc-death").hidden = true;
  });
  $("hvc-friend-search").addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = $("hvc-friend-q").value.trim();
    if (q.length < 2) return;
    try {
      const r = await api(`/api/friends/search?q=${encodeURIComponent(q)}`);
      const results = Array.isArray(r.results) ? r.results : [];
      fill("hvc-friend-results", results.map((u) => {
        const rel = u.relationship;
        if (rel === "friend") return person(u, "Friends");
        if (rel === "outgoing") return person(u, "Request sent");
        if (rel === "incoming") return person(u, "Wants to be friends", [["Accept", () => post(`/api/friends/requests/${encodeURIComponent(u.requestId)}/accept`)]]);
        if (rel === "blocked") return person(u, "Blocked");
        return person(u, "", [["Add friend", async () => { await post("/api/friends/requests", { steamId: u.steamId }); friendAlert(`Request sent to ${u.username || "that player"}.`, "ok"); $("hvc-friend-search").requestSubmit(); }]]);
      }), "Nobody found with that name.");
    } catch (err) { friendAlert(err.message || "Search failed.", "error"); }
  });

  // ---- Valley Coin and daily bonus (dashboard) ---------------------------------
  async function loadCoins() {
    const card = $("hvc-coins"), btn = $("hvc-bonus-btn");
    if (!me?.user?.steam_id) { card.hidden = true; return; }
    card.hidden = false;
    try {
      const w = await api("/api/wallet");
      $("hvc-coin-balance").textContent = Number(w?.balance || 0).toLocaleString("en-AU");
    } catch { $("hvc-coin-balance").textContent = "–"; }
    try {
      const b = await api("/api/daily-bonus");
      btn.disabled = Boolean(b.claimed);
      btn.textContent = b.claimed ? "Claimed today" : "Roll daily bonus";
      $("hvc-bonus-note").textContent = b.claimed ? "Come back tomorrow." : "Free Valley Coin once a day.";
    } catch { btn.disabled = true; btn.textContent = "Daily bonus"; $("hvc-bonus-note").textContent = "Unavailable right now."; }
  }
  $("hvc-bonus-btn").addEventListener("click", async () => {
    const btn = $("hvc-bonus-btn");
    btn.disabled = true;
    btn.textContent = "Rolling…";
    try {
      const r = await window.HDS.api("/api/daily-bonus/claim", { method: "POST" });
      btn.textContent = `+${Number(r.amount || 0).toLocaleString("en-AU")} Valley Coin`;
      if (r.wallet && Number.isFinite(Number(r.wallet.balance))) $("hvc-coin-balance").textContent = Number(r.wallet.balance).toLocaleString("en-AU");
      $("hvc-bonus-note").textContent = "Come back tomorrow.";
    } catch (err) {
      $("hvc-bonus-note").textContent = err.message || "Couldn't claim right now.";
      setTimeout(loadCoins, 3000);
    }
  });

  // ---- My Dinosaur: Dino Care (#32) and stored dinosaurs ----------------------
  const CARE_BLURB = { heal: "Restore your dinosaur to full health.", unstuck: "Lift your dinosaur out of terrain to the nearest clear spot." };
  let care = null, carePick = null, careBusy = false;
  const mins = (sec) => { const m = Math.ceil((Number(sec) || 0) / 60); return m <= 1 ? "under a minute" : m + " minutes"; };
  function careWhy(s) {
    if (s.reason === "cooldown") return `On cooldown for ${mins(s.cooldown?.remainingSeconds)}.`;
    if (s.reason === "recent_combat") return `Recent fight: wait ${mins(care.combatLock?.remainingSeconds)}.`;
    if (s.reason === "insufficient_funds") return "Not enough Valley Coin.";
    if (s.reason === "in_flight") return "Your last request is still being processed.";
    return "Not available right now.";
  }
  function renderCare(message) {
    const box = $("hvc-care-buttons");
    box.replaceChildren();
    $("hvc-care-confirm").hidden = true;
    if (!care) return;
    $("hvc-care-status").textContent = message || (careBusy ? "Sending to the game server…" : `Balance: ${Number(care.balance || 0).toLocaleString("en-AU")} Valley Coin. Charged only if it works.`);
    for (const [key, s] of Object.entries(care.services || {})) {
      const blurb = s.blurb || CARE_BLURB[key] || "";
      const b = el("button", "hvc-button", `${s.label} · ${Number(s.cost || 0).toLocaleString("en-AU")} VC`);
      b.type = "button";
      b.disabled = careBusy || !s.eligible;
      b.title = s.eligible ? blurb : careWhy(s);
      b.addEventListener("click", () => {
        carePick = key;
        $("hvc-care-question").textContent = `${blurb || s.label} This costs ${Number(s.cost || 0).toLocaleString("en-AU")} Valley Coin, refunded if it doesn't work.`;
        $("hvc-care-confirm").hidden = false;
      });
      const wrap = el("div");
      wrap.append(b, el("p", "hvc-note", s.eligible ? blurb : careWhy(s)));
      box.append(wrap);
    }
  }
  $("hvc-care-yes").addEventListener("click", async () => {
    if (!carePick || careBusy) return;
    careBusy = true; renderCare();
    try {
      const r = await window.HDS.api("/api/dino-care", { method: "POST", body: JSON.stringify({ service: carePick, confirm: true }) });
      careBusy = false; care = r.state || care; renderCare(r.request?.message || "Done.");
      loadCoins();
    } catch (err) {
      careBusy = false;
      await loadCare();
      $("hvc-care-status").textContent = err.message || "Dino Care failed.";
    }
  });
  $("hvc-care-no").addEventListener("click", () => { $("hvc-care-confirm").hidden = true; carePick = null; });
  async function loadCare() {
    if (!me?.user?.steam_id) { care = null; $("hvc-care-status").textContent = "Sign in with Steam to use Dino Care."; $("hvc-care-buttons").replaceChildren(); return; }
    try {
      care = await api("/api/dino-care");
      if (!care.enabled) { $("hvc-care-status").textContent = "Dino Care is switched off on the server right now."; care = null; $("hvc-care-buttons").replaceChildren(); return; }
      renderCare();
    } catch { care = null; $("hvc-care-status").textContent = "Dino Care couldn't be loaded right now."; }
  }
  let storedDinos = [];
  async function loadStored() {
    const list = $("hvc-stored-list");
    if (!me?.user?.steam_id) { list.replaceChildren(el("p", "hvc-empty", "Sign in with Steam to see your stored dinosaurs.")); return; }
    try {
      const dinos = await api("/api/mydinos");
      storedDinos = Array.isArray(dinos) ? dinos : [];
      const rows = storedDinos.slice(0, 30).map((d) => {
        const card = el("article", "hvc-item");
        const head = el("header");
        head.append(el("h3", "", `${d.species || "Dinosaur"}${d.isPrime ? " · Prime" : ""}`), el("span", "tag", d.gender || ""));
        const growth = Number.isFinite(Number(d.growth)) ? `${growthPct(d.growth)}% grown` : "";
        const stored = d.capturedAt ? `stored ${new Date(d.capturedAt).toLocaleDateString("en-AU", { ...tz, day: "numeric", month: "short" })}` : "";
        card.append(head, el("p", "", [growth, stored, d.slot ? `slot ${d.slot}` : ""].filter(Boolean).join(" · ")));
        return card;
      });
      list.replaceChildren(...(rows.length ? rows : [el("p", "hvc-empty", "No stored dinosaurs. Store one in game and it shows here.")]));
    } catch { list.replaceChildren(el("p", "hvc-empty", "Stored dinosaurs couldn't be loaded right now.")); }
  }
  // Gifts and swaps that still need an answer, and swaps waiting for the other player.
  const tradeDino = (d) => (d ? [d.species || "Dinosaur", `${growthPct(d.growth)}%`, d.gender, d.isPrime ? "Prime" : "", ...(d.mutationList || [])].filter(Boolean).join(" · ") : "nothing yet");
  async function answerTrade(path, body, question, done) {
    if (question && !confirm(question)) return;
    const note = $("hvc-trades-note");
    for (const b of $("hvc-trades").querySelectorAll("button")) b.disabled = true;
    note.textContent = "Sending…";
    try {
      const r = await window.HDS.api(path, { method: "POST", body: JSON.stringify(body) });
      note.textContent = r.pending ? r.error : done;
    } catch (err) { note.textContent = err.message || "That didn't work."; }
    loadTrades(); loadStored();
  }
  function tradeCard(title, lines, buttons) {
    const card = el("article", "hvc-item");
    card.append(el("h3", "", title), ...lines.map((line) => el("p", "", line)));
    if (buttons.length) {
      const row = el("div", "hvc-row-gap");
      for (const [label, run] of buttons) { const b = el("button", "hvc-button", label); b.type = "button"; b.addEventListener("click", run); row.append(b); }
      card.append(row);
    }
    return card;
  }
  function swapCard(swap) {
    const path = `/api/dino-swaps/${encodeURIComponent(swap.id)}`;
    const lines = [`You give: ${tradeDino(swap.give)}`, `You get: ${tradeDino(swap.get)}`];
    const stop = [swap.started ? "Stop" : "Decline", () => answerTrade(`${path}/stop`, {}, "Stop this swap? Each dinosaur goes back to its owner.", "Stopped. Each dinosaur went back to its owner.")];
    if (swap.status === "proposed" && swap.started) {
      return tradeCard(`Swap with ${swap.player}`, lines, [["Agree to swap", () => answerTrade(`${path}/agree`, { offerId: swap.get.offerId, confirm: true },
        `Swap your ${tradeDino(swap.give)} for ${swap.player}'s ${tradeDino(swap.get)}? This can't be undone.`, "Swapped. It's in your storage.")], stop]);
    }
    if (swap.status === "open" && !swap.started) {
      const pick = el("select");
      const free = storedDinos.filter((d) => d.slot);
      for (const d of free) { const o = el("option", "", tradeDino(d)); o.value = d.slot; o.selected = d.species === swap.wantedSpecies; pick.append(o); }
      const requestId = crypto.randomUUID();
      const card = tradeCard(`${swap.player} wants to swap`, [`You get: ${tradeDino(swap.get)}`, `They want: ${swap.wantedSpecies || "any dinosaur"}`],
        [...(free.length ? [["Offer this one", () => answerTrade(`${path}/offer`, { slot: pick.value, requestId, confirm: true }, "", `Offered. The swap happens when ${swap.player} agrees.`)]] : []), stop]);
      if (free.length) { const label = el("label", "hvc-field", "Your dinosaur "); label.append(pick); card.querySelector(".hvc-row-gap").before(label); }
      return card;
    }
    const waiting = ["open", "proposed"].includes(swap.status);
    return tradeCard(`Swap with ${swap.player}`, [...lines, waiting ? `Waiting for ${swap.player}.` : "Waiting for the game to finish moving it."], waiting ? [stop] : []);
  }
  async function loadTrades() {
    if (!me?.user?.steam_id) { $("hvc-trades-card").hidden = true; return; }
    const [gifts, swaps] = await Promise.all([api("/api/dino-gifts").catch(() => null), api("/api/dino-swaps").catch(() => null)]);
    const cards = [
      ...(gifts?.incoming || []).filter((g) => g.status === "pending").map((g) => tradeCard(`${g.player} sent you a gift`, [tradeDino(g.dino)], ["accept", "decline"].map((decision) => [
        decision === "accept" ? "Accept" : "Decline",
        () => answerTrade(`/api/dino-gifts/${encodeURIComponent(g.id)}/${decision}`, {}, decision === "decline" ? "Decline this gift? The dinosaur goes back to your friend." : "", decision === "accept" ? "Accepted. It's in your storage." : "Declined."),
      ]))),
      ...(swaps?.swaps || []).filter((s) => !["done", "returned"].includes(s.status)).map(swapCard),
    ];
    $("hvc-trades").replaceChildren(...cards);
    $("hvc-trades-card").hidden = !cards.length && !$("hvc-trades-note").textContent;
  }
  // The swap card offers your stored dinosaurs, so those load first.
  function loadDinos() { $("hvc-trades-note").textContent = ""; loadCare(); loadStored().then(loadTrades); }

  // ---- Events (Discord scheduled events) --------------------------------------
  async function loadEvents() {
    const list = $("hvc-events-list");
    try {
      const data = await api("/api/events");
      const now = Date.now();
      const events = (Array.isArray(data.events) ? data.events : [])
        .filter((e) => e && e.title && !["completed", "cancelled"].includes(e.status))
        .map((e) => ({ ...e, at: Date.parse(e.startTime), end: e.endTime ? Date.parse(e.endTime) : null }))
        .filter((e) => Number.isFinite(e.at) && (!e.end || e.end >= now) && e.at <= now + 14 * 86400000)
        .sort((a, b) => a.at - b.at)
        .slice(0, 20);
      list.replaceChildren(...events.map((e) => {
        const card = el("article", "hvc-item");
        const head = el("header");
        const live = e.at <= now;
        const when = live ? "Live now" : new Date(e.at).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
        head.append(el("h3", "", e.title), el("time", live ? "tag done" : "", when));
        card.append(head);
        if (e.description) card.append(el("p", "", String(e.description).slice(0, 280)));
        if (typeof e.url === "string" && /^https:\/\//.test(e.url)) {
          const a = el("a", "hvc-button hvc-ext", "Interested? Open on Discord ↗");
          a.href = e.url; a.target = "_blank"; a.rel = "noopener";
          card.append(a);
        }
        return card;
      }));
      if (!events.length) list.replaceChildren(el("p", "hvc-empty", "No events scheduled in the next two weeks."));
    } catch { list.replaceChildren(el("p", "hvc-empty", "Events couldn't be loaded right now.")); }
  }

  // ---- Territory Wars (app 1.7.0) ---------------------------------------------
  // Reads /api/territory-wars/companion: the same snapshot and presence rules the
  // war runtime uses, so "Counting" here means counting on the server.
  let tw = null, twAt = 0, twBusy = false, twEditing = null, twConfirm = null;
  const mmss = (ms) => {
    if (!Number.isFinite(ms)) return "";
    const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(sec).padStart(2, "0")}`;
  };
  const until = (iso) => (iso ? Date.parse(iso) - Date.now() : NaN);
  const twPost = (path, body) => window.HDS.api(path, { method: "POST", body: JSON.stringify(body || {}) });

  async function loadTerritory() {
    if (twBusy) return;
    twBusy = true;
    try {
      tw = await api("/api/territory-wars/companion");
      twAt = Date.now();
    } catch (e) {
      tw = { error: e.status || true, message: e.message };
    } finally { twBusy = false; }
    renderTerritory();
  }

  function twClock() {
    if (!tw || !tw.window) return;
    const w = tw.window;
    if (w.open) { $("hvc-tw-clock-label").textContent = "WINDOW CLOSES IN"; $("hvc-tw-clock").textContent = w.currentEnd ? mmss(until(w.currentEnd)) : "–"; }
    else { $("hvc-tw-clock-label").textContent = "NEXT WAR WINDOW IN"; $("hvc-tw-clock").textContent = mmss(until(w.nextStart)); }
    for (const n of document.querySelectorAll("[data-tw-until]")) n.textContent = mmss(until(n.dataset.twUntil));
    const age = tw.position && tw.position.checkedAt ? Math.round((Date.now() - Date.parse(tw.position.checkedAt)) / 1000) : null;
    const ageEl = $("hvc-tw-age");
    if (ageEl) ageEl.textContent = age === null ? "" : `Server checked positions ${age < 2 ? "just now" : age + " s ago"}.`;
  }

  function twMap() {
    const map = $("hvc-tw-map");
    map.querySelector("svg")?.remove();
    map.querySelectorAll(".dot").forEach((d) => d.remove());
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 1000 1000");
    svg.setAttribute("preserveAspectRatio", "none");
    for (const z of tw.zones || []) {
      if (!z.map) continue;
      const cls = z.attack ? "fight" : z.holder && z.holder.mine ? "mine" : z.holder ? "held" : "open";
      const ring = document.createElementNS(NS, "circle");
      ring.setAttribute("cx", z.map.left * 1000); ring.setAttribute("cy", z.map.top * 1000); ring.setAttribute("r", Math.max(6, z.map.battlefieldRadius * 1000));
      ring.setAttribute("class", "bf " + cls);
      const claim = document.createElementNS(NS, "circle");
      claim.setAttribute("cx", z.map.left * 1000); claim.setAttribute("cy", z.map.top * 1000); claim.setAttribute("r", Math.max(3, z.map.claimRadius * 1000));
      claim.setAttribute("class", "claim " + cls);
      const label = document.createElementNS(NS, "text");
      label.setAttribute("x", z.map.left * 1000); label.setAttribute("y", z.map.top * 1000 - Math.max(10, z.map.battlefieldRadius * 1000) - 6);
      label.textContent = z.name;
      svg.append(ring, claim, label);
    }
    map.append(svg);
    const p = tw.position && tw.position.map;
    if (p) { const d = el("div", "dot me"); d.style.left = p.left * 100 + "%"; d.style.top = p.top * 100 + "%"; d.title = "You (server position)"; map.append(d); }
  }

  function twYou() {
    const zones = tw.zones || [];
    const pos = tw.position || {};
    // The zone that matters most: where you count, else where you fight, else the nearest.
    const near = zones.filter((z) => z.me).sort((a, b) => a.me.distanceMetres - b.me.distanceMetres)[0];
    const focus = zones.find((z) => z.standing.counting) || zones.find((z) => z.side === "attacker" || z.side === "defender") || near || null;
    const card = $("hvc-tw-you");
    card.dataset.state = focus && focus.standing.counting ? "counting" : focus && focus.standing.inClaim ? "inside" : "out";
    if (!pos.serverOnline) { $("hvc-tw-you-title").textContent = "Server offline"; $("hvc-tw-you-reason").textContent = "Nothing counts while the server is down."; }
    else if (!pos.seen) { $("hvc-tw-you-title").textContent = "Not seen in game"; $("hvc-tw-you-reason").textContent = "The server can't see your dinosaur. Join Hollow Valley, then wait for the next position check."; }
    else if (focus) {
      $("hvc-tw-you-title").textContent = focus.standing.counting ? `Counting at ${focus.name}` : focus.standing.inClaim ? `Inside ${focus.name}` : `Outside ${focus.name}`;
      $("hvc-tw-you-reason").textContent = focus.standing.reason;
    }
    const meta = [];
    if (near) meta.push(`${near.me.distanceMetres} m from the centre of ${near.name} (claim circle ${near.claimRadiusMetres} m).`);
    $("hvc-tw-you-meta").replaceChildren(document.createTextNode(meta.join(" ") + " "), el("span", "", ""));
    $("hvc-tw-you-meta").lastChild.id = "hvc-tw-age";
    const g = tw.group;
    $("hvc-tw-group").textContent = g ? `Group: ${g.tag ? "[" + g.tag + "] " : ""}${g.name}${g.owner ? " (you lead it)" : ""}${g.tagReady ? "" : ". Set a 2 to 6 letter group tag on the website before you can fight."}` : "You're not in a group. Join or make one on the website Groups page to fight.";
  }

  function twZone(z) {
    const card = el("article", "hvc-item hvc-tw-zone");
    if (z.attack) card.classList.add("fight");
    if (z.holder && z.holder.mine) card.classList.add("mine");
    const head = el("header");
    head.append(el("h3", "", z.name));
    const tag = el("span", "tag", z.attack ? (z.attack.status === "warning" ? "Attack declared" : z.attack.claim ? "Being claimed" : "Under attack") : z.protectedUntil ? "Protected" : z.holder ? "Held" : "Unclaimed");
    head.append(tag);
    card.append(head);
    card.append(el("p", "", z.holder ? `Held by ${z.holder.label}${z.holder.mine ? " (your group)" : ""}` : "Nobody holds it yet. A group's lineup standing in the claim circle during a war window claims it."));

    if (z.attack) {
      const bar = el("div", "hvc-tw-bar");
      const fill = el("span"); fill.style.width = `${Math.max(0, Math.min(100, z.control.challenger))}%`;
      bar.append(fill);
      const legend = el("div", "hvc-tw-legend");
      legend.append(el("span", "", `${z.attack.attacker || "Attacker"} ${z.control.challenger}%`), el("span", "", z.holder ? `${z.holder.label} ${z.control.holder}%` : "Capture at 100%"));
      card.append(bar, legend);
      const line = el("p", "hvc-tw-timer");
      if (z.attack.status === "warning" && z.attack.warningEndsAt) {
        line.append("Attack starts in ");
        const b = el("b"); b.dataset.twUntil = z.attack.warningEndsAt; line.append(b);
      } else if (z.attack.controlMovesAt && until(z.attack.controlMovesAt) > 0) {
        line.append("Attackers are in the circle. Control starts moving in ");
        const b = el("b"); b.dataset.twUntil = z.attack.controlMovesAt; line.append(b);
      } else if (z.attack.controlMovesAt) {
        line.textContent = z.direction === "attackers" ? `Attackers gaining${z.ratePerMinute ? ` (${z.ratePerMinute}/min)` : ""}${z.etaMinutes ? `, about ${z.etaMinutes} min to capture` : ""}.`
          : z.direction === "defenders" ? "Defenders pushing control back." : "Control is holding steady.";
      } else line.textContent = `Waiting for ${tw.rules.minFighters} attacking lineup fighter${tw.rules.minFighters === 1 ? "" : "s"} to stand in the claim circle.`;
      card.append(line);
      if (z.side && z.mySideCount !== null) card.append(el("p", "hvc-tw-side", `Your side: ${z.mySideCount} fighter${z.mySideCount === 1 ? "" : "s"} in the circle (${z.side === "defender" ? "defending" : "attacking"}).`));
    } else if (z.protectedUntil) {
      const line = el("p", "hvc-tw-timer"); line.append("Protected for "); const b = el("b"); b.dataset.twUntil = z.protectedUntil; line.append(b); card.append(line);
    }

    // Your standing in this zone.
    if (z.side || z.inLineup) {
      const you = el("p", "hvc-tw-standing " + (z.standing.counting ? "on" : ""), (z.standing.counting ? "✔ " : "") + z.standing.reason);
      card.append(you);
    }

    // Lineup
    if (tw.group) {
      const lu = el("div", "hvc-tw-lineup");
      lu.append(el("small", "", `YOUR LINEUP (${z.lineup.length}/${tw.rules.lineupCap})`));
      if (!z.lineup.length) lu.append(el("span", "hvc-tw-chip none", "Nobody picked"));
      for (const r of z.lineup) lu.append(el("span", "hvc-tw-chip" + (r.active ? "" : " wait") + (r.me ? " me" : ""), r.name + (r.active ? "" : " (soon)")));
      card.append(lu);
    }

    const actions = el("div", "hvc-row-gap");
    if (tw.group && tw.group.owner) {
      const edit = el("button", "hvc-mini-btn quiet", twEditing === z.key ? "Close lineup" : "Pick lineup");
      edit.type = "button";
      edit.addEventListener("click", () => { twEditing = twEditing === z.key ? null : z.key; renderTerritory(); });
      actions.append(edit);
      if (z.canDeclare) {
        const armed = twConfirm === z.key;
        const dec = el("button", "hvc-mini-btn" + (armed ? " danger" : ""), armed ? `Confirm attack on ${z.name}` : "Declare attack");
        dec.type = "button";
        dec.addEventListener("click", async () => {
          if (!armed) { twConfirm = z.key; renderTerritory(); setTimeout(() => { if (twConfirm === z.key) { twConfirm = null; renderTerritory(); } }, 6000); return; }
          twConfirm = null; dec.disabled = true;
          try { await twPost("/api/territory-wars/attack-declare", { territoryKey: z.key }); twMessage(`Attack declared on ${z.name}. The 5 minute warning has started.`); }
          catch (e) { twMessage(e.message, true); }
          loadTerritory();
        });
        actions.append(dec);
      }
    }
    if (z.inLineup) {
      const sit = el("button", "hvc-mini-btn quiet", "Sit out");
      sit.type = "button"; sit.title = "Take yourself out of this zone's lineup";
      sit.addEventListener("click", async () => {
        sit.disabled = true;
        try { await twPost("/api/territory-wars/lineup/leave", { territoryKey: z.key }); twMessage(`You left the ${z.name} lineup.`); }
        catch (e) { twMessage(e.message, true); }
        loadTerritory();
      });
      actions.append(sit);
    }
    if (actions.childElementCount) card.append(actions);

    if (twEditing === z.key && tw.group && tw.group.owner) card.append(twLineupForm(z));
    return card;
  }

  function twLineupForm(z) {
    const form = el("form", "hvc-tw-form");
    const picked = new Set(z.lineup.map((r) => r.steamId).filter(Boolean));
    for (const m of tw.group.members) {
      const label = el("label", "hvc-check");
      const box = el("input"); box.type = "checkbox"; box.value = m.steamId; box.checked = picked.has(m.steamId);
      label.append(box, document.createTextNode(" " + m.name));
      form.append(label);
    }
    const note = el("p", "hvc-tw-meta", `Up to ${tw.rules.lineupCap}. Players added while a fight is live wait ${tw.rules.liveSubstitutionMinutes} minutes before they count.`);
    const save = el("button", "hvc-primary", "Save lineup"); save.type = "submit";
    form.append(note, save);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const steamIds = [...form.querySelectorAll("input:checked")].map((b) => b.value);
      if (steamIds.length > tw.rules.lineupCap) { twMessage(`Pick at most ${tw.rules.lineupCap}.`, true); return; }
      save.disabled = true;
      try { await twPost("/api/territory-wars/lineup", { territoryKey: z.key, steamIds }); twEditing = null; twMessage(`${z.name} lineup saved.`); }
      catch (err) { twMessage(err.message, true); save.disabled = false; return; }
      loadTerritory();
    });
    return form;
  }

  let twMsg = null;
  function twMessage(text, bad) { twMsg = { text, bad, at: Date.now() }; renderTerritory(); }

  function renderTerritory() {
    if (!tw) return;
    const off = $("hvc-tw-off"), body = $("hvc-tw-body");
    if (tw.error || tw.enabled === false) {
      body.hidden = true; off.hidden = false;
      off.textContent = tw.error === 401 || !me?.loggedIn ? "Sign in with Steam to see Territory Wars."
        : tw.error === 403 || tw.error === 404 || tw.enabled === false ? "Territory Wars isn't open to players yet. Watch the war feed on Discord."
        : "Territory Wars is unavailable right now. Trying again shortly.";
      $("hvc-tw-window-title").textContent = "Territory Wars";
      $("hvc-tw-window-detail").textContent = "";
      $("hvc-tw-clock-label").textContent = ""; $("hvc-tw-clock").textContent = "";
      return;
    }
    off.hidden = true; body.hidden = false;
    const w = tw.window;
    $("hvc-tw-window").dataset.open = w.open ? "1" : "0";
    $("hvc-tw-window-title").textContent = w.open ? "War window open" : "Zones are safe right now";
    $("hvc-tw-window-detail").textContent = `War windows: ${w.summary}. Control moves only inside a window.`;
    twYou();
    twMap();
    const list = $("hvc-tw-zones");
    const kids = [];
    if (twMsg && Date.now() - twMsg.at < 8000) kids.push(el("p", "hvc-tw-msg" + (twMsg.bad ? " bad" : ""), twMsg.text));
    // Fights first, then your zones, then the rest.
    const rank = (z) => (z.attack && z.side ? 0 : z.attack ? 1 : z.holder && z.holder.mine ? 2 : 3);
    for (const z of [...tw.zones].sort((a, b) => rank(a) - rank(b))) kids.push(twZone(z));
    // Keep an open lineup form (with its ticks) across the 5 s refresh.
    if (twEditing && list.querySelector("form")) return twClock();
    list.replaceChildren(...kids);
    const log = $("hvc-tw-log");
    log.replaceChildren(...(tw.log || []).slice(0, 8).map((row) => {
      const li = el("li");
      li.append(el("time", "", new Date(row.createdAt.replace(" ", "T") + (/[zZ+]/.test(row.createdAt.slice(10)) ? "" : "Z")).toLocaleString("en-AU", { ...tz, weekday: "short", hour: "numeric", minute: "2-digit" })), el("span", "", row.message));
      return li;
    }));
    if (!log.childElementCount) log.append(el("li", "hvc-empty", "Nothing yet."));
    twClock();
  }
  // Fast while the tab is open (a fight moves every 15 s), the clocks every second.
  setInterval(() => { if (!document.hidden && !$("section-territory").hidden && Date.now() - twAt > 4500) loadTerritory(); }, 1000);
  setInterval(() => { if (!document.hidden && !$("section-territory").hidden) twClock(); }, 1000);

  // ---- Start ------------------------------------------------------------------
  // Positions come from a feed of about one sample a second, so the minimap polls
  // every 2 s while the dashboard is showing; everything else every 30 s.
  let gameBusy = false;
  async function gameTick() {
    if (document.hidden || gameBusy || $("section-dashboard").hidden && $("section-overlay").hidden) return;
    gameBusy = true;
    try { await loadGame(); } finally { gameBusy = false; }
  }
  (async () => {
    showSection();
    renderVoice();
    renderOverlay();
    await loadProfile();
    if (me?.territoryWarsVisible && location.hash === "#territory") showSection();
    await dmStatus();
    await Promise.allSettled([loadSummary(), loadGame(), loadQuests(), loadFriends(), loadCoins()]);
    if (!$("section-dinos").hidden) loadDinos();
    if (!$("section-voice").hidden) loadPack();
    if (!$("section-friends").hidden) loadFriends();
    setInterval(gameTick, 2000);
    setInterval(() => { if (!document.hidden) loadSummary(); }, 30000);
    setInterval(() => { if (!document.hidden) loadQuests(); }, 60000);
  })();
})();

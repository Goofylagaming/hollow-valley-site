// Console: World rules and fair play (Roadmap 2 #35 #38 #39 #42 #43 #44 #45 #46 #48).
(() => {
  const { api, el, when, say } = window.HVConsole;
  const $ = (id) => document.getElementById(id);
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  DAYS.forEach((d, i) => $("arena-form").elements.weekday.append(el("option", { value: String(i) }, d)));
  const post = (path, body = {}) => api(path, { method: "POST", body });
  const act = (msgId, fn) => async (...args) => { try { await fn(...args); say($(msgId), "Saved.", true); await load(); } catch (e) { say($(msgId), e.message); } };
  const tag = (on, label) => el("span", { class: "tag " + (on ? "on" : "off") }, `${label}: ${on ? "on" : "off"}`);

  function renderSwitches(s) {
    const list = [["afk", "AFK checks (AFK_CHECKS_ENABLED)"], ["cheats", "Cheat flags (CHEAT_FLAGS_ENABLED)"], ["damageLog", "Damage log (DAMAGE_LOG_ENABLED)"],
      ["zones", "Zones (ZONES_ENABLED)"], ["caps", "Species caps (SPECIES_CAPS_ENABLED)"], ["capsEnforce", "Remove over-cap dinos (SPECIES_CAPS_ENFORCE)"],
      ["spawn", "Spawn choice (SPAWN_CHOICE_ENABLED)"], ["prime", "Prime goals (PRIME_GOALS_ENABLED)"], ["arena", "Arena Nights (ARENA_NIGHTS_ENABLED)"],
      ["seasons", "Seasons (SEASONS_ENABLED)"], ["invites", "Invite rewards (INVITE_REWARDS_ENABLED)"], ["settingsEditor", "Settings editor (SETTINGS_EDITOR_ENABLED)"]];
    $("switches").replaceChildren(...list.map(([k, label]) => el("span", { style: "margin:0 8px 8px 0;display:inline-block" }, tag(s[k], label))));
  }

  const MODE_NAMES = { off: "off", optin: "opt-in", compulsory: "compulsory" };
  const OUTCOMES = { warned: "warned", removed: "removed", switched: "switched or died", cleared: "allowed" };
  function renderLadder(l) {
    $("ladder-panel").classList.remove("hidden");
    for (const b of $("ladder-modes").children) {
      const on = b.dataset.mode === l.mode;
      b.className = on ? "" : "ghost";
      b.setAttribute("aria-pressed", String(on));
    }
    $("ladder-note").textContent = `The ladder is ${MODE_NAMES[l.mode]}. ${l.members} joined by choice. `
      + l.unlocked.map((u) => `Tier ${u.tier} unlocked by ${u.players}.`).join(" ")
      + (l.unpaid ? ` ${l.unpaid} coin rewards haven't gone through yet: they retry every 10 minutes.` : "");
    const f = $("ladder-form");
    if (document.activeElement?.form !== f) for (const k of ["need2", "need3", "graceMinutes", "reward2", "reward3"]) f.elements[k].value = l.settings[k];
    $("ladder-tiers").replaceChildren(...l.tiers.map((t) => el("tr", {}, el("td", {}, String(t.tier)), el("td", {}, t.species.join(", ")))));
    const pick = $("ladder-species-form").elements.species;
    if (!pick.options.length) pick.append(...l.tiers.flatMap((t) => t.species).sort().map((s) => el("option", {}, s)));
    $("ladder-holds").replaceChildren(...(l.holds.length ? l.holds.map((h) => el("tr", {}, el("td", {}, when(h.at)), el("td", {}, `${h.name} (${h.steamId})`),
      el("td", {}, h.species), el("td", {}, (OUTCOMES[h.outcome] || h.outcome) + (h.removals > 1 ? ` (${h.removals} times)` : ""))))
      : [el("tr", {}, el("td", { colspan: "4", class: "muted" }, "Nobody has picked a locked dinosaur yet."))]));
  }

  function renderRules(r) {
    renderLadder(r.ladder);
    $("points-panel").classList.remove("hidden");
    $("point-list").replaceChildren(...r.points.map((p) => el("tr", {},
      el("td", {}, p.kind), el("td", {}, p.name), el("td", {}, `${p.region || ""} · ${p.coords.lat}, ${p.coords.long}`),
      el("td", {}, el("button", { class: "ghost", onclick: act("point-msg", () => post(`/api/console/world/points/${p.id}/remove`)) }, "Remove")))));

    $("zones-panel").classList.remove("hidden");
    $("zone-list").replaceChildren(...r.zones.map((z) => el("tr", {},
      el("td", {}, z.name, z.rules ? el("div", { class: "muted" }, z.rules) : null), el("td", {}, z.kind), el("td", {}, `${z.region || ""} · ${z.coords.lat}, ${z.coords.long}`),
      el("td", {}, `${z.radiusM} m`), el("td", {}, z.campMinutes ? `${z.campMinutes} min` : "none"),
      el("td", {}, el("button", { class: "ghost", onclick: act("zone-msg", () => post(`/api/console/world/zones/${z.id}/remove`)) }, "Remove")))));

    $("caps-panel").classList.remove("hidden");
    $("caps-note").textContent = "Caps only affect new dinosaurs: anyone already playing a species keeps it. When a slot frees, the first player in that species' queue gets it reserved for 20 minutes.";
    $("cap-list").replaceChildren(...r.capBoard.map((c) => el("tr", {},
      el("td", {}, c.species), el("td", {}, String(c.cap)), el("td", {}, String(c.live)), el("td", {}, String(c.reserved)), el("td", {}, String(c.queueLength)))));

    $("arena-panel").classList.remove("hidden");
    const s = r.arena.settings;
    const f = $("arena-form").elements;
    if (document.activeElement?.form !== $("arena-form")) {
      f.weekday.value = String(s.weekday); f.startTime.value = s.start_time; f.minutes.value = s.minutes;
      f.prize.value = s.prize; f.participation.value = s.participation; f.radiusM.value = s.radius_m;
    }
    const n = r.arena.next;
    $("arena-note").textContent = (r.arena.arena ? `Arena spot: ${r.arena.arena.name} (${r.arena.arena.region}). ` : "No arena spot saved yet: save one above. ")
      + (n ? `Next night ${when(n.startsAt)} (${n.status}), ${n.signedUp} signed up.` : "Arena Nights are off.");
    const last = r.arena.last;
    $("arena-board").replaceChildren(last ? el("p", { class: "muted" }, `Last night ${when(last.startsAt)}: ` + (last.board.map((b) => `${b.name} ${b.damage} dmg, ${b.reward} coins`).join("; ") || "nobody took part")) : "");

    $("seasons-panel").classList.remove("hidden");
    const fc = r.seasons.forecast;
    $("seasons-note").textContent = `Now: ${fc.current.name} until ${when(fc.current.endsAt)}. Next: ${fc.upcoming.map((u) => u.name).join(", ")}. ${fc.note}`
      + (fc.applied ? ` Last applied ${when(new Date(fc.applied.applied_at_ms).toISOString())}: ${fc.applied.result || ""}` : "");
    $("season-list").replaceChildren(...r.seasons.profiles.map((p) => {
      const name = el("input", { value: p.name, maxlength: "30", style: "width:9em" });
      const desc = el("input", { value: p.description, maxlength: "200", style: "width:22em" });
      const growth = el("input", { type: "number", min: "1", max: "5", step: "0.5", value: String(p.growth), style: "width:5em" });
      const ai = el("input", { type: "number", min: "0", max: "2", step: "0.1", value: String(p.ai_density), style: "width:5em" });
      const weather = el("input", { type: "checkbox" }); weather.checked = p.weather === 1;
      return el("tr", {}, el("td", {}, name), el("td", {}, desc), el("td", {}, growth), el("td", {}, ai), el("td", {}, el("label", {}, weather, "storms")),
        el("td", {}, el("button", { onclick: act("season-msg", () => post(`/api/console/world/seasons/${p.id}`, {
          name: name.value, description: desc.value, growth: Number(growth.value), aiDensity: Number(ai.value), weather: weather.checked })) }, "Save")));
    }));
  }

  function renderReview(v) {
    $("flags-panel").classList.remove("hidden");
    $("flag-list").replaceChildren(...(v.cheatFlags.length ? v.cheatFlags.map((f) => {
      const note = el("input", { placeholder: "Note", maxlength: "300" });
      return el("tr", {}, el("td", {}, when(f.at)), el("td", {}, `${f.name} (${f.steamId}) ${f.species || ""}`), el("td", {}, f.kind), el("td", {}, f.detail),
        el("td", {}, f.reviewedAt ? `reviewed: ${f.reviewNote || ""}` : [note, el("button", { onclick: act("flag-msg", () => post(`/api/console/world/cheat-flags/${f.id}/review`, { note: note.value })) }, "Reviewed")]));
    }) : [el("tr", {}, el("td", { colspan: "5", class: "muted" }, "No open flags."))]));
    $("afk-list").replaceChildren(...v.afkKicks.map((k) => el("tr", {}, el("td", {}, when(k.at)), el("td", {}, k.steamId), el("td", {}, k.kind === "spawn" ? "Sat at the spawn screen" : "Idle dinosaur"))));

    $("zoneflags-panel").classList.remove("hidden");
    $("zoneflag-list").replaceChildren(...v.zoneFlags.map((f) => el("tr", {}, el("td", {}, when(f.at)), el("td", {}, f.zone), el("td", {}, f.kind), el("td", {}, f.detail),
      el("td", {}, f.reviewed ? "reviewed" : el("button", { class: "ghost", onclick: act("flag-msg", () => post(`/api/console/world/zone-flags/${f.id}/review`)) }, "Reviewed")))));
    $("overcap-list").replaceChildren(...v.overCap.map((o) => el("tr", {}, el("td", {}, when(o.at)), el("td", {}, `${o.name} (${o.steamId})`), el("td", {}, o.species), el("td", {}, o.outcome))));

    $("damage-panel").classList.remove("hidden");
    $("invites-panel").classList.remove("hidden");
    $("invite-list").replaceChildren(...v.invites.map((i) => el("tr", {}, el("td", {}, when(i.since)), el("td", {}, `${i.friend} (${i.friendSteamId})`),
      el("td", {}, i.inviter), el("td", {}, i.status + (i.paid ? ", paid" : "") + (i.error ? ` (payout error: ${i.error})` : "")))));
  }

  async function load() {
    const data = await api("/api/console/world");
    renderSwitches(data.switches);
    if (data.rules) renderRules(data.rules);
    if (data.review) renderReview(data.review);
  }

  $("point-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("point-msg", () => post("/api/console/world/points", { kind: f.kind.value, name: f.name.value }))();
  });
  $("zone-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("zone-msg", () => post("/api/console/world/zones", { name: f.name.value, kind: f.kind.value, lat: Number(f.lat.value), long: Number(f.long.value),
      radiusM: Number(f.radiusM.value), campMinutes: f.campMinutes.value === "" ? null : Number(f.campMinutes.value), rules: f.rules.value }))();
  });
  $("cap-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("cap-msg", () => post("/api/console/world/caps", { species: f.species.value, cap: f.cap.value === "" ? null : Number(f.cap.value) }))();
  });
  $("arena-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("arena-msg", () => post("/api/console/world/arena/settings", { weekday: Number(f.weekday.value), startTime: f.startTime.value, minutes: Number(f.minutes.value),
      prize: Number(f.prize.value), participation: Number(f.participation.value), radiusM: Number(f.radiusM.value) }))();
  });
  for (const b of $("ladder-modes").children) {
    b.addEventListener("click", act("ladder-msg", () => post("/api/console/world/ladder/mode", { mode: b.dataset.mode })));
  }
  $("ladder-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const body = Object.fromEntries(["need2", "need3", "graceMinutes", "reward2", "reward3"].map((k) => [k, e.target.elements[k].value]));
    act("ladder-msg", () => post("/api/console/world/ladder/settings", body))();
  });
  $("ladder-species-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("ladder-msg", () => post("/api/console/world/ladder/species", { species: f.species.value, tier: Number(f.tier.value) }))();
  });
  $("ladder-player-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    act("ladder-msg", () => post("/api/console/world/ladder/player", { steamId: f.steamId.value, tier: Number(f.tier.value) }))();
  });
  $("arena-cancel").addEventListener("click", act("arena-msg", () => post("/api/console/world/arena/cancel", { note: "Cancelled by staff" })));
  $("arena-retry").addEventListener("click", act("arena-msg", () => post("/api/console/world/arena/retry-payouts")));
  $("damage-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const q = new URLSearchParams();
    if (f.steamId.value) q.set("steamId", f.steamId.value);
    if (f.from.value) q.set("from", new Date(f.from.value).toISOString());
    if (f.to.value) q.set("to", new Date(f.to.value).toISOString());
    try {
      const d = await api("/api/console/world/damage?" + q);
      if (!d.enabled) say($("damage-msg"), "The damage log is off (DAMAGE_LOG_ENABLED=1). Older entries still show.");
      $("damage-list").replaceChildren(...d.hits.map((h) => el("tr", {}, el("td", {}, when(h.at)),
        el("td", {}, `${h.victim.name} (${h.victim.species || "?"})`), el("td", {}, `${h.lostPercent}%`),
        el("td", {}, h.likelyAttacker ? `${h.likelyAttacker.name} (${h.likelyAttacker.species || "?"}) ${h.likelyAttacker.distanceM} m` : "nobody near (fall, AI or hunger)"),
        el("td", {}, [h.region, h.zone].filter(Boolean).join(" · ")))));
    } catch (err) { say($("damage-msg"), err.message); }
  });

  load().catch((e) => say($("point-msg"), e.message));
})();

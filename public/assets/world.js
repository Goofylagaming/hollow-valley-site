// /world: dino ladder, seasons (#44), Arena Nights (#46), spawn choice (#35), Prime goals (#45), species caps (#42), zones (#43).
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const h = (tag, text, attrs = {}) => { const e = document.createElement(tag); if (text != null) e.textContent = text; Object.assign(e, attrs); return e; };
  const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
  const say = (t) => { $("world-msg").textContent = t || ""; };
  const act = (fn) => async () => { try { await fn(); say(""); await load(); } catch (e) { say(e.message); } };
  const signIn = () => h("p", "Sign in with Steam to take part.", { className: "muted" });

  function season(s) {
    const box = $("season"); box.textContent = "";
    const now = s.current;
    const lead = h("p");
    lead.append(h("strong", now.name), ` until ${when(now.endsAt)}. ${now.description}`);
    box.append(lead);
    box.append(h("p", `Growth ${now.growth}x · AI ${now.aiDensity} · ${now.weather}`, { className: "muted" }));
    const ul = h("ul");
    for (const u of s.upcoming) ul.append(h("li", `${when(u.startsAt)}: ${u.name} (growth ${u.growth}x, ${u.weather.toLowerCase()})`));
    box.append(h("p", "Coming up"), ul, h("p", s.note, { className: "muted" }));
    if (!s.enabled) box.append(h("p", "Seasons start soon: the forecast above is the planned order.", { className: "muted" }));
  }

  function ladder(l, d) {
    $("ladder-panel").hidden = l.mode === "off";
    if (l.mode === "off") return;
    const box = $("ladder"); box.textContent = "";
    const me = l.me;
    box.append(h("p", "Start small and work your way up. Grow a dinosaur to adult to open the next tier."
      + (l.mode === "compulsory" ? " This is on for everyone right now." : " Joining is your choice, and you can leave any time.")));
    if (l.tiers.some((t) => t.reward)) box.append(h("p", "Tiers you open while on the ladder pay "
      + l.tiers.filter((t) => t.reward).map((t) => `${t.reward.toLocaleString()} Valley Coin for tier ${t.tier}`).join(" and ") + "."));
    const ul = h("ul");
    for (const t of l.tiers) {
      const li = h("li");
      const open = me && t.tier <= me.unlocked;
      li.append(h("strong", `Tier ${t.tier}${me ? (open ? " (open)" : me.applies ? " (locked)" : " (not unlocked)") : ""}: `), t.species.join(", "));
      if (t.need) li.append(h("div", `Opens after growing ${t.need} tier ${t.tier - 1} dinosaur${t.need === 1 ? "" : "s"} to adult.`, { className: "muted" }));
      ul.append(li);
    }
    box.append(ul);
    if (!d.steamLinked) return box.append(signIn());
    if (me.next) {
      box.append(h("div", `Progress to tier ${me.next.tier}: ${me.next.done} / ${me.next.need} grown`));
      const bar = h("div", null, { className: "goal-bar" }); bar.append(h("span", null));
      bar.firstChild.style.width = Math.round((me.next.done / me.next.need) * 100) + "%";
      box.append(bar);
    } else box.append(h("p", "You've opened every tier. Play anything you like."));
    box.append(h("p", `You need to grow at least half of the dinosaur yourself, so a bought one doesn't count.${me.applies ? ` A new dinosaur from a locked tier is removed after ${l.graceMinutes} minutes, and locked dinosaurs stay safe in storage until you unlock them.` : ""}`, { className: "muted" }));
    if (l.mode === "optin") box.append(h("button", me.joined ? "Leave the ladder" : "Join the ladder", { className: "primary-button", onclick: act(() => post("/api/world/ladder", { leave: me.joined })) }));
  }

  function arena(a, d) {
    if (!a.enabled) return;
    $("arena-panel").hidden = false;
    const box = $("arena"); box.textContent = "";
    const s = a.schedule;
    box.append(h("p", `Every ${s.day} at ${s.startTime} (Brisbane) for ${s.minutes} minutes${a.arena ? `, at ${a.arena.name} near ${a.arena.region}` : ""}. Most damage dealt to other fighters wins ${s.prize.toLocaleString()} Valley Coin; everyone who fights 5 minutes or more gets ${s.participation.toLocaleString()}.`));
    const n = a.next;
    if (n) {
      box.append(h("p", `Next: ${when(n.startsAt)} (your time) · ${n.signedUp} signed up${n.status === "running" ? " · happening now!" : ""}`));
      if (!d.steamLinked) box.append(signIn());
      else if (n.status === "scheduled") box.append(h("button", n.imIn ? "Leave the sign-up list" : "Sign me up", { className: "primary-button", onclick: act(() => post("/api/world/arena", { leave: n.imIn })) }),
        h("p", "Be online with a live dinosaur at the start time and you'll be moved to the arena.", { className: "muted" }));
    }
    if (a.last?.board?.length) {
      const ol = h("ol");
      for (const b of a.last.board.slice(0, 5)) ol.append(h("li", `${b.name}: ${b.damage} damage${b.reward ? ` · ${b.reward.toLocaleString()} coins` : ""}`));
      box.append(h("p", `Last night (${when(a.last.startsAt)})`), ol);
    }
  }

  function spawn(s, d) {
    if (!s.enabled) return;
    $("spawn-panel").hidden = false;
    const box = $("spawn"); box.textContent = "";
    box.append(h("p", `Pick where your next new dinosaur starts. Within ${s.windowMinutes} minutes of spawning (while still small) it's moved there once.${s.cooldownMinutes ? ` At most once every ${s.cooldownMinutes} minutes.` : ""}`));
    if (!d.steamLinked) return box.append(signIn());
    if (!s.points.length) return box.append(h("p", "No spawn regions are set up yet.", { className: "muted" }));
    const select = h("select");
    select.append(h("option", "The game's normal spawn", { value: "" }));
    for (const p of s.points) select.append(h("option", `${p.name} (${p.region})`, { value: p.id }));
    select.value = s.choice?.id || "";
    box.append(select, " ", h("button", "Save", { className: "primary-button", onclick: act(() => post("/api/world/spawn", { pointId: select.value || null })) }));
    if (s.nextMoveAt && Date.parse(s.nextMoveAt) > Date.now()) box.append(h("p", `Next move available ${when(s.nextMoveAt)}.`, { className: "muted" }));
  }

  function prime(p, d) {
    if (!p.enabled) return;
    $("prime-panel").hidden = false;
    const box = $("prime"); box.textContent = "";
    box.append(h("p", "Survive and explore on one dinosaur to make it Prime. Progress resets when it dies."));
    if (!d.steamLinked) return box.append(signIn());
    const c = p.current;
    if (!c) return box.append(h("p", "Log in with a dinosaur and your progress shows here.", { className: "muted" }));
    if (c.grantedAt) box.append(h("p", `Your ${c.species || "dinosaur"} earned Prime ${when(c.grantedAt)}.`));
    else if (c.alreadyPrime) box.append(h("p", `Your ${c.species || "dinosaur"} is already Prime.`));
    for (const g of c.goals) {
      const pct = Math.min(100, Math.round((g.current / g.target) * 100));
      box.append(h("div", `${g.done ? "✓ " : ""}${g.label}: ${g.current} / ${g.target}`));
      const bar = h("div", null, { className: "goal-bar" }); bar.append(h("span", null)); bar.firstChild.style.width = pct + "%";
      box.append(bar);
    }
  }

  function caps(c, d) {
    if (!c.enabled || !c.board.length) return;
    $("caps-panel").hidden = false;
    const box = $("caps"); box.textContent = "";
    box.append(h("p", c.enforce
      ? "These species have a limit. A new one over the limit is removed after a short warning, so join the queue and wait for your slot."
      : "These species have a limit. Please don't start one over the limit: join the queue and you'll be told when a slot is yours."));
    const ul = h("ul");
    for (const b of c.board) {
      const li = h("li", `${b.species}: ${b.live} / ${b.cap} live${b.reserved ? `, ${b.reserved} reserved` : ""}, ${b.queueLength} waiting. `);
      if (b.myReservationUntil) li.append(h("strong", `A slot is yours until ${when(b.myReservationUntil)}: start one now. `));
      else if (b.myPlace) li.append(`You're #${b.myPlace}. `);
      if (d.steamLinked) li.append(h("button", b.myPlace ? "Leave queue" : "Join queue", { className: "primary-button", onclick: act(() => post("/api/world/caps/queue", b.myPlace ? { leave: true } : { species: b.species })) }));
      ul.append(li);
    }
    box.append(ul);
  }

  function zones(z) {
    if (!z.enabled || !z.list.length) return;
    $("zones-panel").hidden = false;
    const box = $("zones"); box.textContent = "";
    box.append(h("p", "No fighting inside these areas. They're also shown on the Live Map."));
    const ul = h("ul");
    for (const x of z.list) ul.append(h("li", `${x.name} (${x.kind}) near ${x.region}, everything within ${x.radiusM} m of ${x.coords.lat}, ${x.coords.long}${x.campMinutes ? `. Stay at most ${x.campMinutes} min` : ""}${x.rules ? `. ${x.rules}` : ""}`));
    box.append(ul);
  }

  async function load() {
    const d = await api("/api/world");
    $("world-intro").textContent = "This week's season, fights, spawns and the rules that keep the island fair.";
    $("world-body").hidden = false;
    ladder(d.ladder, d); season(d.seasons); arena(d.arena, d); spawn(d.spawn, d); prime(d.prime, d); caps(d.caps, d); zones(d.zones);
  }
  load().catch(() => { $("world-intro").textContent = "The world page couldn't load right now."; });
})();

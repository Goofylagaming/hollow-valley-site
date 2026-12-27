// Console: Roadmap 2 community tools (#50 web chat, #51 loot, #52 queue skip, #58 applications, #59 guides).
(() => {
  const { api, el, when, say } = window.HVConsole;
  const $ = (id) => document.getElementById(id);
  const REGIONS = ["NE. Cape", "North Plains", "Northern Beach", "Northern Jungle", "East Coast", "Eastern Jungle", "Port", "Highland", "Central Jungle",
    "NW. Ridge", "Water Access", "Forks Plains", "Spiky Isle", "Delta", "West Rail", "Rail Beach", "West Bay", "Sandbank Bay", "Delta Bay", "Shallows",
    "Swamps", "Lagoon", "Southern Strait", "South Plains", "The Pit", "Southern Beach"];
  for (const r of REGIONS) $("loot-form").elements.region.append(el("option", { value: r }, r));
  let guides = null;

  const act = (msgId, fn) => async (...args) => { try { await fn(...args); await load(); } catch (e) { say($(msgId), e.message); } };

  function renderLoot(l) {
    $("loot-panel").classList.remove("hidden");
    $("loot-note").textContent = l.config.enabled
      ? `The first dinosaur within ${l.config.radius * 10} m claims a drop. Drops last ${l.config.minutes} minutes.` + (l.config.autoMinutes ? ` A random drop is placed every ${l.config.autoMinutes} minutes.` : "")
      : "Loot drops are off. Website setting needed: LOOT_DROPS_ENABLED=1.";
    const rows = [...l.active, ...l.recentClaims];
    $("loot-list").replaceChildren(...rows.map((d) => el("tr", {},
      el("td", {}, `${d.region ? d.region + " · " : ""}${d.coords.lat}, ${d.coords.long}`), el("td", {}, String(d.coins)), el("td", {}, d.status),
      el("td", {}, d.status === "claimed" ? `${d.claimedBy} (${d.claimedSpecies || "?"}) ${when(d.claimedAt)}` : when(d.expiresAt)),
      el("td", {}, d.status === "active" ? el("button", { onclick: act("loot-msg", () => api(`/api/console/loot/${d.id}/cancel`, { method: "POST", body: {} })) }, "Cancel") : ""))));
  }

  function renderContests(c) {
    $("contests-panel").classList.remove("hidden");
    $("contests-note").textContent = c.enabled ? "Players can't see an entry until you approve it. Prizes are paid by themselves when voting ends."
      : "Skin contests are off. Website setting needed: SKIN_CONTESTS_ENABLED=1.";
    $("contest-form").querySelector("button").disabled = !c.enabled;
    const PHASE = { entries: "taking entries", voting: "voting", counting: "counting votes", finished: "finished", cancelled: "cancelled" };
    $("contests-list").replaceChildren(...c.contests.map((x) => {
      const open = x.phase === "entries" || x.phase === "voting";
      const review = (e, decision) => act("contests-msg", () => api(`/api/console/contests/entries/${e.id}/review`, { method: "POST", body: { decision } }));
      return el("div", { class: "panel" },
        el("p", {}, el("strong", {}, x.title), ` · ${PHASE[x.phase]} · ${x.species || "any species"} · prizes ${x.prizes.join(", ")} · entries close ${when(x.entriesEndAt)} · voting ends ${when(x.votingEndAt)} `,
          open ? el("button", { onclick: act("contests-msg", async () => { if (confirm(`Cancel ${x.title}? Nobody will be paid.`)) await api(`/api/console/contests/${x.id}/cancel`, { method: "POST", body: {} }); }) }, "Cancel contest") : ""),
        el("table", {}, el("tbody", {}, x.entries.map((e) => el("tr", {},
          el("td", {}, ["body", "flank", "underbelly", "markings", "maleDisplay", "eyes"].map((z) => el("span", { style: `display:inline-block;width:18px;height:18px;background:${e.colours[z]}` }))),
          el("td", {}, `${e.name} (${e.species})`), el("td", {}, `${e.author} (${e.steamId})`), el("td", {}, e.status),
          el("td", {}, e.place ? `Place ${e.place}, ${e.votes} votes, ${e.prize} coins ${e.rewardStatus || ""}${e.rewardError ? `: ${e.rewardError}` : ""}` : ""),
          el("td", {}, open && e.status !== "approved" ? el("button", { onclick: review(e, "approved") }, "Approve") : "", " ",
            open && e.status !== "rejected" ? el("button", { onclick: review(e, "rejected") }, "Reject") : ""))))));
    }));
  }
  $("contest-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const f = event.target.elements;
    const body = { title: f.title.value, theme: f.theme.value, species: f.species.value, entryDays: Number(f.entryDays.value), votingDays: Number(f.votingDays.value),
      prizes: [f.p1, f.p2, f.p3].map((i) => Number(i.value)) };
    act("contests-msg", async () => { await api("/api/console/contests", { method: "POST", body }); say($("contests-msg"), "Contest started.", true); })();
  });

  function renderCodes(c) {
    $("codes-panel").classList.remove("hidden");
    $("codes-note").textContent = c.enabled ? "Each player can use a code once at hollowvalleyisle.com/codes. Coins are paid by themselves."
      : "Creator codes are off. Website setting needed: CREATOR_CODES_ENABLED=1.";
    $("code-form").querySelector("button").disabled = !c.enabled;
    showCodeCost();
    $("codes-list").replaceChildren(c.codes.length ? el("table", {}, el("tbody", {}, c.codes.map((x) => el("tr", {},
      el("td", {}, el("strong", {}, x.code)), el("td", {}, x.creator), el("td", {}, `${x.amount} coins`),
      el("td", {}, `${x.uses} of ${x.maxUses} used${x.failed ? `, ${x.failed} payments being retried` : ""}`),
      el("td", {}, `${x.state}, ends ${when(x.endsAt)}`),
      el("td", {}, x.state === "running" ? el("button", { onclick: act("codes-msg", async () => { if (confirm(`Stop ${x.code}? It can't be started again.`)) await api(`/api/console/codes/${x.id}/stop`, { method: "POST", body: {} }); }) }, "Stop") : ""))))) : el("p", {}, "No codes yet."));
  }
  function showCodeCost() {
    const f = $("code-form").elements;
    $("codes-cost").textContent = `At most ${(Number(f.amount.value) * Number(f.maxUses.value)).toLocaleString("en-AU")} Valley Coin in total.`;
  }
  $("code-form").addEventListener("input", showCodeCost);
  $("code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const f = event.target.elements;
    const body = { code: f.code.value, creator: f.creator.value, amount: Number(f.amount.value), maxUses: Number(f.maxUses.value), days: Number(f.days.value) };
    act("codes-msg", async () => { await api("/api/console/codes", { method: "POST", body }); say($("codes-msg"), "Code created.", true); })();
  });

  function renderApps(a) {
    $("apps-panel").classList.remove("hidden");
    $("apps-note").textContent = a.enabled ? `${a.list.length} waiting for review. Accepting doesn't give access: add them on the Staff page with the role you choose.`
      : "Applications are closed. Website setting needed: STAFF_APPLICATIONS_ENABLED=1.";
    $("apps-list").replaceChildren(...a.list.map((x) => {
      const note = el("input", { placeholder: "Note (optional)", maxlength: "500" });
      const decide = (decision) => act("apps-msg", () => api(`/api/console/applications/${x.id}/decide`, { method: "POST", body: { decision, note: note.value } }));
      return el("div", { class: "panel" },
        el("p", {}, el("strong", {}, x.name), ` · Discord ${x.discord} · ${x.timezone} · ${x.hoursPerWeek} h/week · Steam ${x.steamId} · ${when(x.createdAt)}`),
        el("p", {}, "Experience: " + x.experience), el("p", {}, "Why: " + x.why),
        note, el("button", { onclick: decide("accepted") }, "Accept"), " ", el("button", { onclick: decide("declined") }, "Decline"));
    }));
  }

  function renderChat(c) {
    $("chat-panel").classList.remove("hidden");
    $("chat-note").textContent = c.enabled ? "Hiding a message removes it from the live page and is written to the staff log." : "Website chat is off. Website settings needed: LIVE_FEED_ENABLED=1 and WEB_CHAT_ENABLED=1.";
    $("chat-list").replaceChildren(...c.messages.map((m) => el("tr", {},
      el("td", {}, when(m.at)), el("td", {}, `${m.name} (${m.steamId})`), el("td", {}, m.hidden ? el("s", {}, m.message) : m.message),
      el("td", {}, m.hidden ? "hidden" : el("button", { onclick: act("chat-msg", () => api(`/api/console/webchat/${m.id}/hide`, { method: "POST", body: {} })) }, "Hide")))));
  }

  function renderGuides(g) {
    $("guides-panel").classList.remove("hidden");
    $("guides-note").textContent = g.enabled ? "Write each section in plain words. Published guides show on /guides." : "Guides page is off. Website setting needed: DINO_GUIDES_ENABLED=1. You can still write drafts.";
    const select = $("guide-species");
    const keep = select.value;
    guides = g;
    select.replaceChildren(...g.species.map((s) => el("option", { value: s.id }, `${s.name}${s.published ? " (published)" : s.content ? " (draft)" : ""}`)));
    if (keep) select.value = keep;
    fillGuide();
  }
  function fillGuide() {
    const s = guides.species.find((x) => x.id === $("guide-species").value) || guides.species[0];
    $("guide-fields").replaceChildren(...Object.entries(guides.fields).map(([key, label]) =>
      el("label", { style: "display:block" }, label, el("textarea", { name: key, rows: "4", maxlength: "2000", style: "width:100%" }, s?.content?.[key] || ""))));
  }
  $("guide-species").addEventListener("change", fillGuide);
  const saveGuide = (publish) => act("guides-msg", async () => {
    const content = Object.fromEntries([...$("guide-fields").querySelectorAll("textarea")].map((t) => [t.name, t.value]));
    await api(`/api/console/guides/${$("guide-species").value}`, { method: "POST", body: { content, publish } });
    say($("guides-msg"), publish ? "Published." : "Draft saved.", true);
  });
  $("guide-save").addEventListener("click", saveGuide(false));
  $("guide-publish").addEventListener("click", saveGuide(true));

  function renderVip(v) {
    $("vip-panel").classList.remove("hidden");
    $("vip-note").textContent = v.enabled
      ? `${v.eligible} active supporters (${v.minTier} tier and up) can skip the queue. Last sent to the server: ${when(v.lastQueuedAt)}${v.lastCount != null ? ` (${v.lastCount} players)` : ""}. The game reads the list at its next restart. Needs VPS agent v0.7 and bQueueEnabled=true in Game.ini.`
      : "Queue skip is off. Website setting needed: SUPPORTER_QUEUE_SKIP_ENABLED=1.";
    $("vip-sync").disabled = !v.enabled;
  }
  $("vip-sync").addEventListener("click", act("vip-msg", async () => {
    const r = await api("/api/console/queue-skip/sync", { method: "POST", body: {} });
    say($("vip-msg"), `Sent ${r.count} supporters to the server.`, true);
  }));

  $("loot-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const f = event.target.elements;
    const body = {};
    if (f.lat.value !== "" || f.long.value !== "") { body.lat = Number(f.lat.value); body.long = Number(f.long.value); }
    else if (f.region.value) body.region = f.region.value;
    if (f.coins.value) body.coins = Number(f.coins.value);
    act("loot-msg", () => api("/api/console/loot", { method: "POST", body }))();
  });

  async function load() {
    const d = await api("/api/console/community");
    if (d.loot) renderLoot(d.loot);
    if (d.contests) renderContests(d.contests);
    if (d.codes) renderCodes(d.codes);
    if (d.applications) renderApps(d.applications);
    if (d.webChat) renderChat(d.webChat);
    if (d.guides && !guides) renderGuides(d.guides);
    else if (d.guides) { guides = d.guides; }
    if (d.queueSkip) renderVip(d.queueSkip);
  }
  load().catch((e) => { document.body.append(el("p", { class: "msg err" }, e.message)); });
})();

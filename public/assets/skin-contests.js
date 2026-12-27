// Skin contests page: enter a saved design, vote, and see past winners.
(() => {
  "use strict";
  const listBox = document.getElementById("contest-list");
  const message = document.getElementById("contest-message");
  const viewer = document.getElementById("contest-viewer");
  const zone = { timeZone: "Australia/Brisbane", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
  const when = (iso) => `${new Date(iso).toLocaleString("en-AU", zone)} AEST`;
  const PLACE = ["", "1st", "2nd", "3rd"];
  const coins = (n) => `${Number(n).toLocaleString("en-AU")} Valley Coin`;
  // The large areas of a dinosaur first, so the card looks like the skin from a distance.
  const CARD_ZONES = ["body", "flank", "underbelly", "markings", "maleDisplay", "detail1", "eyes"];
  let signedIn = false;
  let presets = null;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") node.className = value;
      else if (key === "onclick") node.addEventListener("click", value);
      else if (value !== false && value != null) node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.flat().filter((c) => c != null));
    return node;
  }
  function say(text, error = false) {
    message.textContent = text;
    message.classList.toggle("is-error", error);
  }
  async function api(path, body) {
    const response = await fetch(path, body === undefined ? { credentials: "same-origin", cache: "no-store" }
      : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "That didn't work. Try again shortly.");
    return data;
  }
  const act = (work, done) => async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await work(); await load(); say(done); }
    catch (error) { say(error.message, true); button.disabled = false; }
  };

  // The 3D viewer is large, so it only loads the first time someone opens it.
  let viewerLoaded = false;
  function show3d(entry) {
    document.getElementById("contest-viewer-name").textContent = `${entry.name} on ${entry.species}`;
    viewer.showModal();
    const detail = { species: entry.species, skin: entry.colours };
    window.__HV_STUDIO_PREVIEW = detail;
    if (viewerLoaded) { document.dispatchEvent(new CustomEvent("hds:skin-preview-change", { detail })); return; }
    viewerLoaded = true;
    document.body.append(el("script", { type: "module", src: "/assets/skin-studio-viewer.js?v=2" }));
  }
  document.getElementById("contest-viewer-close").addEventListener("click", () => viewer.close());

  function colourBar(colours) {
    return el("div", { class: "contest-colours", "aria-hidden": "true" }, CARD_ZONES.map((z) => {
      const block = el("span");
      block.style.background = colours[z];
      return block;
    }));
  }
  function card(contest, entry) {
    const voted = contest.myVote === entry.id;
    const finished = contest.phase === "finished";
    const actions = [el("button", { type: "button", onclick: () => show3d(entry), "aria-label": `View ${entry.name} in 3D` }, "View in 3D")];
    if (contest.phase === "voting" && signedIn && !entry.mine) {
      actions.unshift(el("button", { type: "button", class: "is-main", "aria-pressed": String(voted), "aria-label": `${voted ? "Take back vote for" : "Vote for"} ${entry.name}`,
        onclick: act(() => api(`/api/skin-contests/${contest.id}/vote`, { entryId: voted ? null : entry.id }), voted ? "Vote taken back." : `You voted for ${entry.name}.`) },
      voted ? "Voted ✓" : "Vote"));
    }
    return el("article", { class: `contest-card${voted ? " is-voted" : ""}${entry.place ? " is-winner" : ""}` }, colourBar(entry.colours),
      el("div", { class: "contest-card-body" },
        finished ? el("p", { class: "contest-result" }, `${entry.place ? `${PLACE[entry.place]} · ` : ""}${entry.votes} ${entry.votes === 1 ? "vote" : "votes"}${entry.prize ? ` · ${coins(entry.prize)}` : ""}`) : null,
        el("h3", {}, entry.name), el("p", {}, `${entry.species} · by ${entry.author}${entry.mine ? " (you)" : ""}`),
        el("div", { class: "contest-card-actions" }, actions)));
  }

  function entryBox(contest) {
    if (contest.phase !== "entries" && !(contest.phase === "voting" && contest.myEntry)) return null;
    if (!signedIn) return el("div", { class: "contest-mine" }, el("p", {}, el("a", { href: "/auth/steam" }, "Sign in with Steam"), " to enter this contest."));
    const mine = contest.myEntry;
    const STATUS = { pending: "waiting for staff to approve it", approved: "in the contest", rejected: "not accepted by staff" };
    const box = el("div", { class: "contest-mine" }, el("p", {}, mine
      ? `Your entry, ${mine.name}, is ${STATUS[mine.status]}.${contest.phase === "entries" ? " You can replace it until entries close." : ""}`
      : "Choose a saved design to enter. Staff check each entry before it shows here."));
    if (contest.phase === "entries") {
      const allowed = (presets || []).filter((p) => p.mine && (!contest.species || [contest.species.toLowerCase(), "universal"].includes(String(p.species).toLowerCase())));
      if (presets === null) box.append(el("p", {}, "Your saved skins couldn't be loaded. Refresh to try again."));
      else if (!allowed.length) box.append(el("a", { href: "/skins" }, contest.species ? `Make a ${contest.species} skin first` : "Make a skin first"));
      else {
        const select = el("select", { "aria-label": "Your saved designs" }, allowed.map((p) => el("option", { value: p.id }, `${p.name} (${p.species})`)));
        box.append(select, el("button", { type: "button", class: "is-main",
          onclick: act(() => api(`/api/skin-contests/${contest.id}/enter`, { presetId: select.value }), "Entered. Staff will check it soon.") }, mine ? "Replace entry" : "Enter"));
      }
    }
    if (mine) box.append(el("button", { type: "button", onclick: act(() => api(`/api/skin-contests/${contest.id}/withdraw`, {}), "Entry withdrawn.") }, "Withdraw"));
    return box;
  }

  function contestSection(contest) {
    const finished = contest.phase === "finished";
    const facts = [];
    const fact = (label, value) => facts.push(el("li", {}, `${label}: `, el("strong", {}, value)));
    if (contest.phase === "entries") fact("Entries close", when(contest.entriesEndAt));
    if (contest.phase === "entries" || contest.phase === "voting") fact("Voting ends", when(contest.votingEndAt));
    if (contest.phase === "counting") fact("Voting", "closed, counting votes");
    if (finished) fact("Finished", when(contest.votingEndAt));
    if (contest.species) fact("Species", contest.species);
    const prizes = contest.prizes.map((p, i) => (p > 0 ? `${PLACE[i + 1]} ${p.toLocaleString("en-AU")}` : null)).filter(Boolean);
    if (prizes.length && !finished) fact("Prizes in Valley Coin", prizes.join(", "));
    const none = contest.phase === "entries" ? "No approved entries yet. Yours could be the first." : "Nobody entered this one.";
    return el("section", { class: "contest" }, el("h2", {}, finished ? `Results: ${contest.title}` : contest.title),
      contest.theme ? el("p", {}, contest.theme) : null, el("ul", { class: "contest-facts" }, facts), entryBox(contest),
      contest.phase === "voting" && !signedIn ? el("p", {}, el("a", { href: "/auth/steam" }, "Sign in with Steam"), " to vote.") : null,
      contest.phase === "voting" ? el("p", { class: "contest-small" }, "Vote counts stay hidden until voting ends. Entries are in random order.") : null,
      contest.entries.length ? el("div", { class: "contest-grid" }, contest.entries.map((e) => card(contest, e))) : el("p", {}, none));
  }

  async function load() {
    const data = await api("/api/skin-contests");
    if (!data.enabled) { listBox.replaceChildren(); say("Skin contests aren't open yet. Check back soon."); return; }
    listBox.replaceChildren(...[...data.current, ...data.past].map(contestSection));
    say(data.current.length ? "" : data.past.length ? "No contest is running right now. Here are the latest results." : "No contest is running right now. Check back soon.");
  }
  (async () => {
    try {
      const me = await api("/api/me").catch(() => null);
      const steamId = me?.user?.steam_id;
      signedIn = Boolean(steamId);
      if (signedIn) {
        const saved = await api("/api/skins/mine").catch(() => null);
        presets = saved && Array.isArray(saved.presets)
          ? saved.presets.map((p) => ({ ...p, mine: String(p.owner_steam_id) === String(steamId) && !p.membershipPremium && !p.exclusive })) : null;
      }
      await load();
    } catch (error) { say(error.message, true); }
  })();
})();

(() => {
  "use strict";
  const { api, escapeHtml: safe } = window.HDS;
  const $ = (id) => document.getElementById(id);
  let me = null;
  let steam = null;
  let isAdmin = false;
  let data = null;
  let busy = false;

  const coin = (n) => Number(n || 0).toLocaleString() + " VC";
  const newKey = () => "bounty:" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));

  function alert(message, isError = false) {
    const node = $("bounty-alert");
    node.textContent = message || "";
    node.hidden = !message;
    node.classList.toggle("is-error", isError);
    if (message) node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function expiresIn(iso) {
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return "Expiring…";
    const hours = Math.floor(ms / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    return hours >= 1 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
  }

  function sources(bounty) {
    const s = bounty.sources || {};
    return [
      s.player?.amount ? `${coin(s.player.amount)} from ${s.player.count} player${s.player.count === 1 ? "" : "s"}` : "",
      s.staff?.amount ? `${coin(s.staff.amount)} from staff` : "",
      s.auto?.amount ? `${coin(s.auto.amount)} kill-streak bounty` : "",
    ].filter(Boolean).join(" · ");
  }

  function card(bounty) {
    const add = steam && !bounty.isYou
      ? `<button type="button" class="primary-button green" data-action="add" data-steam="${safe(bounty.target.steamId)}" data-name="${safe(bounty.target.name)}">Add to bounty</button>`
      : "";
    const staff = isAdmin
      ? `<button type="button" class="small-button" data-action="staff" data-steam="${safe(bounty.target.steamId)}" data-name="${safe(bounty.target.name)}">Staff bounty</button>`
      : "";
    return `<article class="storage-card bounty-card${bounty.isYou ? " is-you" : ""}">
      <small>WANTED${bounty.isYou ? " · THAT'S YOU" : ""}</small>
      <h3>${safe(bounty.target.name)}</h3>
      <div class="bounty-total">${safe(coin(bounty.total))}</div>
      <p class="section-intro">${safe(sources(bounty))}</p>
      <div class="stat-row"><span>${bounty.yourContribution ? "You put up " + safe(coin(bounty.yourContribution)) : ""}</span><span>${safe(expiresIn(bounty.expiresAt))}</span></div>
      <div class="actions">${add}${staff}</div>
    </article>`;
  }

  function render() {
    const state = data?.state;
    if (!state) return;
    $("bounty-closed").hidden = state.enabled;
    $("bounty-app").hidden = !state.enabled;
    if (!state.enabled) return;
    $("bounty-rules").textContent = `Bounties last ${state.expiryHours} hours from the latest contribution. ` +
      (state.autoStreak > 0 ? `A ${state.autoStreak}-kill streak puts an automatic ${coin(state.autoBase)} bounty on you, growing ${coin(state.autoStep)} per kill up to ${coin(state.autoMax)}.` : "");
    $("bounty-open-count").textContent = data.open.length;
    $("bounty-streak").textContent = steam ? state.yourStreak : "—";
    $("bounty-mine").textContent = steam ? Number(state.yourBounty?.total || 0).toLocaleString() : "—";
    $("bounty-open").innerHTML = data.open.length ? data.open.map(card).join("") : '<p class="section-intro auction-empty">Nobody is wanted right now.</p>';
    $("bounty-recent").innerHTML = data.recent.length
      ? data.recent.map((b) => `<div class="groups-row"><span><strong>${safe(b.claimedBy?.name || "Unknown")}</strong> claimed <strong>${safe(coin(b.total))}</strong> on ${safe(b.target.name)}</span><small>${safe(new Date(b.resolvedAt).toLocaleString())}</small></div>`).join("")
      : '<p class="section-intro auction-empty">No bounties claimed yet.</p>';
    $("bounty-place-panel").hidden = !steam;
    $("bounty-limits").textContent = `${coin(state.minAmount)} to ${coin(state.maxAmount)} · balance ${state.balance == null ? "—" : coin(state.balance)}`;
    $("bounty-staff-panel").hidden = !isAdmin;
  }

  async function loadStaff() {
    if (!isAdmin) return;
    try {
      const list = await api("/api/bounties/admin/all");
      $("bounty-staff-list").innerHTML = (list.bounties || []).map((b) =>
        `<div class="groups-row"><span><strong>${safe(b.target.name)}</strong> <small>${safe(b.status)} · ${safe(coin(b.total))} · ${safe(sources(b))}</small></span>` +
        (b.status === "open" ? `<button type="button" class="small-button groups-danger" data-action="cancel" data-id="${safe(b.id)}">Cancel</button>` : "") + "</div>"
      ).join("") || '<p class="section-intro auction-empty">No bounties yet.</p>';
    } catch (error) {
      $("bounty-staff-list").textContent = error.message || "Could not load staff view.";
    }
  }

  async function refresh() {
    data = await api("/api/bounties");
    render();
    if (data.state.enabled) await loadStaff();
  }

  async function guarded(task) {
    if (busy) return;
    busy = true;
    try { await task(); } catch (error) { alert(error.message || "Something went wrong.", true); }
    finally { busy = false; await refresh().catch(() => {}); }
  }

  function place(targetSteamId, name) {
    const state = data.state;
    const raw = window.prompt(`Bounty on ${name} in Valley Coin (${state.minAmount.toLocaleString()}–${state.maxAmount.toLocaleString()}):`, String(state.minAmount));
    if (raw === null) return;
    const amount = Number(raw);
    if (!Number.isSafeInteger(amount) || amount < state.minAmount || amount > state.maxAmount) return alert("Enter a whole number within the limits.", true);
    if (!window.confirm(`Put ${coin(amount)} on ${name}? The coins are held until someone kills them, or refunded if the bounty expires.`)) return;
    guarded(async () => {
      await api("/api/bounties", { method: "POST", body: JSON.stringify({ targetSteamId, amount, confirm: true, idempotencyKey: newKey() }) });
      alert(`Bounty placed on ${name}.`);
    });
  }

  function staffPlace(targetSteamId, name) {
    const raw = window.prompt(`Staff bounty on ${name} in Valley Coin (new coins):`, "1000");
    if (raw === null) return;
    const amount = Number(raw);
    if (!Number.isSafeInteger(amount) || amount <= 0) return alert("Enter a positive whole number.", true);
    const note = window.prompt("Reason shown to staff (optional):", "") || "";
    guarded(async () => {
      await api("/api/bounties/admin", { method: "POST", body: JSON.stringify({ targetSteamId, amount, note, idempotencyKey: newKey() }) });
      alert(`Staff bounty placed on ${name}.`);
    });
  }

  function wire() {
    document.querySelector("main").addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const { action, steam: targetSteam, name, id } = target.dataset;
      if (action === "add") place(targetSteam, name);
      if (action === "staff") staffPlace(targetSteam, name);
      if (action === "cancel" && window.confirm("Cancel this bounty? Player money is refunded; staff and kill-streak money is dropped.")) {
        guarded(async () => {
          await api(`/api/bounties/admin/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
          alert("Bounty cancelled.");
        });
      }
    });

    $("bounty-search-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const query = $("bounty-search").value.trim();
      const results = $("bounty-search-results");
      if (query.length < 2) return;
      results.textContent = "Searching…";
      try {
        const found = (await api("/api/bounties/targets?q=" + encodeURIComponent(query))).results || [];
        results.innerHTML = found.length ? found.map((p) =>
          `<div class="groups-row"><span><strong>${safe(p.name)}</strong> <small>${safe(p.steamId)}${p.openBounty ? " · wanted for " + safe(coin(p.openBounty)) : ""}</small></span><span>` +
          (p.steamId === steam ? "<small>That's you</small>" : `<button type="button" class="primary-button green" data-action="add" data-steam="${safe(p.steamId)}" data-name="${safe(p.name)}">Place bounty</button>`) +
          (isAdmin ? ` <button type="button" class="small-button" data-action="staff" data-steam="${safe(p.steamId)}" data-name="${safe(p.name)}">Staff bounty</button>` : "") +
          "</span></div>"
        ).join("") : '<p class="section-intro auction-empty">No player with recorded kills or deaths matches that.</p>';
      } catch (error) {
        results.textContent = error.message || "Search failed.";
      }
    });
  }

  async function init() {
    me = await window.HDS.loadMe().catch(() => null);
    steam = me?.loggedIn && /^\d{17}$/.test(String(me.user?.steam_id || "")) ? String(me.user.steam_id) : null;
    isAdmin = Boolean(me?.user?.is_admin);
    wire();
    try { await refresh(); } catch (error) { alert(error.message || "The bounty board could not load.", true); }
    setInterval(() => { if (!busy && !document.hidden) refresh().catch(() => {}); }, 30000);
  }

  init();
})();

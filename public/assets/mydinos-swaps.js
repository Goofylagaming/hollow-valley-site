// Dino swaps on the storage page: a Swap button on each stored dinosaur and a
// panel with the swaps in progress. Hidden while swaps are off and none are left.
(() => {
  const { api, escapeHtml } = window.HDS || {};
  const content = document.getElementById("mydinos-content");
  if (typeof api !== "function" || !content) return;

  const FINISHED = { swapped: "Swapped", declined: "Declined, both dinosaurs returned", cancelled: "Stopped, both dinosaurs returned", expired: "Not answered in 7 days, both dinosaurs returned" };
  let swaps = [];

  function details(dino) {
    const growth = Number(dino.growth) || 0;
    return [`${Math.round(growth <= 1 ? growth * 100 : growth)}% growth`, dino.gender, dino.isPrime ? "PRIME" : ""].filter(Boolean).join(" · ");
  }

  function side(title, dino, empty) {
    return `<div><small>${title}</small>${dino
      ? `<h3>${escapeHtml(dino.species || "Dinosaur")}</h3><small>${escapeHtml(details(dino))}</small>${dino.mutationList?.length ? `<small>${escapeHtml(dino.mutationList.join(", "))}</small>` : ""}`
      : `<h3>${escapeHtml(empty)}</h3>`}</div>`;
  }

  function message(swap) {
    const by = `Ends ${new Date(swap.expiresAt).toLocaleDateString("en-AU")} if nobody answers`;
    if (swap.status === "open") return `${swap.started ? `Waiting for ${swap.player} to offer a dinosaur` : "Offer one of your dinosaurs"}. ${by}.`;
    if (swap.status === "proposed") return `${swap.started ? "Check both dinosaurs, then agree or stop" : `Waiting for ${swap.player} to agree`}. ${by}.`;
    if (["done", "returned"].includes(swap.status)) return FINISHED[swap.outcome] || "Finished";
    return "Waiting for the game to finish moving it";
  }

  function card(swap) {
    const wanted = swap.wantedSpecies || "Any dinosaur";
    const action = (name, label) => `<button class="small-button" data-swap="${escapeHtml(swap.id)}" data-swap-action="${name}">${label}</button>`;
    const buttons = [];
    if (swap.status === "open" && !swap.started) buttons.push(action("offer", "Offer a dinosaur"));
    if (swap.status === "proposed" && swap.started) buttons.push(action("agree", "Agree to swap"));
    if (["open", "proposed"].includes(swap.status)) buttons.push(action("stop", swap.started ? "Stop" : "Decline"));
    return `<article class="storage-card">
      <small>WITH ${escapeHtml(swap.player)}</small>
      <div class="swap-sides">
        ${side("YOU GIVE", swap.give, swap.started ? "Nothing yet" : `They want: ${wanted}`)}
        ${side("YOU GET", swap.get, `Asked for: ${wanted}`)}
      </div>
      <p class="section-intro">${escapeHtml(message(swap))}</p>
      ${buttons.length ? `<div class="actions">${buttons.join("")}</div>` : ""}
    </article>`;
  }

  async function load() {
    const me = await window.HDS.loadMe();
    if (!me?.loggedIn) return;
    let state;
    try { state = await api("/api/dino-swaps"); } catch { return; }
    window.HDS_SWAPS_ENABLED = state.enabled;
    document.querySelectorAll(".stored-swap").forEach((button) => { button.hidden = !state.enabled; });
    const finished = (swap) => ["done", "returned"].includes(swap.status);
    swaps = [...state.swaps.filter((swap) => !finished(swap)), ...state.swaps.filter(finished).slice(0, 3)];
    let panel = document.getElementById("dino-swaps-panel");
    if (!swaps.length) { panel?.remove(); return; }
    if (!panel) {
      panel = document.createElement("section");
      panel.id = "dino-swaps-panel";
      panel.style.marginBottom = "28px";
      content.prepend(panel);
    }
    panel.innerHTML = `<div class="list-heading"><span>SWAPS</span></div><div class="storage-grid">${swaps.map(card).join("")}</div>`;
  }

  // Runs a request from a dialog form and shows the outcome in it.
  function onSubmit(dialog, target, send) {
    const button = target.querySelector("[data-swap-send]");
    const status = target.querySelector("[data-swap-status]");
    button.addEventListener("click", async () => {
      button.disabled = true;
      status.textContent = "Sending…";
      try {
        const done = await send();
        dialog.close();
        alert(done);
        location.reload();
      } catch (error) {
        status.textContent = error.message || "Could not send it.";
        button.disabled = false;
      }
    });
  }

  const form = (fields, label) => `${fields}
    <p class="section-intro" data-swap-status aria-live="polite"></p>
    <div class="actions"><button class="small-button" data-swap-send>${escapeHtml(label)}</button></div>`;

  async function openStart(slot) {
    const dino = selectedDino(slot);
    if (!dino) return;
    const { dialog, content: body } = openDialogWith("Swap with a friend",
      `Your ${dino.species} leaves your storage and is held while your friend offers one of theirs. Nothing changes owner until you have seen their dinosaur and agreed. You can stop any time before that.`,
      '<p class="section-intro">Loading your friends…</p>');
    const target = body.querySelector(".parked-tools-body");
    let friends, list;
    try {
      [{ friends }, list] = await Promise.all([api("/api/friends"), api("/api/species").catch(() => [])]);
    } catch (error) {
      target.innerHTML = `<p class="section-intro">${escapeHtml(error.message)}</p>`;
      return;
    }
    if (!friends.length) {
      target.innerHTML = '<p class="section-intro">You can only swap with friends. <a href="/friends">Add a friend first</a>.</p>';
      return;
    }
    // One ID for this dialog, so pressing the button twice can't start two swaps.
    const requestId = crypto.randomUUID();
    target.innerHTML = form(`
      <label>Friend
        <select data-swap-friend>${friends.map((friend) => `<option value="${escapeHtml(friend.steamId)}">${escapeHtml(friend.username || "Friend")}</option>`).join("")}</select>
      </label>
      <label>What you want back
        <select data-swap-wanted><option value="">Any dinosaur</option>${list.map((entry) => `<option>${escapeHtml(entry.name)}</option>`).join("")}</select>
      </label>`, `Put ${dino.species} up for swap`);
    onSubmit(dialog, target, async () => {
      const result = await api("/api/dino-swaps", { method: "POST", body: JSON.stringify({
        slot, partnerSteamId: target.querySelector("[data-swap-friend]").value, wantedSpecies: target.querySelector("[data-swap-wanted]").value, requestId, confirm: true,
      }) });
      return result.pending ? result.error : `Done. ${result.swap.player} can now offer a dinosaur on their Dino Storage page.`;
    });
  }

  function openOffer(swap) {
    const free = storedDinos.filter((dino) => !listingForSlot(dino.slot));
    const { dialog, content: body } = openDialogWith("Offer a dinosaur",
      `${swap.player} is giving a ${swap.get.species} (${details(swap.get)}) and would like: ${swap.wantedSpecies || "any dinosaur"}. Yours is held until ${swap.player} agrees or either of you stops.`, "");
    const target = body.querySelector(".parked-tools-body");
    if (!free.length) {
      target.innerHTML = '<p class="section-intro">You have no dinosaur in storage to offer. Listed ones don\'t count.</p>';
      return;
    }
    const requestId = crypto.randomUUID();
    target.innerHTML = form(`<label>Your dinosaur
      <select data-swap-slot>${free.map((dino) => `<option value="${escapeHtml(dino.slot)}"${dino.species === swap.wantedSpecies ? " selected" : ""}>${escapeHtml(`${dino.species} · ${details(dino)}`)}</option>`).join("")}</select>
    </label>`, "Offer this dinosaur");
    onSubmit(dialog, target, async () => {
      const result = await api(`/api/dino-swaps/${swap.id}/offer`, { method: "POST", body: JSON.stringify({ slot: target.querySelector("[data-swap-slot]").value, requestId, confirm: true }) });
      return result.pending ? result.error : `Offered. The swap happens when ${swap.player} agrees.`;
    });
  }

  async function act(button) {
    const swap = swaps.find((entry) => entry.id === button.dataset.swap);
    const action = button.dataset.swapAction;
    if (!swap) return;
    if (action === "offer") { openOffer(swap); return; }
    const question = action === "agree"
      ? `Swap your ${swap.give.species} (${details(swap.give)}) for ${swap.player}'s ${swap.get.species} (${details(swap.get)})? This can't be undone.`
      : "Stop this swap? Each dinosaur goes back to its owner.";
    if (!confirm(question)) return;
    button.closest(".actions").querySelectorAll("button").forEach((other) => { other.disabled = true; });
    try {
      const result = await api(`/api/dino-swaps/${swap.id}/${action}`, { method: "POST", body: JSON.stringify(action === "agree" ? { offerId: swap.get.offerId, confirm: true } : {}) });
      alert(result.pending ? result.error : action === "agree" ? `Swapped. The ${swap.get.species} is in your storage.` : "Stopped. Each dinosaur is back with its owner.");
      location.reload();
    } catch (error) {
      alert(error.message || "Could not update the swap.");
      await load();
    }
  }

  document.addEventListener("click", (event) => {
    const start = event.target.closest(".stored-swap");
    if (start && !start.disabled) openStart(start.dataset.slot);
    const action = event.target.closest("[data-swap-action]");
    if (action) act(action);
  });
  load();
})();

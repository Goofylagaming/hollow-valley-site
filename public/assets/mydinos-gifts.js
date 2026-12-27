// Dino gifts on the storage page: a Gift button on each stored dinosaur and a
// panel with the gifts waiting for an answer. Hidden while gifts are off and
// there is nothing left to answer.
(() => {
  const { api, escapeHtml } = window.HDS || {};
  const content = document.getElementById("mydinos-content");
  if (typeof api !== "function" || !content) return;

  let dailyLimit = 3;
  const RESULTS = { accepted: "Accepted", declined: "Declined, dinosaur returned", cancelled: "Cancelled, dinosaur returned", expired: "Not answered in 7 days, dinosaur returned" };

  function describe(dino) {
    const growth = Number(dino.growth) || 0;
    return [`${Math.round(growth <= 1 ? growth * 100 : growth)}% growth`, dino.gender, dino.isPrime ? "PRIME" : ""].filter(Boolean).join(" · ");
  }

  function card(gift, incoming) {
    const waiting = gift.status === "pending";
    const result = waiting ? `Answer by ${new Date(gift.expiresAt).toLocaleDateString("en-AU")}`
      : ["escrowing", "accepting", "returning"].includes(gift.status) ? "Waiting for the game to finish moving it"
        : RESULTS[gift.outcome] || "Finished";
    const button = (decision, label) => `<button class="small-button" data-gift="${escapeHtml(gift.id)}" data-decision="${decision}">${label}</button>`;
    return `<article class="storage-card">
      <small>${incoming ? "FROM" : "TO"} ${escapeHtml(gift.player)}</small>
      <h3>${escapeHtml(gift.dino.species || "Dinosaur")}</h3>
      <small>${escapeHtml(describe(gift.dino))}</small>
      <div class="stat-row"><span>${escapeHtml(result)}</span></div>
      ${waiting ? `<div class="actions">${incoming ? button("accept", "Accept") + button("decline", "Decline") : button("cancel", "Take it back")}</div>` : ""}
    </article>`;
  }

  async function load() {
    const me = await window.HDS.loadMe();
    if (!me?.loggedIn) return;
    let state;
    try { state = await api("/api/dino-gifts"); } catch { return; }
    dailyLimit = state.dailyLimit;
    window.HDS_GIFTS_ENABLED = state.enabled;
    document.querySelectorAll(".stored-gift").forEach((button) => { button.hidden = !state.enabled; });

    let panel = document.getElementById("dino-gifts-panel");
    const incoming = state.incoming.filter((gift) => gift.status !== "accepted");
    const outgoing = state.outgoing.slice(0, 6);
    if (!incoming.length && !outgoing.length) { panel?.remove(); return; }
    if (!panel) {
      panel = document.createElement("section");
      panel.id = "dino-gifts-panel";
      panel.style.marginBottom = "28px";
      content.prepend(panel);
    }
    const group = (title, gifts, isIncoming) => gifts.length
      ? `<div class="list-heading"><span>${title}</span></div><div class="storage-grid">${gifts.map((gift) => card(gift, isIncoming)).join("")}</div>` : "";
    panel.innerHTML = group("GIFTS FOR YOU", incoming, true) + group("GIFTS YOU SENT", outgoing, false);
  }

  async function answer(button) {
    const { gift, decision } = button.dataset;
    if (decision === "decline" && !confirm("Decline this gift? The dinosaur goes back to your friend.")) return;
    button.closest(".actions").querySelectorAll("button").forEach((other) => { other.disabled = true; });
    try {
      const result = await api(`/api/dino-gifts/${encodeURIComponent(gift)}/${decision}`, { method: "POST", body: "{}" });
      alert(result.pending ? result.error : decision === "accept" ? "Accepted. The dinosaur is in your storage." : "Done. The dinosaur is back with its owner.");
      location.reload();
    } catch (error) {
      alert(error.message || "Could not answer the gift.");
      await load();
    }
  }

  async function openGift(slot) {
    const dino = selectedDino(slot);
    if (!dino) return;
    const { dialog, content: body } = openDialogWith("Gift to a friend",
      `Your ${dino.species} leaves your storage and is held until your friend answers. If they don't answer in 7 days, it comes back. You can send ${dailyLimit} gifts a day.`,
      '<p class="section-intro">Loading your friends…</p>');
    const target = body.querySelector(".parked-tools-body");
    let friends;
    try { friends = (await api("/api/friends")).friends; } catch (error) {
      target.innerHTML = `<p class="section-intro">${escapeHtml(error.message)}</p>`;
      return;
    }
    if (!friends.length) {
      target.innerHTML = '<p class="section-intro">You can only gift to friends. <a href="/friends">Add a friend first</a>.</p>';
      return;
    }
    // One ID for this dialog, so pressing Send twice can't send two gifts.
    const requestId = crypto.randomUUID();
    target.innerHTML = `
      <label>Friend
        <select data-gift-friend>${friends.map((friend) => `<option value="${escapeHtml(friend.steamId)}">${escapeHtml(friend.username || "Friend")}</option>`).join("")}</select>
      </label>
      <p class="section-intro" data-gift-status aria-live="polite"></p>
      <div class="actions"><button class="small-button" data-gift-send>Send ${escapeHtml(dino.species)}</button></div>`;
    const send = target.querySelector("[data-gift-send]");
    send.addEventListener("click", async () => {
      send.disabled = true;
      const status = target.querySelector("[data-gift-status]");
      status.textContent = "Sending…";
      try {
        const result = await api("/api/dino-gifts", {
          method: "POST",
          body: JSON.stringify({ slot, recipientSteamId: target.querySelector("[data-gift-friend]").value, requestId, confirm: true }),
        });
        dialog.close();
        alert(result.pending ? result.error : `Sent. ${result.gift.player} can accept it on their Dino Storage page.`);
        location.reload();
      } catch (error) {
        status.textContent = error.message || "Could not send the gift.";
        send.disabled = false;
      }
    });
  }

  document.addEventListener("click", (event) => {
    const giftButton = event.target.closest(".stored-gift");
    if (giftButton && !giftButton.disabled) openGift(giftButton.dataset.slot);
    const answerButton = event.target.closest("[data-gift][data-decision]");
    if (answerButton) answer(answerButton);
  });
  load();
})();

(() => {
  "use strict";
  const { api, escapeHtml: safe } = window.HDS;
  const $ = (id) => document.getElementById(id);
  let me = null;
  let steam = null;
  let state = null;
  let live = [];
  let mine = { selling: [], bidding: [] };
  let items = { dinos: [], skins: [] };
  let busy = false;

  const coin = (n) => Number(n || 0).toLocaleString() + " VC";
  const newKey = () => "auction:" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));

  function alert(message, isError = false) {
    const node = $("auction-alert");
    node.textContent = message || "";
    node.hidden = !message;
    node.classList.toggle("is-error", isError);
    if (message) node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function timeLeft(auction) {
    const ms = Date.parse(auction.endsAt) - Date.now();
    if (auction.status !== "active") return statusLabel(auction);
    if (ms <= 0) return "Ending…";
    const s = Math.ceil(ms / 1000);
    const m = Math.floor(s / 60);
    return m >= 1 ? `${m}m ${String(s % 60).padStart(2, "0")}s left` : `${s}s left`;
  }

  function statusLabel(auction) {
    const labels = {
      escrowing: "Moving into escrow", settling: "Settling", sold: auction.youWon ? "You won" : "Sold",
      unsold: "Not sold", cancelled: "Cancelled", failed: "Delivery failed: refunded", transfer_uncertain: "Staff are checking delivery",
    };
    return labels[auction.status] || auction.status;
  }

  function itemTitle(auction) {
    const item = auction.item || {};
    if (auction.itemType === "skin") return `${item.name || "Skin"} · ${item.species || ""} skin`;
    const growth = Number(item.growth);
    const pct = Number.isFinite(growth) ? ` · ${Math.round(growth <= 1.5 ? growth * 100 : growth)}%` : "";
    return `${item.species || "Dinosaur"}${pct}${item.isPrime ? " · Prime" : ""}`;
  }

  function itemDetail(auction) {
    const item = auction.item || {};
    if (auction.itemType === "skin") return item.premium ? "Premium skin" : "Skin preset";
    const bits = [item.gender, (item.mutations || []).join(", ")].filter(Boolean);
    return bits.join(" · ") || "Parked dinosaur";
  }

  function card(auction, { showBid = true } = {}) {
    const seller = auction.seller?.staff ? "Hollow Valley staff auction" : `Seller: ${auction.seller?.name || "Steam player"}`;
    const price = auction.highBid ? `${coin(auction.highBid)} · ${auction.bidCount} bid${auction.bidCount === 1 ? "" : "s"}` : `Starts at ${coin(auction.startPrice)}`;
    const flags = [
      auction.buyNowPrice ? `Buy now ${coin(auction.buyNowPrice)}` : "",
      auction.hasReserve ? (auction.reserveMet ? "Reserve met" : "Reserve not met") : "",
      auction.highBidderIsYou ? "You are leading" : "",
    ].filter(Boolean).map((text) => `<span class="auction-flag">${safe(text)}</span>`).join("");
    const canBid = showBid && steam && auction.status === "active" && !auction.isYours && !auction.highBidderIsYou;
    const canCancel = auction.isYours && auction.status === "active" && auction.bidCount === 0;
    const reserve = auction.isYours && auction.reservePrice ? `<small>Your hidden reserve: ${coin(auction.reservePrice)}</small>` : "";
    const payout = auction.isYours && auction.status === "sold" && auction.sellerPayout != null ? `<small>You received ${coin(auction.sellerPayout)} after the ${auction.feePercent}% fee</small>` : "";
    return `<article class="storage-card auction-card${auction.highBidderIsYou ? " is-leading" : ""}" data-id="${safe(auction.id)}">
      <small>${safe(auction.itemType === "skin" ? "SKIN" : "PARKED DINOSAUR")} · ${safe(seller)}</small>
      <h3>${safe(itemTitle(auction))}</h3>
      <p class="section-intro">${safe(itemDetail(auction))}</p>
      <div class="stat-row"><span>${safe(price)}</span><span class="auction-time" data-ends="${safe(auction.endsAt)}">${safe(timeLeft(auction))}</span></div>
      <div class="auction-flags">${flags}</div>
      ${reserve}${payout}
      <div class="actions">
        ${canBid ? `<button type="button" class="primary-button green" data-action="bid" data-id="${safe(auction.id)}" data-min="${Number(auction.minimumBid) || 0}" data-buy="${Number(auction.buyNowPrice) || 0}">Bid ${safe(coin(auction.minimumBid))}+</button>` : ""}
        ${canBid && auction.buyNowPrice ? `<button type="button" class="small-button" data-action="buy-now" data-id="${safe(auction.id)}" data-buy="${Number(auction.buyNowPrice)}">Buy now</button>` : ""}
        ${canCancel ? `<button type="button" class="small-button groups-danger" data-action="cancel" data-id="${safe(auction.id)}">Cancel</button>` : ""}
      </div>
    </article>`;
  }

  function empty(text) {
    return `<p class="section-intro auction-empty">${safe(text)}</p>`;
  }

  function render() {
    if (!state) return;
    $("auction-closed").hidden = state.enabled;
    $("auction-app").hidden = !state.enabled;
    if (!state.enabled) return;
    $("auction-rules").textContent = `Auctions run ${state.durationMinutes} minutes. A bid in the last ${Math.round(state.antiSnipeSeconds / 60)} minutes extends the clock. Each bid must beat the last by ${state.minIncrementPercent}%. Sellers pay a ${state.feePercent}% fee on the final price.`;
    $("auction-live-count").textContent = live.length;
    $("auction-balance").textContent = state.balance == null ? "—" : Number(state.balance).toLocaleString();
    $("auction-leading-count").textContent = live.filter((a) => a.highBidderIsYou).length;
    $("auction-live").innerHTML = live.length ? live.map((a) => card(a)).join("") : empty("No auctions are running right now.");

    const signedIn = Boolean(steam);
    $("auction-create-panel").hidden = !signedIn;
    $("auction-mine-panel").hidden = !signedIn;
    if (signedIn) {
      $("auction-fee-note").textContent = `${state.feePercent}% seller fee · up to ${state.maxOpenPerSeller} at once`;
      const options = [
        ...items.dinos.map((d) => `<option value="dino:${safe(d.slot)}">Dinosaur · ${safe(d.species)}${d.isPrime ? " (Prime)" : ""} · slot ${safe(d.slot)}</option>`),
        ...items.skins.map((s) => `<option value="skin:${safe(s.presetId)}">Skin · ${safe(s.name)} (${safe(s.species)})</option>`),
      ];
      $("auction-item").innerHTML = options.length ? options.join("") : '<option value="">Nothing you own can be auctioned yet</option>';
      $("auction-selling").innerHTML = mine.selling.length ? mine.selling.map((a) => card(a, { showBid: false })).join("") : empty("You have not auctioned anything yet.");
      $("auction-bidding").innerHTML = mine.bidding.length ? mine.bidding.map((a) => card(a)).join("") : empty("You have not bid on anything yet.");
    }
  }

  async function loadStaff() {
    if (!me?.user?.is_admin) return;
    $("auction-staff-panel").hidden = false;
    try {
      const data = await api("/api/auctions/admin/all");
      $("auction-staff-list").innerHTML = (data.auctions || []).map((a) =>
        `<div class="groups-row"><span><strong>${safe(itemTitle(a))}</strong> <small>${safe(statusLabel(a))} · ${a.highBid ? safe(coin(a.highBid)) : "no bids"}${a.reservePrice ? " · reserve " + safe(coin(a.reservePrice)) : ""}${a.error ? " · " + safe(a.error) : ""}</small></span>` +
        (a.status === "active" ? `<button type="button" class="small-button groups-danger" data-action="staff-cancel" data-id="${safe(a.id)}">Cancel &amp; refund</button>` : "") + "</div>"
      ).join("") || empty("No auctions yet.");
    } catch (error) {
      $("auction-staff-list").innerHTML = empty(error.message || "Could not load staff view.");
    }
  }

  async function refresh() {
    const listing = await api("/api/auctions");
    state = listing.state;
    live = listing.auctions || [];
    if (steam && state.enabled) {
      const [mineResult, itemResult] = await Promise.all([
        api("/api/auctions/mine").catch(() => ({ selling: [], bidding: [] })),
        api("/api/auctions/my-items").catch(() => ({ dinos: [], skins: [] })),
      ]);
      mine = mineResult;
      items = itemResult;
    }
    render();
    if (state.enabled) await loadStaff();
  }

  async function guarded(task) {
    if (busy) return;
    busy = true;
    try { await task(); } catch (error) { alert(error.message || "Something went wrong.", true); }
    finally { busy = false; await refresh().catch(() => {}); }
  }

  function bid(id, amount, label) {
    if (!window.confirm(`${label} ${coin(amount)}? The coins are held now and returned straight away if someone outbids you.`)) return;
    return guarded(async () => {
      const result = await api(`/api/auctions/${encodeURIComponent(id)}/bid`, { method: "POST", body: JSON.stringify({ amount, confirm: true }) });
      alert(result.boughtOutright ? "You bought it. It will be delivered shortly." : result.extended ? "Bid placed. The auction was extended." : "Bid placed. You are leading.");
    });
  }

  function readPrice(id) {
    const raw = $(id).value.trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : NaN;
  }

  function wire() {
    document.querySelector("main").addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const id = target.dataset.id;
      if (target.dataset.action === "bid") {
        const min = Number(target.dataset.min);
        const raw = window.prompt(`Your bid in Valley Coin (minimum ${min.toLocaleString()}):`, String(min));
        if (raw === null) return;
        const amount = Number(raw);
        if (!Number.isSafeInteger(amount) || amount < min) return alert(`Enter a whole number of at least ${min.toLocaleString()}.`, true);
        bid(id, amount, "Bid");
      }
      if (target.dataset.action === "buy-now") bid(id, Number(target.dataset.buy), "Buy now for");
      if (target.dataset.action === "cancel" && window.confirm("Cancel this auction? The item comes back to you.")) {
        guarded(async () => {
          await api(`/api/auctions/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
          alert("Auction cancelled. The item is on its way back.");
        });
      }
      if (target.dataset.action === "staff-cancel" && window.confirm("Cancel this auction and refund any held bid?")) {
        guarded(async () => {
          await api(`/api/auctions/admin/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
          alert("Auction cancelled and refunded.");
        });
      }
    });

    $("auction-create-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const [itemType, ...rest] = String($("auction-item").value || "").split(":");
      const ref = rest.join(":");
      if (!itemType || !ref) return alert("Choose something to auction.", true);
      const startPrice = readPrice("auction-start");
      const buyNowPrice = readPrice("auction-buy-now");
      const reservePrice = readPrice("auction-reserve");
      if (!startPrice || Number.isNaN(buyNowPrice) || Number.isNaN(reservePrice)) return alert("Prices must be whole numbers of Valley Coin.", true);
      const label = $("auction-item").selectedOptions[0]?.textContent || "this item";
      if (!window.confirm(`Start a ${state.durationMinutes}-minute auction for ${label} from ${coin(startPrice)}? It leaves your collection until the auction ends.`)) return;
      guarded(async () => {
        await api("/api/auctions", {
          method: "POST",
          body: JSON.stringify({ itemType, slot: itemType === "dino" ? ref : undefined, presetId: itemType === "skin" ? ref : undefined, startPrice, buyNowPrice, reservePrice, idempotencyKey: newKey() }),
        });
        event.target.reset();
        alert("Auction started.");
      });
    });

    $("auction-staff-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const itemType = $("auction-staff-type").value;
      const ref = $("auction-staff-ref").value.trim();
      const startPrice = readPrice("auction-staff-start");
      const buyNowPrice = readPrice("auction-staff-buy-now");
      const reservePrice = readPrice("auction-staff-reserve");
      if (!ref || !startPrice || Number.isNaN(buyNowPrice) || Number.isNaN(reservePrice)) return alert("Fill in the item and whole-number prices.", true);
      if (!window.confirm("Start this staff auction? Its proceeds are removed from circulation.")) return;
      guarded(async () => {
        await api("/api/auctions/admin", {
          method: "POST",
          body: JSON.stringify({ itemType, slot: itemType === "dino" ? ref : undefined, presetId: itemType === "skin" ? ref : undefined, startPrice, buyNowPrice, reservePrice, idempotencyKey: newKey() }),
        });
        event.target.reset();
        alert("Staff auction started.");
      });
    });
  }

  function tick() {
    document.querySelectorAll(".auction-time[data-ends]").forEach((node) => {
      const card = node.closest("[data-id]");
      const auction = [...live, ...mine.selling, ...mine.bidding].find((a) => a.id === card?.dataset.id);
      if (auction) node.textContent = timeLeft(auction);
    });
  }

  async function init() {
    me = await window.HDS.loadMe().catch(() => null);
    steam = me?.loggedIn && /^\d{17}$/.test(String(me.user?.steam_id || "")) ? String(me.user.steam_id) : null;
    wire();
    try { await refresh(); } catch (error) { alert(error.message || "Auctions could not load.", true); }
    setInterval(tick, 1000);
    setInterval(() => { if (!busy && !document.hidden) refresh().catch(() => {}); }, 20000);
  }

  init();
})();

// Past prices and the wishlist on the player market page.
(() => {
  const { api, escapeHtml } = window.HDS || {};
  const section = document.getElementById("market-wishlist");
  if (typeof api !== "function" || !section) return;
  const coins = (value) => `${Number(value).toLocaleString()} Valley Coin`;
  const plain = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let prices = [];
  let matched = new Set();

  // Same size groups as the store: under 50%, 50 to 74%, 75% and up, Prime.
  const tierOf = (card) => (card.dataset.prime === "true" ? "prime" : card.dataset.size >= 75 ? "high" : card.dataset.size >= 50 ? "mid" : "starter");

  function decorate() {
    document.querySelectorAll("#listings-grid [data-listing]").forEach((card) => {
      const past = prices.find((entry) => plain(entry.species) === plain(card.dataset.species) && entry.tier === tierOf(card));
      const hint = card.querySelector("[data-price-hint]");
      hint.textContent = past ? `Similar sold for about ${coins(past.median)} (${past.sold} sold in 90 days)` : "No similar sales in the last 90 days";
      card.querySelector("[data-wish-match]").hidden = !matched.has(card.dataset.listing);
    });
  }

  function describe(wish) {
    return [wish.gender, wish.primeOnly ? "Prime" : "", wish.mutation ? `with ${wish.mutation}` : "", wish.maxPrice ? `up to ${coins(wish.maxPrice)}` : ""].filter(Boolean).join(" · ") || "Any";
  }

  async function loadWishlist() {
    const { wishes, limit } = await api("/api/marketplace/wishlist");
    matched = new Set(wishes.flatMap((wish) => (wish.matches || []).map(String)));
    section.hidden = false;
    section.querySelector("[data-wishes]").innerHTML = wishes.length ? wishes.map((wish) => `
      <div class="storage-card">
        <h3>${escapeHtml(wish.species)}</h3>
        <small>${escapeHtml(describe(wish))}</small>
        <div class="stat-row"><span>${wish.matches?.length ? `${wish.matches.length} listed now` : "None listed yet"}</span></div>
        <div class="actions"><button class="small-button" data-remove-wish="${wish.id}">Remove</button></div>
      </div>`).join("") : '<p class="section-intro">Add a dinosaur and matching listings are marked here.</p>';
    section.querySelector("form button").disabled = wishes.length >= limit;
    decorate();
  }

  const status = section.querySelector("[data-wish-status]");
  section.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api("/api/marketplace/wishlist", { method: "POST", body: JSON.stringify({
        species: form.get("species"), gender: form.get("gender"), mutation: form.get("mutation"), maxPrice: form.get("maxPrice"), primeOnly: form.get("primeOnly") === "on",
      }) });
      event.target.reset();
      status.textContent = "Added.";
      await loadWishlist();
    } catch (error) { status.textContent = error.message; }
  });
  section.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-wish]");
    if (!button) return;
    button.disabled = true;
    try {
      await api(`/api/marketplace/wishlist/${button.dataset.removeWish}`, { method: "DELETE" });
      await loadWishlist();
    } catch (error) { status.textContent = error.message; button.disabled = false; }
  });

  document.addEventListener("hv:listings", decorate);
  api("/api/marketplace/prices").then((result) => { prices = result.prices; decorate(); }).catch(() => {});
  api("/api/species").then((list) => {
    section.querySelector("select[name=species]").innerHTML = list.map((entry) => `<option>${escapeHtml(entry.name)}</option>`).join("");
  }).catch(() => {});
  window.HDS.loadMe().then((me) => { if (me?.loggedIn) return loadWishlist(); }).catch(() => {});
})();

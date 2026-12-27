const { api, escapeHtml } = window.HDS;

// One key per purchase attempt. It is kept when the request fails without a
// clear answer (network error, timeout, 5xx) so a retry cannot buy twice, and
// dropped after success or a definite rejection so the next click is new.
const purchaseKeys = new Map();
function purchaseKey(op) {
  if (!purchaseKeys.has(op)) {
    const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    purchaseKeys.set(op, random.replace(/[^A-Za-z0-9_-]/g, ""));
  }
  return purchaseKeys.get(op);
}
function settlePurchaseKey(op, err) {
  const status = Number(err?.status);
  if (!err || (status >= 400 && status < 500)) purchaseKeys.delete(op);
}

let speciesById = {};
let catalog = [];
let activeFilter = "all";
let marketplaceState = { officialWritesEnabled: false, p2pWritesEnabled: false, p2pBuyEnabled: false };
let myListingIds = new Set();
let currentUser = null;
function renderMarketplaceState() {
  const banner = document.getElementById("market-state-banner");
  const detail = document.getElementById("market-state-detail");
  if (!banner || !detail) return;

  const official = marketplaceState.officialWritesEnabled === true;
  const p2p = marketplaceState.p2pWritesEnabled === true;
  banner.classList.toggle("online", official || p2p);
  banner.classList.toggle("offline", !official && !p2p);
  const label = banner.querySelector("b");
  if (official && p2p) {
    label.textContent = "Marketplace fully online";
    detail.textContent = "Official purchases and survivor trading are enabled.";
  } else if (official) {
    label.textContent = "Official catalog online";
    detail.textContent = "Survivor trading is temporarily read-only.";
  } else if (p2p) {
    label.textContent = "Survivor trading online";
    detail.textContent = "Official catalog purchases are temporarily disabled.";
  } else {
    label.textContent = "Marketplace read-only";
    detail.textContent = "Browse only — purchases and listings are temporarily disabled.";
  }
}

async function loadSpeciesMap() {
  const list = await api("/api/species");
  speciesById = Object.fromEntries(list.map((s) => [s.id, s]));
}

function listingSkinColor(color) {
  if (!color || typeof color !== "object") return "";
  const clamp = (value) => Math.max(0, Math.min(255, Math.round((Number(value) || 0) * 255)));
  return `rgb(${clamp(color.r)}, ${clamp(color.g)}, ${clamp(color.b)})`;
}

function listingSkinPreview(skin) {
  if (!skin || typeof skin !== "object") return "";
  const colors = ["body", "markings", "flank", "underbelly", "eyes"]
    .map((key) => listingSkinColor(skin[key]))
    .filter(Boolean);
  if (!colors.length) return "";
  return `<div class="dino-skin-row market-skin-preview">
    <div class="dino-skin-swatches">${colors.map((color) => `<i style="background:${escapeHtml(color)}"></i>`).join("")}</div>
    <small>Pattern ${Number(skin.patternIndex ?? 0)} · Theme ${Number(skin.themeIndex ?? 0)}</small>
  </div>`;
}

async function loadMyListingIds() {
  myListingIds = new Set();
  try {
    const me = await window.HDS.loadMe();
    if (!me?.loggedIn) return;
    const mine = await api("/api/marketplace/listings/mine");
    myListingIds = new Set((Array.isArray(mine) ? mine : []).map((listing) => String(listing.id)));
  } catch (err) {
    console.warn("Could not identify own marketplace listings", err);
  }
}

function sortCatalog(list) {
  const mode = document.getElementById("sort-select").value;
  const copy = [...list];
  if (mode === "price-asc") copy.sort((a, b) => shopPrice(a) - shopPrice(b));
  if (mode === "price-desc") copy.sort((a, b) => shopPrice(b) - shopPrice(a));
  if (mode === "size-desc") copy.sort((a, b) => b.size_percent - a.size_percent);
  return copy;
}

// Dino Shop deals: sale and supporter prices and limited stock, when on.
function shopPrice(entry) {
  return Number(entry.pricing?.final ?? entry.price) || 0;
}
function shopSoldOut(entry) {
  return Boolean(entry.stock && Number(entry.stock.remaining) <= 0);
}
function shopPriceMarkup(entry) {
  const final = shopPrice(entry);
  if (final === Number(entry.price)) return `${Number(entry.price).toLocaleString()} Valley Coin`;
  return `<s>${Number(entry.price).toLocaleString()}</s> <b>${final.toLocaleString()} Valley Coin</b>`;
}
function shopDealMarkup(entry) {
  const p = entry.pricing || {};
  const tags = [];
  if (p.salePercent) tags.push(`${p.salePercent}% off · ${escapeHtml(p.sale?.name || "Sale")}`);
  if (p.supporterPercent) tags.push(`${p.supporterPercent}% supporter discount`);
  if (p.floor) tags.push(`Minimum price ${Number(p.floor).toLocaleString()} VC`);
  if (entry.stock) tags.push(shopSoldOut(entry) ? "Sold out" : `${Number(entry.stock.remaining).toLocaleString()} left`);
  return tags.length ? `<div class="market-tier-meta" style="flex-wrap:wrap;gap:6px">${tags.map((t) => `<span class="prime-badge" style="background:rgba(255,255,255,.08)">${t}</span>`).join("")}</div>` : "";
}
function renderShopExtras() {
  const tiers = new Map();
  catalog.forEach((entry) => {
    const key = entry.growth_tier || String(entry.size_percent);
    if (!tiers.has(key)) tiers.set(key, entry.growth_tier_label || `${entry.size_percent}%`);
  });
  const select = document.getElementById("tier-select");
  if (select && select.options.length <= 1) {
    [...tiers.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).forEach(([key, label]) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = label + (key === "75" ? " Prime" : "");
      select.append(option);
    });
  }
  const extra = [...tiers.keys()].filter((key) => key === "25" || key === "100");
  const note = document.getElementById("shop-extra-note");
  if (note && extra.length) {
    note.hidden = false;
    note.textContent = `Also available: ${extra.map((key) => key + "% growth").join(" and ")}, without Prime.`;
  }
  const sales = new Map();
  catalog.forEach((entry) => { if (entry.pricing?.sale) sales.set(entry.pricing.sale.id, entry.pricing.sale); });
  const salesNote = document.getElementById("shop-sales-note");
  if (salesNote) {
    salesNote.textContent = [...sales.values()].map((sale) => `${sale.name}: ends ${new Date(sale.endsAt).toLocaleString()}`).join(" · ");
  }
}

// Staff panel for Dino Shop sales and limited stock (admins only, deals on).
async function loadDealsAdmin() {
  const panel = document.getElementById("shop-deals-admin");
  if (!panel || !currentUser?.user?.is_admin) return;
  let state;
  try { state = await api("/api/marketplace/deals"); } catch { return; }
  if (!state.enabled) return;
  panel.hidden = false;
  const sales = (state.sales || []).map((sale) =>
    `<div class="stat-row"><span><b>${escapeHtml(sale.name)}</b> · ${sale.percent}% off ${escapeHtml(sale.scope === "all" ? "everything" : sale.scope + " " + (sale.target || ""))} · ${new Date(sale.starts_at).toLocaleString()} → ${new Date(sale.ends_at).toLocaleString()}</span>` +
    `<button class="small-button" data-deal="end" data-id="${escapeHtml(sale.id)}">End now</button></div>`).join("") || '<p class="section-intro">No sales running or scheduled.</p>';
  const stock = (state.stock || []).map((row) => `<div class="stat-row"><span>${escapeHtml(row.catalogId)}</span><span>${Number(row.remaining)} of ${Number(row.initial)} left</span></div>`).join("");
  panel.innerHTML = `
    <div><p class="overline green">STAFF · DINO SHOP DEALS</p><h2>Sales and limited stock.</h2>
    <p class="section-intro">Supporter discounts: ${state.supporterPercent.supporter}% / ${state.supporterPercent.guardian}% / ${state.supporterPercent.legend}% (Supporter / Guardian / Legend). 75% Prime never goes below its minimum.</p></div>
    <form id="deal-sale-form" class="actions" style="gap:8px;flex-wrap:wrap">
      <input name="name" placeholder="Sale name" required maxlength="80">
      <select name="scope"><option value="all">Everything</option><option value="species">One species</option><option value="tier">One growth tier</option><option value="item">One item</option></select>
      <input name="target" placeholder="species id, tier (49/75/25/100) or item id">
      <input name="percent" type="number" min="1" max="90" placeholder="% off" required style="width:80px">
      <input name="hours" type="number" min="1" max="720" placeholder="hours" required style="width:80px">
      <button class="small-button" type="submit">Start sale</button>
    </form>
    ${sales}
    <form id="deal-stock-form" class="actions" style="gap:8px;flex-wrap:wrap;margin-top:12px">
      <input name="catalogId" placeholder="item id, e.g. dino:tyrannosaurus:75" required>
      <input name="remaining" type="number" min="0" placeholder="stock (blank = unlimited)" style="width:200px">
      <button class="small-button" type="submit">Set stock</button>
    </form>
    ${stock}
    <p class="section-intro" id="deal-admin-message"></p>`;
  const say = (text) => { const node = document.getElementById("deal-admin-message"); if (node) node.textContent = text; };
  const refreshAll = async () => { catalog = await api("/api/marketplace/catalog"); renderShopExtras(); renderCatalog(); await loadDealsAdmin(); };
  panel.querySelector("#deal-sale-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = new FormData(event.target);
    try {
      await api("/api/marketplace/deals/sale", { method: "POST", body: JSON.stringify({
        name: f.get("name"), scope: f.get("scope"), target: f.get("target"), percent: Number(f.get("percent")),
        endsAt: new Date(Date.now() + Number(f.get("hours")) * 3600000).toISOString(),
      }) });
      await refreshAll();
    } catch (error) { say(error.message || "Could not start the sale."); }
  });
  panel.querySelector("#deal-stock-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = new FormData(event.target);
    const raw = String(f.get("remaining") || "").trim();
    try {
      await api("/api/marketplace/deals/stock", { method: "POST", body: JSON.stringify({ catalogId: f.get("catalogId"), remaining: raw === "" ? null : Number(raw) }) });
      await refreshAll();
    } catch (error) { say(error.message || "Could not set stock."); }
  });
  panel.querySelectorAll("[data-deal='end']").forEach((button) => button.addEventListener("click", async () => {
    try { await api("/api/marketplace/deals/end-sale", { method: "POST", body: JSON.stringify({ saleId: button.dataset.id }) }); await refreshAll(); }
    catch (error) { say(error.message || "Could not end the sale."); }
  }));
}

function renderCatalog() {
  const grid = document.getElementById("catalog-grid");
  let filtered = catalog.filter((entry) => {
    const species = speciesById[entry.species_id];
    const growth = Number(entry.size_percent || 0);
    const validOfficialTier =
      (growth === 50 && entry.is_prime !== true)
      || (growth === 75 && entry.is_prime === true)
      || ((growth === 25 || growth === 100) && entry.is_prime !== true);
    const tierFilter = document.getElementById("tier-select")?.value || "all";
    const search = (document.getElementById("shop-search")?.value || "").trim().toLowerCase();
    const saleOnly = document.getElementById("sale-only")?.checked === true;
    const tierKey = entry.growth_tier || String(growth);
    return validOfficialTier
      && (activeFilter === "all" || species?.category === activeFilter)
      && (tierFilter === "all" || tierKey === tierFilter)
      && (!search || String(species?.name || entry.species_id).toLowerCase().includes(search))
      && (!saleOnly || Number(entry.pricing?.salePercent) > 0);
  });
  filtered = sortCatalog(filtered);
  if (!filtered.length) {
    grid.innerHTML = '<p class="section-intro">No dinos match that filter.</p>';
    return;
  }

  const groups = new Map();
  filtered.forEach((entry) => {
    if (!groups.has(entry.species_id)) groups.set(entry.species_id, []);
    groups.get(entry.species_id).push(entry);
  });

  grid.innerHTML = [...groups.entries()].map(([speciesId, entries]) => {
    const species = speciesById[speciesId] || { name: speciesId, art: "carno", role: "" };
    const options = entries.map((entry) => `
      <div class="market-tier ${entry.is_prime ? "prime" : ""}" data-id="${entry.id}">
        <div class="market-tier-title"><b>${escapeHtml(entry.growth_tier_label || (entry.is_prime ? "Prime" : entry.size_percent + "%"))}</b>${entry.is_prime ? '<span class="prime-badge">PRIME</span>' : ""}</div>
        <div class="market-tier-meta"><span>${shopPriceMarkup(entry)}</span><span>${entry.size_percent}% growth</span></div>
        ${shopDealMarkup(entry)}
        <div class="market-tier-actions">
          <button class="small-button buy-catalog-btn" data-id="${entry.id}" data-size="${entry.size_percent}" ${marketplaceState.officialWritesEnabled === true && !shopSoldOut(entry) ? "" : "disabled"}>${shopSoldOut(entry) ? "Sold out" : marketplaceState.officialWritesEnabled === true ? "Buy" : "Offline"}</button>
          ${currentUser?.user?.is_admin ? `<button class="small-button admin-catalog-edit" data-id="${entry.id}">Edit</button>` : ""}
        </div>
      </div>`).join("");

    return `<article class="dino-card market-species-card" data-species="${escapeHtml(speciesId)}">
      <div class="dino-info"><div><small>${escapeHtml((species.role || "").toUpperCase())}</small><h3>${escapeHtml(species.name)}</h3></div></div>
      <div class="market-tier-list">${options}</div>
    </article>`;
  }).join("");

  grid.querySelectorAll(".buy-catalog-btn").forEach((btn) => btn.addEventListener("click", async () => {
    if (marketplaceState.officialWritesEnabled !== true) return;
    const me = await window.HDS.loadMe();
    if (!me.loggedIn) return alert("Log in with Discord or Steam to buy a dino.");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Purchasing...";
    try {
      const op = `catalog:${btn.dataset.id}`;
      let result;
      try {
        result = await api(`/api/marketplace/catalog/${btn.dataset.id}/buy`, {
          method: "POST",
          body: JSON.stringify({ idempotencyKey: purchaseKey(op) }),
        });
      } catch (err) {
        settlePurchaseKey(op, err);
        throw err;
      }
      settlePurchaseKey(op);
      if (result.fulfilled || result.order?.status === "fulfilled") {
        alert("Purchased! The dino is now available in My Dinos.");
        window.location.href = "/mydinos";
        return;
      }
      alert("Order accepted. DinoStorage delivery is processing. Track it under Your Store Orders.");
      btn.textContent = "Processing";
      await loadMyOrders();
    } catch (err) {
      alert(err.message || "Failed to purchase dino");
      btn.disabled = false;
      btn.textContent = origText;
    }
  }));

  grid.querySelectorAll(".admin-catalog-edit").forEach((btn) => btn.addEventListener("click", async () => {
    const entry = catalog.find((item) => String(item.id) === String(btn.dataset.id));
    if (!entry) return;
    const minimum = Number(entry.size_percent) === 75 ? 50000 : 1;
    const priceRaw = prompt(
      Number(entry.size_percent) === 75
        ? "Valley Coin price (75% Prime minimum: 50,000):"
        : "Valley Coin price:",
      String(entry.price)
    );
    if (priceRaw === null) return;
    const price = Number(priceRaw);
    if (!Number.isSafeInteger(price) || price < minimum) {
      return alert(Number(entry.size_percent) === 75
        ? "75% Prime dinos cannot be priced below 50,000 Valley Coin."
        : "Price must be a positive whole number.");
    }
    const active = confirm("Keep this marketplace option enabled?\nOK = enabled · Cancel = disabled");
    btn.disabled = true;
    try {
      const result = await api(`/api/marketplace/catalog/${encodeURIComponent(entry.id)}`, {
        method: "PUT",
        body: JSON.stringify({ price, active }),
      });
      const updated = result.item;
      if (updated) {
        entry.price = Number(updated.price);
        entry.size_percent = Number(updated.payload?.growthPercent ?? updated.payload?.sizePercent ?? entry.size_percent);
        entry.is_prime = Boolean(updated.payload?.isPrime);
      }
      if (!active) catalog = catalog.filter((item) => item.id !== entry.id);
      renderCatalog();
    } catch (err) {
      alert(err.message || "Could not update marketplace option.");
      btn.disabled = false;
    }
  }));
}

async function loadListings() {
  const grid = document.getElementById("listings-grid");
  try {
    const listings = await api("/api/marketplace/listings");
    if (!listings.length) {
      grid.innerHTML = `<div class="empty-roster"><strong>No listings yet</strong><span>Players can list their own dinos for sale from My Dinos.</span></div>`;
      return;
    }
    grid.innerHTML = listings
      .map((listing) => {
        const species = speciesById[listing.species_id] || { name: listing.species_id };
        const isMine = myListingIds.has(String(listing.id));
        const buyEnabled = marketplaceState.p2pBuyEnabled === true && !isMine;
        const buttonText = isMine ? "Your Listing" : marketplaceState.p2pBuyEnabled === true ? "Buy" : "Buying Coming Online";
        const mutations = Array.isArray(listing.mutations) ? listing.mutations : [];
        return `<div class="storage-card" data-listing="${escapeHtml(listing.id)}" data-species="${escapeHtml(listing.species_id)}" data-size="${Number(listing.size_percent || 0)}" data-prime="${listing.is_prime ? "true" : "false"}">
          <h3>${escapeHtml(listing.nickname || species.name)}</h3>
          <div data-wish-match hidden><small>★ On your wishlist</small></div>
          <small>${Number(listing.size_percent || 0)}% growth${listing.gender ? ` · ${escapeHtml(listing.gender)}` : ""}${listing.is_prime ? " · PRIME" : ""}</small>
          ${mutations.length ? `<div class="market-listing-meta">${mutations.slice(0,4).map((mutation) => `<span>${escapeHtml(mutation)}</span>`).join("")}</div>` : ""}
          ${listingSkinPreview(listing.skin)}
          <div class="stat-row"><span>${Number(listing.price || 0).toLocaleString()} Valley Coin</span></div>
          <small data-price-hint></small>
          <div class="actions"><button class="small-button buy-listing-btn" data-id="${listing.id}" ${buyEnabled ? "" : "disabled"}>${buttonText}</button></div>
        </div>`;
      })
      .join("");
    document.dispatchEvent(new CustomEvent("hv:listings"));
    grid.querySelectorAll(".buy-listing-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!marketplaceState.p2pBuyEnabled || myListingIds.has(String(btn.dataset.id))) return;
        const me = await window.HDS.loadMe();
        if (!me.loggedIn) return alert("Log in with Discord or Steam to buy a dino.");
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = "Purchasing...";
        try {
          const op = `listing:${btn.dataset.id}`;
          try {
            await api(`/api/marketplace/listings/${btn.dataset.id}/buy`, {
              method: "POST",
              body: JSON.stringify({ idempotencyKey: purchaseKey(op) }),
            });
          } catch (err) {
            settlePurchaseKey(op, err);
            throw err;
          }
          settlePurchaseKey(op);
          alert("Purchased! The dino has been transferred straight to your 'My Dinos' storage and can be redeemed in-game at any time.");
          window.location.href = "/mydinos";
        } catch (err) {
          alert(err.message || "Failed to buy listing");
          btn.disabled = false;
          btn.textContent = origText;
        }
      })
    );
  } catch (err) {
    console.error("Failed to load listings", err);
  }
}

async function loadMyOrders() {
  const section = document.getElementById("my-orders-section");
  const grid = document.getElementById("my-orders-grid");
  if (!section || !grid) return;
  const me = await window.HDS.loadMe();
  if (!me.loggedIn) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  try {
    const orders = await api("/api/marketplace/orders/mine");
    if (!Array.isArray(orders) || !orders.length) {
      grid.innerHTML = `<div class="empty-roster"><strong>No official store orders</strong><span>Official catalog purchases will appear here while DinoStorage delivers them.</span></div>`;
      return;
    }
    grid.innerHTML = orders.map((order) => {
      const item = order.itemSnapshot || {};
      const payload = item.payload || {};
      const status = String(order.status || "unknown");
      const detail = status === "fulfilled"
        ? `Available in My Dinos${order.fulfillment?.slot ? ` · ${escapeHtml(order.fulfillment.slot)}` : ""}`
        : status === "pending"
          ? "DinoStorage delivery processing"
          : status === "refunded"
            ? "Valley Coin refunded"
            : status === "failed"
              ? escapeHtml(order.error || "Delivery failed")
              : escapeHtml(status);
      return `<div class="storage-card">
        <h3>${escapeHtml(item.name || payload.species || order.catalog_id || "Official dino")}</h3>
        <small>${Number(payload.growthPercent ?? payload.sizePercent ?? 75)}% growth</small>
        <div class="market-listing-meta">
          <span>${Number(order.price || 0).toLocaleString()} Valley Coin</span>
          <span class="listing-status-pill">${escapeHtml(status)}</span>
        </div>
        <p class="section-intro">${detail}</p>
        ${status === "fulfilled" ? `<div class="actions"><a class="small-button" href="/mydinos">Open My Dinos</a></div>` : ""}
      </div>`;
    }).join("");
  } catch (error) {
    grid.innerHTML = `<div class="empty-roster"><strong>Store orders unavailable</strong><span>${escapeHtml(error.message || "Could not load orders.")}</span></div>`;
  }
}

async function loadMyListings() {
  const section = document.getElementById("my-listings-section");
  const grid = document.getElementById("my-listings-grid");
  if (!section || !grid) return;
  const me = await window.HDS.loadMe();
  if (!me.loggedIn) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  try {
    const listings = await api("/api/marketplace/listings/mine");
    if (!Array.isArray(listings) || !listings.length) {
      grid.innerHTML = `<div class="empty-roster"><strong>No marketplace listings</strong><span>List a parked dinosaur from My Dinos.</span></div>`;
      return;
    }
    grid.innerHTML = listings.map((listing) => {
      const mutations = Array.isArray(listing.mutations) ? listing.mutations : [];
      const active = String(listing.status || "") === "active";
      const cancelEnabled = active && marketplaceState.p2pCancelEnabled === true;
      return `<div class="storage-card">
        <h3>${escapeHtml(listing.species_id || "Unknown dino")}</h3>
        <small>${Number(listing.size_percent || 0)}% growth${listing.gender ? ` · ${escapeHtml(listing.gender)}` : ""}${listing.is_prime ? " · PRIME" : ""}</small>
        <div class="market-listing-meta">
          <span>${Number(listing.price || 0).toLocaleString()} Valley Coin</span>
          <span class="listing-status-pill">${escapeHtml(listing.status || "unknown")}</span>
        </div>
        ${mutations.length ? `<div class="market-listing-meta">${mutations.slice(0,4).map((mutation) => `<span>${escapeHtml(mutation)}</span>`).join("")}</div>` : ""}
        ${listingSkinPreview(listing.skin)}
        <div class="actions">${active ? `<button class="small-button cancel-listing-btn" data-id="${escapeHtml(listing.id)}" ${cancelEnabled ? "" : "disabled"}>${cancelEnabled ? "Cancel listing" : "Cancellation locked"}</button>` : ""}</div>
      </div>`;
    }).join("");

    grid.querySelectorAll(".cancel-listing-btn:not([disabled])").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirm("Cancel this listing and return the dino from escrow to My Dinos?")) return;
        button.disabled = true;
        button.textContent = "Returning...";
        try {
          await api(`/api/marketplace/listings/${encodeURIComponent(button.dataset.id)}/cancel`, { method: "POST" });
          await Promise.all([loadMyListingIds(), loadListings(), loadMyListings()]);
        } catch (error) {
          alert(error.message || "Could not cancel listing.");
          button.disabled = false;
          button.textContent = "Cancel listing";
        }
      });
    });
  } catch (error) {
    grid.innerHTML = `<div class="empty-roster"><strong>Your listings are unavailable</strong><span>${escapeHtml(error.message || "Could not load listings.")}</span></div>`;
  }
}

document.querySelectorAll(".filter").forEach((filter) => {
  filter.addEventListener("click", () => {
    document.querySelectorAll(".filter").forEach((f) => f.classList.toggle("active", f === filter));
    activeFilter = filter.dataset.filter;
    renderCatalog();
  });
});

document.getElementById("sort-select")?.addEventListener("change", renderCatalog);

async function init() {
  await loadSpeciesMap();
  currentUser = await window.HDS.loadMe();
  try {
    marketplaceState = await api("/api/marketplace/state");
  } catch {
    marketplaceState = { officialWritesEnabled: false, p2pWritesEnabled: false, p2pBuyEnabled: false };
  }
  renderMarketplaceState();
  await settle(loadMyListingIds);
  ["tier-select", "sale-only"].forEach((id) => document.getElementById(id)?.addEventListener("change", renderCatalog));
  document.getElementById("shop-search")?.addEventListener("input", renderCatalog);
  await loadCatalogSection();
  // Each section loads on its own: one slow service never blanks the rest.
  await settle(loadDealsAdmin);
  await settle(loadListings);
  await settle(loadMyOrders);
  await settle(loadMyListings);
}

async function settle(load) {
  try { await load(); } catch (error) { console.warn("[marketplace]", error?.message || error); }
}

async function loadCatalogSection() {
  const grid = document.getElementById("catalog-grid");
  try {
    catalog = await api("/api/marketplace/catalog");
    renderShopExtras();
    renderCatalog();
  } catch (error) {
    catalog = [];
    if (!grid) return;
    grid.innerHTML = `<div class="empty-roster"><strong>The shop is reconnecting</strong><span>The dinosaur catalog could not load just now. Please try again in a moment.</span><button type="button" class="secondary-button" id="catalog-retry">Try again</button></div>`;
    document.getElementById("catalog-retry")?.addEventListener("click", () => {
      grid.innerHTML = `<div class="empty-roster"><strong>Loading…</strong></div>`;
      loadCatalogSection();
    });
  }
}

init().catch((error) => console.warn("[marketplace] init", error?.message || error));

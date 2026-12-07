const { api, escapeHtml } = window.HDS;

let currentStatus = null;
let currentMe = { loggedIn: false, user: null };
let reconcileAttempted = false;
let discordSyncAttemptedKey = null;
let discordSyncState = null;

function activeManagedSubscription(status) {
  return Boolean(
    status?.managed &&
    !["canceled", "incomplete_expired"].includes(status.stripe_status)
  );
}

function queueStatusRefresh() {
  setTimeout(loadPage, 1200);
  setTimeout(loadPage, 3500);
}

function renderAccountStatus(me = currentMe, syncState = discordSyncState) {
  const host = document.getElementById("supporter-account-status");
  if (!host) return;

  if (!me?.loggedIn || !me?.user) {
    host.innerHTML = `
      <div class="summary-tile"><small>STEAM ACCOUNT</small><b>Not signed in</b><span>Steam is required for supporter rewards.</span></div>
      <div class="summary-tile"><small>DISCORD ACCOUNT</small><b>Not linked</b><span>Discord linking enables automatic supporter roles.</span></div>
    `;
    return;
  }

  const steamLinked = Boolean(me.user.steam_id);
  const discordLinked = Boolean(me.user.discord_id);
  const syncingRole = discordLinked && syncState === null && discordSyncAttemptedKey !== null;

  let roleLabel = "Waiting for Discord";
  let roleDetail = "Link Discord to sync supporter roles.";
  if (discordLinked && syncState?.error) {
    roleLabel = "Sync unavailable";
    roleDetail = syncState.error;
  } else if (discordLinked && syncState?.configured === false) {
    roleLabel = "Not configured";
    roleDetail = "Discord role automation is not configured.";
  } else if (discordLinked && syncState?.skipped) {
    roleLabel = syncState.reason === "preview" ? "Preview mode" : "Role sync not active";
    roleDetail = syncState.reason === "preview"
      ? "Discord roles stay unchanged while you use this preview."
      : "Automatic membership role updates are not active yet.";
  } else if (discordLinked && syncState?.linked) {
    roleLabel = syncState.roleName || "No supporter role";
    roleDetail = syncState.changed ? "Role updated from your current membership." : "Discord role is already in sync.";
  } else if (discordLinked) {
    roleLabel = "Checking…";
    roleDetail = "Checking supporter role sync.";
  }

  const steamAction = steamLinked
    ? '<span>Rewards are attached to this Steam-linked account.</span>'
    : '<a class="small-button" href="/auth/steam?returnTo=/supporter">Link Steam</a>';
  const discordAction = discordLinked
    ? '<span>Discord identity is linked to this portal account.</span>'
    : me.discordLoginConfigured
      ? '<a class="small-button" href="/auth/discord">Link Discord</a>'
      : '<span>Discord linking is not configured.</span>';

  host.innerHTML = `
    <div class="summary-tile"><small>STEAM ACCOUNT</small><b>${steamLinked ? "Linked" : "Required"}</b>${steamAction}</div>
    <div class="summary-tile"><small>DISCORD ACCOUNT</small><b>${discordLinked ? "Linked" : "Not linked"}</b>${discordAction}</div>
    <div class="summary-tile"><small>DISCORD SUPPORTER ROLE</small><b>${escapeHtml(roleLabel)}</b><span>${escapeHtml(roleDetail)}</span>${discordLinked ? `<button type="button" class="small-button" id="supporter-refresh-discord"${syncingRole ? " disabled" : ""}>${syncingRole ? "Syncing…" : "Refresh role"}</button>` : ""}</div>
  `;
  host.querySelector("#supporter-refresh-discord")?.addEventListener("click", () => {
    discordSyncAttemptedKey = null;
    return syncDiscordAccount(currentStatus);
  });
}

// Members see their membership panel at the top; everyone else sees the hero.
function setMemberMode(isMember) {
  document.body.classList.toggle("sp-is-member", Boolean(isMember));
  const hero = document.getElementById("supporter-hero");
  const panel = document.getElementById("supporter-member-panel");
  if (hero) hero.hidden = Boolean(isMember);
  if (panel) panel.hidden = !isMember;
}

async function loadStatus() {
  const me = await window.HDS.loadMe();
  currentMe = me;
  renderAccountStatus(me, discordSyncState);
  const statusEl = document.getElementById("supporter-status");

  if (!me.loggedIn) {
    currentStatus = null;
    statusEl.innerHTML = `<div class="summary-tile"><small>STATUS</small><b>Log in to see your membership status</b></div>`;
    return null;
  }

  try {
    const status = await api("/api/supporter");
    currentStatus = status;

    setMemberMode(Boolean(status?.tier));
    if (!status?.tier) {
      if (!reconcileAttempted) {
        reconcileAttempted = true;
        statusEl.innerHTML = `<div class="summary-tile"><small>CURRENT TIER</small><b>Checking membership…</b></div>`;
        try {
          const recovered = await api("/api/supporter/reconcile", { method: "POST" });
          if (recovered?.recovered) {
            document.getElementById("checkout-message").textContent =
              "Recovered your existing membership.";
            return loadStatus();
          }
        } catch (err) {
          console.error("Membership recovery failed", err);
        }
      }
      statusEl.innerHTML = `<div class="summary-tile"><small>CURRENT TIER</small><b>None</b></div>`;
      return null;
    }

    const state = status.stripe_status || "pending";
    const renewText = status.auto_renew ? "On" : "Off";
    const managementButton = status.managed
      ? status.auto_renew
        ? `<div class="summary-tile"><button class="small-button" id="cancel-supporter">Cancel at renewal</button></div>`
        : activeManagedSubscription(status)
          ? `<div class="summary-tile"><button class="small-button" id="resume-supporter">Turn on auto-renew</button></div>`
          : ""
      : "";

    statusEl.innerHTML = `
      <div class="summary-tile"><small>CURRENT TIER</small><b>${escapeHtml(status.tierLabel || status.tier)}</b></div>
      <div class="summary-tile"><small>REWARD MULTIPLIER</small><b>×${Number(status.multiplier || 1)}</b></div>
      <div class="summary-tile"><small>STRIPE STATUS</small><b>${escapeHtml(state)}</b></div>
      <div class="summary-tile"><small>AUTO-RENEW</small><b>${renewText}</b></div>
      <div class="summary-tile"><small>${status.auto_renew ? "NEXT RENEWAL" : "ACCESS ENDS"}</small><b>${status.renews_at ? escapeHtml(new Date(status.renews_at).toLocaleString("en-AU")) : "Pending payment confirmation"}</b></div>
      <div class="summary-tile"><small>ELIGIBLE COIN BONUS</small><b>${status.coinBonusEligible === true ? "Active" : "Inactive / pending"}</b></div>
      ${managementButton}
    `;

    document.getElementById("cancel-supporter")?.addEventListener("click", async () => {
      if (!confirm("Cancel this membership at the end of the current billing period?")) return;
      const button = document.getElementById("cancel-supporter");
      button.disabled = true;
      button.textContent = "Updating…";
      try {
        await api("/api/supporter/cancel", { method: "POST" });
        document.getElementById("checkout-message").textContent =
          "Auto-renew is off. All subscriber perks, including coin bonuses, continue until your paid period ends.";
        queueStatusRefresh();
      } catch (err) {
        alert(err.message);
        button.disabled = false;
        button.textContent = "Cancel at renewal";
      }
    });

    document.getElementById("resume-supporter")?.addEventListener("click", async () => {
      if (!confirm("Turn on automatic monthly payments? You will be charged again at the end of this paid month, then every month until you cancel.")) return;
      const button = document.getElementById("resume-supporter");
      button.disabled = true;
      button.textContent = "Updating…";
      try {
        await api("/api/supporter/resume", { method: "POST" });
        document.getElementById("checkout-message").textContent =
          "Auto-renew has been restored.";
        queueStatusRefresh();
      } catch (err) {
        alert(err.message);
        button.disabled = false;
        button.textContent = "Turn on auto-renew";
      }
    });

    return status;
  } catch (err) {
    console.error("Failed to load supporter status", err);
    return null;
  }
}

async function syncDiscordAccount(status = currentStatus) {
  if (!currentMe?.loggedIn || !currentMe?.user) {
    discordSyncState = null;
    renderAccountStatus(currentMe, discordSyncState);
    return;
  }

  if (!currentMe.user.discord_id) {
    discordSyncState = {
      configured: Boolean(currentMe.discordLoginConfigured),
      linked: false,
      changed: false,
    };
    renderAccountStatus(currentMe, discordSyncState);
    return;
  }

  const key = `${status?.tier || "none"}:${status?.stripe_status || "none"}:${status?.renews_at || ""}:${Boolean(status?.auto_renew)}:discord-linked`;
  if (discordSyncAttemptedKey === key && discordSyncState) {
    renderAccountStatus(currentMe, discordSyncState);
    return;
  }

  discordSyncAttemptedKey = key;
  discordSyncState = null;
  renderAccountStatus(currentMe, discordSyncState);

  try {
    discordSyncState = await api("/api/supporter/sync-discord", { method: "POST" });
  } catch (err) {
    console.warn("Discord membership role sync failed", err);
    discordSyncState = { error: err.message || "Discord role sync failed." };
  }
  renderAccountStatus(currentMe, discordSyncState);
}

// Monthly premium skin choices per tier (matches membershipRewards BENEFITS).
const SKIN_CHOICES = { supporter: 1, guardian: 2, legend: 3 };
const POPULAR_TIER = "guardian";

// Extra perks per tier, listed only when they are switched on.
function perkItems(key, perks) {
  if (!perks) return [];
  const items = [];
  const tier = perks.byTier?.[key];
  const shop = Number(perks.dinoShopDiscountPercent?.[key]);
  if (perks.enabled && tier) {
    if (Number(tier.discountPercent) > 0) items.push(`${Number(tier.discountPercent)}% off teleports, skin purchases and Skin Studio saves`);
    if (Number(tier.extraAuctionSlots) > 0) items.push(`${Number(tier.extraAuctionSlots)} extra auction slot${Number(tier.extraAuctionSlots) === 1 ? "" : "s"}`);
    if (Number(tier.auctionFeeCut) > 0) items.push(`${Number(tier.auctionFeeCut)}% lower auction seller fee`);
  }
  if (Number.isFinite(shop) && shop > 0) items.push(`${shop}% off the Dino Shop`);
  if (perks.premiumWear) items.push("Wear premium skins free while subscribed");
  if (perks.nameColours) items.push("Supporter name colour on leaderboards");
  return items;
}

function perkList(key, perks) {
  const items = perkItems(key, perks);
  return items.length ? `<ul class="sp-perks sp-perks-extra">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
}

// Side-by-side comparison of every perk the page knows about.
function renderComparison(tiers, monthlyCoinBonuses, perks) {
  const table = document.getElementById("tier-compare");
  if (!table) return;
  const keys = Object.keys(tiers);
  const yes = '<span class="sp-yes" aria-label="Included">✓</span>';
  const no = '<span class="sp-no" aria-label="Not included">–</span>';
  const pct = (value) => (Number(value) > 0 ? `${Number(value)}%` : no);
  const tierPerks = perks?.enabled ? perks.byTier || {} : {};
  const rows = [
    ["Price", (k) => `A$${tiers[k].priceAud.toFixed(2)} / month`],
    ["Valley Coins each month", (k) => {
      const c = monthlyCoinBonuses?.[k];
      return Number.isSafeInteger(c) && c > 0 ? c.toLocaleString("en-AU") : no;
    }],
    ["Coin reward multiplier", (k) => `×${Number(tiers[k].multiplier || 1)}`],
    ["Premium skin picks each month", (k) => String(SKIN_CHOICES[k] || 0)],
    ["Equal vote in the skin poll", () => yes],
    ["Discord supporter role", () => yes],
  ];
  if (keys.some((k) => Number(tierPerks[k]?.discountPercent) > 0)) rows.push(["Teleport and skin discount", (k) => pct(tierPerks[k]?.discountPercent)]);
  if (keys.some((k) => Number(perks?.dinoShopDiscountPercent?.[k]) > 0)) rows.push(["Dino Shop discount", (k) => pct(perks.dinoShopDiscountPercent[k])]);
  if (keys.some((k) => Number(tierPerks[k]?.extraAuctionSlots) > 0)) rows.push(["Extra auction slots", (k) => (Number(tierPerks[k]?.extraAuctionSlots) > 0 ? String(Number(tierPerks[k].extraAuctionSlots)) : no)]);
  if (keys.some((k) => Number(tierPerks[k]?.auctionFeeCut) > 0)) rows.push(["Lower auction seller fee", (k) => pct(tierPerks[k]?.auctionFeeCut)]);
  if (perks?.premiumWear) rows.push(["Wear premium skins while subscribed", () => yes]);
  if (perks?.nameColours) rows.push(["Leaderboard name colour", () => yes]);
  rows.push(["Unlimited DinoStorage", () => '<span class="sp-free-tag">Free for all</span>']);

  const cls = (k) => (k === POPULAR_TIER ? ' class="sp-col-popular"' : "");
  table.innerHTML = `<thead><tr><th scope="col"><span class="sp-visually-hidden">Perk</span></th>${keys.map((k) => `<th scope="col"${cls(k)}>${escapeHtml(tiers[k].label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([label, cell]) => `<tr><th scope="row">${escapeHtml(label)}</th>${keys.map((k) => `<td${cls(k)}>${cell(k)}</td>`).join("")}</tr>`).join("")}</tbody>`;
}

async function loadTiers(status = currentStatus) {
  const grid = document.getElementById("tier-grid");
  const { tiers, monthlyCoinBonuses, checkoutConfigured, perks } = await api("/api/supporter/tiers");
  const managing = activeManagedSubscription(status);
  const renewalChoice = document.getElementById("membership-renewal-choice");
  if (renewalChoice) renewalChoice.hidden = managing;
  const steamLinked = Boolean(currentMe?.user?.steam_id);

  grid.innerHTML = Object.entries(tiers)
    .map(([key, tier]) => {
      const isCurrent = managing && status?.tier === key;
      let label;
      let action;
      let disabled = false;

      if (!checkoutConfigured) {
        label = "Checkout not yet available";
        disabled = true;
      } else if (!steamLinked) {
        label = "Link Steam first";
        disabled = true;
      } else if (isCurrent) {
        label = status.auto_renew ? "Current membership" : "Current until expiry";
        disabled = true;
      } else if (managing) {
        label = `Change to ${tier.label}`;
        action = "change";
      } else {
        label = `Join ${tier.label}`;
        action = "checkout";
      }

      const coins = monthlyCoinBonuses?.[key];
      const headline = [];
      if (Number.isSafeInteger(coins) && coins > 0) headline.push(`<strong>${coins.toLocaleString("en-AU")} Valley Coins</strong> every month`);
      headline.push(`<strong>×${Number(tier.multiplier || 1)}</strong> on eligible coin rewards`);
      if (SKIN_CHOICES[key]) headline.push(`<strong>${SKIN_CHOICES[key]} premium skin${SKIN_CHOICES[key] === 1 ? "" : "s"}</strong> to pick each month`);
      headline.push("Discord supporter role");
      const popular = key === POPULAR_TIER;
      // Logged-out visitors get a working sign-in link instead of a dead button.
      const signIn = !currentMe?.loggedIn && checkoutConfigured;
      const cta = signIn
        ? `<a class="small-button sp-cta" href="/auth/steam?returnTo=/supporter">Sign in with Steam to join</a>`
        : `<button
          class="small-button sp-cta"
          data-tier="${key}"
          data-action="${action || ""}"
          ${disabled ? "disabled" : ""}
        >${escapeHtml(label)}</button>`;
      return `<div class="tier-card sp-tier sp-tier-${key}${popular ? " popular" : ""}${isCurrent ? " sp-current" : ""}">
        ${popular && !isCurrent ? '<span class="sp-badge">Most popular</span>' : ""}
        ${isCurrent ? '<span class="sp-badge sp-badge-current">Your tier</span>' : ""}
        <h3>${escapeHtml(tier.label)}</h3>
        <p class="price">A$${tier.priceAud.toFixed(2)}<small> / month</small></p>
        <ul class="sp-perks">${headline.map((item) => `<li>${item}</li>`).join("")}</ul>
        ${perkList(key, perks)}
        ${cta}
      </div>`;
    })
    .join("");

  renderComparison(tiers, monthlyCoinBonuses, perks);

  grid.querySelectorAll("button[data-tier]:not([disabled])").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const me = await window.HDS.loadMe();
      currentMe = me;
      if (!me.loggedIn || !me.user?.steam_id) return alert("Link your Steam account before starting or changing a membership.");

      const tier = btn.dataset.tier;
      const tierLabel = tiers[tier]?.label || tier;
      const action = btn.dataset.action;

      if (action === "change") {
        const confirmed = confirm(
          `Change your membership to ${tierLabel}? Stripe may create a prorated adjustment.`
        );
        if (!confirmed) return;
      }

      btn.disabled = true;
      const original = btn.textContent;
      btn.textContent = action === "change" ? "Changing…" : "Opening checkout…";

      try {
        if (action === "change") {
          await api(`/api/supporter/${tier}/change`, { method: "POST" });
          document.getElementById("checkout-message").textContent =
            `Stripe is changing your membership to ${tierLabel}. The status will update automatically.`;
          queueStatusRefresh();
        } else {
          const renewalMode = document.querySelector('input[name="renewal-mode"]:checked')?.value || "one_month";
          const result = await api(`/api/supporter/${tier}/checkout`, {
            method: "POST", body: JSON.stringify({ renewalMode }),
          });
          if (result.url) window.location.href = result.url;
        }
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
        btn.textContent = original;
      }
    })
  );
}

async function loadPage() {
  const status = await loadStatus();
  const results = await Promise.allSettled([
    loadTiers(status),
    syncDiscordAccount(status),
    window.HVMembership?.loadRewards({
      host: document.getElementById("membership-rewards"), me: currentMe, api, document,
    }),
  ]);
  if (results[0].status === "rejected") {
    document.getElementById("tier-grid").textContent = "Unable to load membership tiers. Please refresh to try again.";
  }
}

// "My membership" tabs.
(function setupTabs() {
  const tabs = Array.from(document.querySelectorAll('.sp-tab-bar [role="tab"]'));
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    }
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    });
  });
})();

// A short row of supporter names from the public wall.
async function loadWallTeaser() {
  const host = document.getElementById("sp-wall-teaser");
  if (!host) return;
  const response = await fetch("/api/community-recognition/wall");
  if (!response.ok) return;
  const data = await response.json();
  const names = (data?.supporters || []).map((s) => s?.alias).filter(Boolean).slice(0, 24);
  if (!names.length) return;
  host.innerHTML = names.map((name) => `<li>${escapeHtml(name)}</li>`).join("");
}
loadWallTeaser().catch(() => {});

loadPage().catch(() => {
  document.getElementById("tier-grid").textContent =
    "Unable to load memberships. Please refresh to try again.";
});

const checkoutState = new URLSearchParams(window.location.search).get("checkout");
if (checkoutState === "success" || checkoutState === "cancelled") {
  document.getElementById("checkout-message").textContent = checkoutState === "success"
    ? "Payment completed. Membership status will sync automatically; refresh in a few seconds if it still shows pending."
    : "Checkout cancelled. No membership was activated.";
  if (checkoutState === "success") queueStatusRefresh();
}

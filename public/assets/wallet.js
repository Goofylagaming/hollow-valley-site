const { api, escapeHtml } = window.HDS;

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m`;
  return `${total}s`;
}

function walletActivityLabel(transaction) {
  const kind = String(transaction?.kind || "");
  if (kind === "playtime_reward") return "Playtime reward";
  if (kind === "daily_login" || kind === "daily_login_bonus" || kind === "daily_login_reward") return "Daily login";
  if (kind === "event_reward") return "Event reward";
  if (kind === "event_attendance_reward") return "Event attendance";
  if (kind === "event_bonus_reward") return "Event bonus";
  if (kind === "marketplace_purchase") return "Marketplace purchase";
  if (kind === "marketplace_refund") return "Marketplace refund";
  if (kind === "marketplace_p2p_hold") return "Dino purchase";
  if (kind === "marketplace_p2p_refund") return "Dino purchase refund";
  if (kind === "marketplace_p2p_sale") return "Dino sold";
  if (kind === "skin_preset_create") return "Skin preset";
  if (kind === "admin_credit") return "Admin credit";
  if (kind === "territory_hold_reward") return "Group hold reward";
  if (kind === "territory_season_prize") return "Weekly group prize";
  return transaction?.reason || "Valley Coin activity";
}

async function loadWallet() {
  const me = await window.HDS.loadMe();
  const guard = document.getElementById("wallet-guard");
  const content = document.getElementById("wallet-content");

  if (!me.loggedIn) {
    guard.hidden = false;
    content.hidden = true;
    return;
  }

  guard.hidden = true;
  content.hidden = false;

  const adminPanel = document.getElementById("wallet-admin-panel");
  if (adminPanel) adminPanel.hidden = !Boolean(me.user?.is_admin);

  const discordStatus = document.getElementById("wallet-discord-status");
  const discordDetail = document.getElementById("wallet-discord-detail");
  const discordLink = document.getElementById("wallet-link-discord");
  if (me.user?.discord_id) {
    if (discordStatus) discordStatus.textContent = "Discord linked";
    if (discordDetail) discordDetail.textContent = "Your Discord account is connected and available for role syncing.";
    if (discordLink) {
      discordLink.textContent = "Discord linked ✓";
      discordLink.removeAttribute("href");
      discordLink.setAttribute("aria-disabled", "true");
      discordLink.classList.add("disabled");
    }
  } else if (!me.discordLoginConfigured) {
    if (discordStatus) discordStatus.textContent = "Discord linking unavailable";
    if (discordDetail) discordDetail.textContent = "Discord OAuth is not configured on the website.";
    if (discordLink) {
      discordLink.textContent = "Unavailable";
      discordLink.removeAttribute("href");
      discordLink.setAttribute("aria-disabled", "true");
      discordLink.classList.add("disabled");
    }
  }

  try {
    const summary = await api("/api/dashboard");
    document.getElementById("wallet-dino-count").textContent = Number(summary.dinoCount || 0);
    const supporter = summary.supporter;
    document.getElementById("wallet-supporter").textContent = supporter
      ? `${supporter.tierLabel || supporter.tier} ${supporter.auto_renew ? "(auto-renews)" : "(ending)"}`
      : "None";
    document.getElementById("wallet-dashboard-multiplier").textContent =
      supporter?.entitled ? `×${Number(supporter.multiplier || 1)}` : "×1";
  } catch (error) {
    console.warn("Dashboard summary unavailable", error);
  }

  try {
    const bonus = await api("/api/daily-bonus");
    const bonusState = document.getElementById("wallet-bonus-state");
    const bonusButton = document.getElementById("wallet-claim-daily");
    if (bonus.claimed) {
      if (bonusState) bonusState.textContent = "Claimed";
      if (bonusButton) {
        bonusButton.disabled = true;
        bonusButton.textContent = "Come back tomorrow";
      }
    } else if (bonus.enabled === false) {
      if (bonusState) bonusState.textContent = "Unavailable";
      if (bonusButton) {
        bonusButton.disabled = true;
        bonusButton.textContent = "Unavailable";
      }
    } else if (bonus.mode === "streak" && bonus.claimable && bonusButton) {
      if (bonusState) bonusState.textContent = "Ready";
      bonusButton.disabled = false;
      bonusButton.textContent = "Claim today's reward";
    }
  } catch (error) {
    console.warn("Daily bonus state unavailable", error);
  }

  try {
    const wallet = await api("/api/wallet");
    const earning = wallet?.earning || {};

    document.getElementById("wallet-balance").textContent = Number(wallet.balance || 0).toLocaleString();

    const base = Number(earning.coinsPer5Minutes || 0);
    const boost = Number(earning.activeBoostPercent || 0);
    const supporterMultiplier = Number(earning.supporterMultiplier || 1);
    const payout = Number(earning.boostedCoinsPer5Minutes || earning.questBoostedCoinsPer5Minutes || base);
    const configured = Boolean(earning.configured);
    const intervalSeconds = Math.max(1, Number(earning.intervalSeconds || 300));
    const accruedSeconds = Math.max(0, Math.min(intervalSeconds, Number(earning.accruedSeconds || 0)));
    const percent = Math.round((accruedSeconds / intervalSeconds) * 100);

    document.getElementById("wallet-base-rate").textContent = configured ? `${base.toLocaleString()} / 5 min` : "Not enabled";
    document.getElementById("wallet-active-boost").textContent = `+${boost}%`;
    document.getElementById("wallet-supporter-multiplier").textContent = `×${supporterMultiplier}`;
    document.getElementById("wallet-current-payout").textContent = configured ? `${payout.toLocaleString()} / 5 min` : "—";
    document.getElementById("wallet-progress-fill").style.width = `${percent}%`;
    document.getElementById("wallet-progress-text").textContent = configured
      ? `${formatDuration(accruedSeconds)} / 5m verified`
      : "Playtime rewards are currently unavailable";
    document.getElementById("wallet-next-payout").textContent =
      configured && Number.isFinite(Number(earning.nextRewardInSeconds))
        ? `Next payout in ${formatDuration(earning.nextRewardInSeconds)}`
        : "Waiting for verified playtime";

    const txEl = document.getElementById("wallet-transactions");
    const transactions = Array.isArray(wallet.transactions) ? wallet.transactions : [];
    if (!transactions.length) {
      txEl.innerHTML = '<div class="empty-roster"><strong>No transactions yet</strong><span>Your Valley Coin earnings and spending will appear here.</span></div>';
      return;
    }

    txEl.innerHTML = transactions.map((transaction) => {
      const amount = Number(transaction.amount) || 0;
      const when = transaction.created_at ? new Date(transaction.created_at).toLocaleString() : "";
      return `<div class="activity-row">
        <span><strong>${escapeHtml(walletActivityLabel(transaction))}</strong><small>${escapeHtml(transaction.reason || "")}</small></span>
        <b>${amount > 0 ? "+" : ""}${amount.toLocaleString()}</b>
        <small>${escapeHtml(when)}</small>
      </div>`;
    }).join("");
  } catch (error) {
    const txEl = document.getElementById("wallet-transactions");
    txEl.innerHTML = `<div class="empty-roster"><strong>Could not load wallet</strong><span>${escapeHtml(error.message || "Wallet unavailable.")}</span></div>`;
  }
}

loadWallet();


document.getElementById("wallet-claim-daily")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const previousLabel = button.textContent;
  button.disabled = true;
  button.textContent = "Claiming…";
  try {
    const result = await api("/api/daily-bonus/claim", { method: "POST" });
    const balance = Number(result.wallet?.balance);
    if (Number.isFinite(balance)) {
      document.getElementById("wallet-balance").textContent = balance.toLocaleString();
    }
    const state = document.getElementById("wallet-bonus-state");
    if (result.duplicate) {
      if (state) state.textContent = result.claimed ? "Claimed" : "Ready";
      button.disabled = Boolean(result.claimed);
      button.textContent = result.claimed ? "Already claimed" : "Claim today's reward";
    } else {
      if (state) state.textContent = "Claimed";
      button.disabled = true;
      button.textContent = `+${Number(result.amount).toLocaleString()} Valley Coin`;
    }
    if (!result.duplicate && Number(result.amount) > 0) {
      document.dispatchEvent(new CustomEvent("hds:daily-login-bonus", { detail: result }));
    }
    setTimeout(loadWallet, 1200);
  } catch (error) {
    button.disabled = false;
    button.textContent = previousLabel;
    alert(error.message || "Could not claim daily bonus.");
  }
});

document.getElementById("wallet-admin-credit")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const input = document.getElementById("wallet-admin-amount");
  const resultEl = document.getElementById("wallet-admin-result");
  button.disabled = true;
  resultEl.textContent = "Crediting…";
  try {
    const result = await api("/api/wallet/admin-credit", {
      method: "POST",
      body: JSON.stringify({ amount: Number(input?.value) }),
    });
    const balance = Number(result.wallet?.balance);
    resultEl.textContent = Number.isFinite(balance)
      ? `Added ${result.amount} · Wallet: ${balance.toLocaleString()}`
      : `Added ${result.amount} Valley Coin`;
    await loadWallet();
  } catch (error) {
    resultEl.textContent = error.message || "Could not credit wallet.";
  } finally {
    button.disabled = false;
  }
});

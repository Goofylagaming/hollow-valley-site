(function () {
  const $ = (id) => document.getElementById(id);

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function formatNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString() : "—";
  }

  // Server status does not depend on the signed-in summaries, so it loads
  // straight away instead of waiting behind dashboard, wallet and progression.
  function setServerStateClass(online) {
    const state = $("home-server-state");
    state?.classList.toggle("online", online);
    state?.classList.toggle("offline", !online);
  }

  async function loadServerStatus() {
    try {
      const status = await window.HDS.api("/api/server-status");
      const dot = $("home-server-dot");
      if (status?.configured && status?.online && !status?.stale) {
        dot?.classList.remove("offline");
        setServerStateClass(true);
        setText("home-server-state", "ONLINE");
        setText("home-player-count", `${Number(status.playerCount || 0)} / ${Number(status.maxPlayers || 0) || "—"}`);
        setText("home-map-players", `${Number(status.playerCount || 0)} online`);
      } else {
        dot?.classList.add("offline");
        setServerStateClass(false);
        setText("home-server-state", status?.stale ? "STATUS DELAYED" : status?.configured ? "OFFLINE" : "STATUS UNAVAILABLE");
        setText("home-player-count", "— / —");
        setText("home-map-players", "Server status unavailable");
      }
    } catch (err) {
      $("home-server-dot")?.classList.add("offline");
      setServerStateClass(false);
      setText("home-server-state", "STATUS UNAVAILABLE");
    }
  }

  async function loadHome() {
    if (!window.HDS) return;
    const serverStatus = loadServerStatus();

    try {
      const me = await window.HDS.loadMe();
      // Signed-in players get their own shortcuts; visitors get the join steps.
      document.querySelectorAll("[data-member-only]").forEach((el) => { el.hidden = !me?.loggedIn; });
      document.querySelectorAll("[data-guest-only]").forEach((el) => { el.hidden = Boolean(me?.loggedIn); });
      if (me?.loggedIn && me?.user) {
        setText("home-player-label", me.user.username || "Player");
        setText("home-player-sub", "Open your Hollow Valley profile");
      }

      if (me?.loggedIn) {
        try {
          const dashboard = await window.HDS.api("/api/dashboard");
          setText("home-dino-count", `${Number(dashboard?.dinoCount || 0)} stored / known`);
          if (dashboard?.supporter?.tierLabel || dashboard?.supporter?.tier) {
            setText("home-supporter-state", dashboard.supporter.tierLabel || dashboard.supporter.tier);
          }
        } catch (err) {
          console.warn("[home-v2] dashboard summary unavailable", err);
        }

        try {
          const wallet = await window.HDS.api("/api/wallet");
          setText("home-wallet-balance", formatNumber(wallet?.balance || 0));
          const payout = Number(wallet?.earning?.boostedCoinsPer5Minutes || wallet?.earning?.questBoostedCoinsPer5Minutes || wallet?.earning?.coinsPer5Minutes || 0);
          setText("home-wallet-rate", payout > 0 ? `${formatNumber(payout)} / 5 min` : "Verified playtime rewards");
        } catch (err) {
          console.warn("[home-v2] wallet unavailable", err);
        }

        // Read-only progression: the Profile page remains authoritative. This
        // preview label never awards XP, Valley Coins or achievements.
        try {
          const data = await window.HDS.api("/api/progression");
          const profile = data?.profile || {};
          const level = Number(profile.level);
          const rank = String(profile.rank?.name || "").trim();
          if (Number.isSafeInteger(level) && level > 0 && rank) {
            setText("home-profile-progress",
              `Level ${level} · ${rank}${data.stale ? " · Saved progress" : ""}`);
          } else if (data?.stale) {
            setText("home-profile-progress", "Progression is temporarily unavailable");
          }
        } catch (err) {
          console.warn("[home-v2] progression summary unavailable", err);
          setText("home-profile-progress", "See your latest progression in My Profile");
        }
      }
    } catch (err) {
      console.warn("[home-v2] player summary unavailable", err);
    }

    await serverStatus;
  }

  document.addEventListener("DOMContentLoaded", loadHome);
})();

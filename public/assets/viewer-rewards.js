// Stream viewer rewards (#57) on /streamers.
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const notes = { linked: "Twitch linked.", taken: "That Twitch account is already linked to another player.", failed: "Twitch linking didn't work. Try again.",
    cancelled: "Twitch linking was cancelled.", steam: "Link your Steam account first.", off: "Twitch linking isn't available yet." };
  const flag = new URLSearchParams(location.search).get("twitch");

  function render(me) {
    if (!me.enabled) return;
    $("viewers-panel").hidden = false;
    $("viewers-rules").textContent = `Link your Twitch account, then watch an approved Hollow Valley stream with chat open. You earn ${me.coinsPerHour} Valley Coin for each full hour, up to ${me.dailyHours} hours a day.`;
    const today = `Today: ${me.todayMinutes} minutes watched, ${me.todayHoursPaid} hour${me.todayHoursPaid === 1 ? "" : "s"} paid.`;
    $("viewers-status").textContent = (flag && notes[flag] ? notes[flag] + " " : "") + (me.linked ? `Linked as ${me.linked}. ${today}` : "Your Twitch account isn't linked yet.");
    $("viewers-link").hidden = Boolean(me.linked);
    $("viewers-unlink").hidden = !me.linked;
  }

  api("/api/viewer-rewards/me").then(render).catch(() => {});
  $("viewers-unlink").addEventListener("click", async () => {
    await api("/api/viewer-rewards/unlink", { method: "POST", body: "{}" }).catch(() => {});
    api("/api/viewer-rewards/me").then(render).catch(() => {});
  });
})();

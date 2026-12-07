// Streamer program page (#47).
(function () {
  const { api } = window.HDS;
  const live = document.getElementById("streamers-live");
  const join = document.getElementById("streamers-join");
  const msg = document.getElementById("streamers-msg");
  const mineText = document.getElementById("streamers-mine");

  function renderLive(data) {
    live.textContent = "";
    if (!data.enabled) { live.innerHTML = '<p class="section-intro">The streamer program opens soon.</p>'; return; }
    if (!data.live.length) { live.innerHTML = '<p class="section-intro">Nobody is live right now.</p>'; return; }
    for (const s of data.live) {
      const p = document.createElement("p");
      const a = document.createElement("a");
      a.href = s.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = s.twitchLogin;
      p.append(a, ` · ${s.viewers} watching · ${s.title || ""}`);
      live.append(p);
    }
  }
  function renderMine(s) {
    if (!s) { mineText.textContent = "You haven't added a channel yet."; return; }
    const word = { pending: "waiting for staff approval", approved: "approved", rejected: "not approved" }[s.status];
    mineText.textContent = `Your channel: ${s.twitchLogin} (${word}).`;
  }

  api("/api/streamers/live").then((data) => {
    renderLive(data);
    if (!data.enabled) return;
    document.getElementById("streamers-rules").textContent =
      `Play on Hollow Valley with "${data.keyword}" in your Twitch title. Approved streamers are announced in Discord and earn ${data.coinsPerHour} Valley Coin for each full hour live, up to ${data.dailyHours} hours a day.`;
    return api("/api/streamers/me").then((me) => { join.hidden = false; renderMine(me.streamer); }).catch(() => {});
  }).catch(() => { live.innerHTML = '<p class="section-intro">Could not load streamers.</p>'; });

  document.getElementById("streamers-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/streamers/me", { method: "POST", body: JSON.stringify({ twitchLogin: e.target.twitchLogin.value }) });
      renderMine(r.streamer); msg.textContent = "Saved. Staff will review your channel."; e.target.reset();
    } catch (error) { msg.textContent = error.message; }
  });
})();

// Live feed and website chat (#50). Refreshes every 15 seconds.
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const time = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };

  function lines(target, items, render, empty) {
    target.textContent = "";
    if (!items.length) { const p = document.createElement("p"); p.className = "section-intro"; p.textContent = empty; target.append(p); return; }
    for (const item of items) { const p = document.createElement("p"); render(p, item); target.append(p); }
  }
  function chatLine(p, m) {
    const who = document.createElement("strong");
    who.textContent = m.name;
    p.append(`${time(m.at)} `, who, `: ${m.message}`);
  }

  async function refresh() {
    let data;
    try { data = await api("/api/live-feed"); } catch { $("live-intro").textContent = "The live feed couldn't load. Trying again shortly."; return; }
    if (!data.enabled) { $("live-intro").textContent = "The live feed opens soon."; return; }
    $("live-body").hidden = false;
    $("live-intro").textContent = data.online ? `${data.playerCount} players online.` : "The server is offline right now.";
    lines($("live-species"), data.species, (p, s) => { p.textContent = `${s.species}: ${s.count}`; }, "Nobody is playing right now.");
    lines($("live-kills"), data.kills, (p, k) => { p.textContent = `${time(k.at)} ${k.summary}`; }, "No recent kills.");
    lines($("live-game-chat"), data.gameChat.slice(-40), chatLine, "No global chat yet.");
    $("live-web-panel").hidden = !data.webChatEnabled;
    if (data.webChatEnabled) lines($("live-web-chat"), data.webChat.slice(-60), chatLine, "Be the first to say hello.");
  }

  $("live-web-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = event.target.elements.message;
    try {
      await api("/api/live-feed/chat", { method: "POST", body: JSON.stringify({ message: input.value }) });
      input.value = ""; $("live-web-msg").textContent = "";
      refresh();
    } catch (error) {
      $("live-web-msg").textContent = error.status === 401 ? "Sign in with Steam to chat." : error.message;
    }
  });

  refresh();
  setInterval(refresh, 15000);
})();

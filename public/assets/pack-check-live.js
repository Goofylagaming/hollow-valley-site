// Live pack check (#56): your website group's members near your dinosaur,
// checked against the published pack limits. Refreshes every 30 seconds.
(function () {
  const panel = document.getElementById("hv-live-pack");
  const intro = document.getElementById("hv-live-pack-intro");
  const list = document.getElementById("hv-live-pack-list");
  if (!panel) return;
  async function refresh() {
    let data;
    try {
      const res = await fetch("/api/pack-check", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (res.status === 401) { panel.hidden = false; intro.textContent = "Sign in with Steam to check your pack live."; return; }
      data = await res.json();
    } catch { return; }
    if (!data.enabled) { panel.hidden = true; return; }
    panel.hidden = false;
    list.textContent = "";
    if (data.error) { intro.textContent = data.error; return; }
    if (!data.online) { intro.textContent = "You're not on the server right now."; return; }
    const who = data.nearby.map((n) => (n.you ? `you (${n.species})` : `${n.name} (${n.species})`)).join(", ");
    intro.textContent = data.group
      ? `Group members within about ${data.radiusMetres} m of you in ${data.group}: ${who}.`
      : "You're not in a website group, so only your own dinosaur is counted. Join a group on the Groups page to check your pack.";
    if (!data.published) { const li = document.createElement("li"); li.textContent = "No pack limits have been published yet."; list.append(li); }
    for (const c of data.checks) {
      const li = document.createElement("li");
      li.textContent = `${c.species}: ${c.message}`;
      li.dataset.status = c.status;
      list.append(li);
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
})();

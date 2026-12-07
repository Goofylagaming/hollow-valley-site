// Loot drops on the Live Map (#51). Drops are public: the spot is the prize.
(() => {
  "use strict";
  const layer = document.getElementById("tracker-loot");
  const row = document.getElementById("loot-layer-row");
  const toggle = document.getElementById("layer-loot");
  if (!layer || !toggle) return;
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  let drops = [];

  function render() {
    if (!toggle.checked) { layer.innerHTML = ""; return; }
    layer.innerHTML = drops.filter((d) => d.position).map((d) => {
      const mins = Math.max(0, Math.round((Date.parse(d.expiresAt) - Date.now()) / 60000));
      return `<div class="loot-drop" style="left:${d.position.left * 100}%;top:${d.position.top * 100}%">` +
        `<span class="loot-dot"></span><span class="loot-label">${esc(d.coins)} Valley Coin` +
        `<small>${d.region ? "near " + esc(d.region) + " · " : ""}${esc(d.coords.lat)}, ${esc(d.coords.long)} · ${mins} min left</small></span></div>`;
    }).join("");
  }

  async function refresh() {
    try {
      const response = await fetch("/api/loot-drops", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const data = response.ok ? await response.json() : null;
      if (row) row.hidden = !data?.enabled;
      drops = data?.enabled ? data.active || [] : [];
    } catch { drops = []; }
    render();
  }

  toggle.addEventListener("change", render);
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
})();

// Wanted players on the Live Map. Only a rough region is ever shown: the
// server places each Wanted player at the anchor of the named region nearest
// their last kill, which is at least a few minutes old.
(() => {
  "use strict";
  const layer = document.getElementById("tracker-wanted");
  const row = document.getElementById("wanted-layer-row");
  const toggle = document.getElementById("layer-wanted");
  if (!layer || !toggle) return;
  const KEY = "hollow-valley-map-wanted-enabled";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  let players = [];

  try { const saved = localStorage.getItem(KEY); if (saved !== null) toggle.checked = saved === "1"; } catch {}

  function render() {
    if (!toggle.checked) { layer.innerHTML = ""; return; }
    // Several Wanted players in one region share one ring.
    const byRegion = new Map();
    for (const p of players) {
      if (!p.region || p.region.left == null || p.region.top == null) continue;
      const list = byRegion.get(p.region.name) || [];
      list.push(p);
      byRegion.set(p.region.name, list);
    }
    layer.innerHTML = [...byRegion.values()].map((list) => {
      const top = list.reduce((a, b) => (b.level > a.level ? b : a));
      const names = list.map((p) => `${esc(p.name)} · ${esc(p.levelName)}`).join("<br>");
      const ago = Math.min(...list.map((p) => Number(p.region.minutesAgo ?? 0)));
      return `<div class="wanted-zone l${Number(top.level) || 0}" style="left:${top.region.left * 100}%;top:${top.region.top * 100}%">` +
        `<span class="wanted-ring"></span><span class="wanted-label">${names}<small>near ${esc(top.region.name)} · ${ago} min ago</small></span></div>`;
    }).join("");
  }

  async function refresh() {
    try {
      const response = await fetch("/api/heat", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const data = response.ok ? await response.json() : null;
      const on = Boolean(data?.state?.enabled);
      if (row) row.hidden = !on;
      players = on ? (data.players || []).filter((p) => p.region) : [];
    } catch {
      players = [];
    }
    render();
  }

  toggle.addEventListener("change", () => {
    try { localStorage.setItem(KEY, toggle.checked ? "1" : "0"); } catch {}
    render();
  });
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
})();

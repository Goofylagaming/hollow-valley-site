// Safe zones and sanctuaries on the Live Map (#43). Shown only when zones are on.
(() => {
  "use strict";
  const layer = document.getElementById("tracker-zones");
  const row = document.getElementById("zones-layer-row");
  const toggle = document.getElementById("layer-zones");
  if (!layer || !toggle) return;
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  let zones = [];
  function render() {
    if (!toggle.checked) { layer.innerHTML = ""; return; }
    layer.innerHTML = zones.filter((z) => z.position).map((z) => {
      const size = Math.max(0.6, z.radiusFraction * 200);
      return `<div class="map-zone ${z.kind === "sanctuary" ? "sanctuary" : ""}" style="left:${z.position.left * 100}%;top:${z.position.top * 100}%;width:${size}%;height:${size}%">` +
        `<span>${esc(z.name)}</span></div>`;
    }).join("");
  }
  async function refresh() {
    try {
      const r = await fetch("/api/world", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const data = r.ok ? await r.json() : null;
      zones = data?.zones?.enabled ? data.zones.list || [] : [];
      if (row) row.hidden = !zones.length;
    } catch { zones = []; }
    render();
  }
  toggle.addEventListener("change", render);
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
})();

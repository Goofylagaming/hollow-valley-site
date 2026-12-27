// Busy areas on the Live Map: where players have been, never where they are.
(() => {
  "use strict";
  const svg = document.getElementById("tracker-busy");
  const row = document.getElementById("busy-layer-row");
  const toggle = document.getElementById("layer-busy");
  const range = document.getElementById("busy-window");
  const note = document.getElementById("busy-note");
  if (!svg || !row || !toggle || !range || !note) return;
  const KEY = "hollow-valley-map-busy";
  let data = null;
  let latest = 0;

  function render() {
    const cells = data?.enabled ? data.cells : [];
    row.hidden = !data?.enabled;
    range.hidden = note.hidden = !data?.enabled || !toggle.checked;
    note.textContent = cells.length
      ? `Everyone's movement, at least an hour old. A spot shows once ${data.minPlayers} players have used it.`
      : "Not enough movement recorded yet.";
    if (!toggle.checked || !cells.length) { svg.innerHTML = ""; return; }
    const step = 1000 / data.grid;
    const dots = cells.map((c) => `<circle class="busy-node" cx="${((c.col + 0.5) * step).toFixed(1)}" cy="${((c.row + 0.5) * step).toFixed(1)}" ` +
      `r="${(step * (0.65 + c.level * 0.09)).toFixed(1)}" opacity="${(0.12 + c.level * 0.12).toFixed(2)}"></circle>`);
    svg.innerHTML = `<defs><filter id="hv-busy-blur" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="10"></feGaussianBlur></filter></defs><g filter="url(#hv-busy-blur)">${dots.join("")}</g>`;
  }

  async function refresh() {
    const mine = ++latest;
    try {
      const response = await fetch(`/api/map/heat?window=${encodeURIComponent(range.value)}`, { credentials: "same-origin", headers: { Accept: "application/json" } });
      const next = response.ok ? await response.json() : null;
      if (mine === latest) data = next;
    } catch { if (mine === latest) data = null; }
    render();
  }

  try { toggle.checked = localStorage.getItem(KEY) === "1"; } catch { /* private window */ }
  toggle.addEventListener("change", () => {
    try { localStorage.setItem(KEY, toggle.checked ? "1" : "0"); } catch { /* private window */ }
    render();
  });
  range.addEventListener("change", refresh);
  refresh();
  setInterval(() => { if (!document.hidden && toggle.checked) refresh(); }, 10 * 60_000);
})();

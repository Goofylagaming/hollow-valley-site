// "When is the Valley busiest?" Reads /api/community-activity/busy-hours
// (14-day averages by Brisbane hour) and fills:
//   [data-hv-busy-line]  one sentence, hidden until there is data
//   [data-hv-busy-chart] a 24-bar chart with an accessible table fallback
(() => {
  "use strict";
  const line = document.querySelector("[data-hv-busy-line]");
  const chart = document.querySelector("[data-hv-busy-chart]");
  if (!line && !chart) return;
  const label = (hour) => {
    const h = ((hour % 24) + 24) % 24;
    if (h === 0) return "12 AM";
    if (h === 12) return "12 PM";
    return h < 12 ? `${h} AM` : `${h - 12} PM`;
  };
  function renderLine(data) {
    if (!line || data.busiestHour == null) return;
    const best = data.hours[data.busiestHour];
    // The homepage line is a pitch to new players; skip it while numbers are small.
    if (!chart && best.averagePlayers < 3) return;
    line.textContent = `Busiest around ${label(data.busiestHour)} Brisbane time (AEST), with about ${Math.round(best.averagePlayers)} players online on average.`;
    line.hidden = false;
  }
  function renderChart(data) {
    if (!chart) return;
    const max = Math.max(1, ...data.hours.map((h) => h.averagePlayers || 0));
    const bars = document.createElement("div");
    bars.className = "hv-busy-bars";
    bars.setAttribute("aria-hidden", "true");
    const table = document.createElement("table");
    table.className = "hv-visually-hidden";
    table.innerHTML = "<caption>Average players online by hour, Brisbane time, last 14 days</caption><thead><tr><th scope=\"col\">Hour</th><th scope=\"col\">Average players</th></tr></thead>";
    const body = document.createElement("tbody");
    for (const h of data.hours) {
      const bar = document.createElement("div");
      bar.className = "hv-busy-bar" + (h.hour === data.busiestHour ? " is-best" : "");
      const fill = document.createElement("span");
      fill.style.height = `${Math.max(2, Math.round(((h.averagePlayers || 0) / max) * 100))}%`;
      bar.title = `${label(h.hour)}: ${h.averagePlayers == null ? "no data" : h.averagePlayers + " players on average"}`;
      bar.append(fill);
      if (h.hour % 6 === 0) {
        const tick = document.createElement("small");
        tick.textContent = label(h.hour);
        bar.append(tick);
      }
      bars.append(bar);
      const row = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = label(h.hour);
      const td = document.createElement("td");
      td.textContent = h.averagePlayers == null ? "No data" : String(h.averagePlayers);
      row.append(th, td);
      body.append(row);
    }
    table.append(body);
    chart.replaceChildren(bars, table);
    chart.hidden = false;
  }
  fetch("/api/community-activity/busy-hours", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data || !data.available || !Array.isArray(data.hours) || data.hours.length !== 24) return;
      renderLine(data);
      renderChart(data);
      const section = document.querySelector("[data-hv-busy-section]");
      if (section && data.busiestHour != null) section.hidden = false;
    })
    .catch(() => {});
})();

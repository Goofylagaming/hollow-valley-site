// "Players online over time" on the Status page.
// Reads /api/community-activity/player-history?range=day|week|month|year.
// The section stays hidden until the site has something to draw.
(() => {
  "use strict";
  const section = document.querySelector("[data-hv-history-section]");
  if (!section) return;
  const plot = section.querySelector("[data-hv-history-plot]");
  const note = section.querySelector("[data-hv-history-note]");
  const tableBox = section.querySelector("[data-hv-history-table]");
  const buttons = [...section.querySelectorAll("[data-hv-history-range]")];
  const SVG = "http://www.w3.org/2000/svg";
  const HEIGHT = 220;
  const PAD = { top: 14, right: 12, bottom: 26, left: 34 };
  const zone = "Australia/Brisbane";
  const fmt = (options) => new Intl.DateTimeFormat("en-AU", { timeZone: zone, ...options });
  const hour = fmt({ hour: "numeric" });
  const weekday = fmt({ weekday: "short" });
  const dayMonth = fmt({ day: "numeric", month: "short" });
  const dayHour = fmt({ weekday: "short", day: "numeric", month: "short", hour: "numeric" });
  const UNIT = { day: "hour", week: "hour", month: "day", year: "week" };
  const full = (range, at) => {
    const d = new Date(at);
    if (range === "year") return `Week of ${dayMonth.format(d)}`;
    return range === "month" ? dayMonth.format(d) : dayHour.format(d);
  };
  const TICK = {
    day: (d, i) => (i % 6 === 0 ? hour.format(d) : null),
    week: (d) => (fmt({ hour: "2-digit", hourCycle: "h23" }).format(d) === "00" ? weekday.format(d) : null),
    month: (d, i) => (i % 7 === 0 ? dayMonth.format(d) : null),
    year: (d, i) => (i % 13 === 0 ? dayMonth.format(d) : null),
  };
  const el = (name, attrs, text) => {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text != null) node.textContent = text;
    return node;
  };
  const niceTop = (max) => {
    for (const top of [4, 6, 10, 20, 40, 60, 80, 100, 150, 200, 300, 400]) if (max <= top) return top;
    return Math.ceil(max / 100) * 100;
  };

  let current = null;
  let selected = null;

  function draw() {
    if (!current) return;
    const { points, range } = current;
    const width = Math.max(260, plot.clientWidth || 600);
    const innerW = width - PAD.left - PAD.right;
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const top = niceTop(Math.max(1, ...points.map((p) => p.average || 0)));
    const x = (i) => PAD.left + (points.length > 1 ? (i / (points.length - 1)) * innerW : innerW / 2);
    const y = (v) => PAD.top + innerH - (v / top) * innerH;
    const svg = el("svg", { viewBox: `0 0 ${width} ${HEIGHT}`, width, height: HEIGHT, role: "img", tabindex: "0",
      "aria-label": `Average players online for each ${UNIT[range]}. Use the left and right arrow keys to read each value, or open the table below.` });
    for (const value of [0, top / 2, top]) {
      svg.append(el("line", { class: "hv-history-grid", x1: PAD.left, x2: width - PAD.right, y1: y(value), y2: y(value) }));
      svg.append(el("text", { class: "hv-history-tick", x: PAD.left - 8, y: y(value) + 4, "text-anchor": "end" }, String(value)));
    }
    let lastTick = -Infinity;
    points.forEach((p, i) => {
      const label = TICK[range](new Date(p.at), i);
      if (!label || x(i) - lastTick < 44 || x(i) > width - PAD.right - 16) return;
      lastTick = x(i);
      svg.append(el("text", { class: "hv-history-tick", x: x(i), y: HEIGHT - 6, "text-anchor": i === 0 ? "start" : "middle" }, label));
    });
    // Each run of points with data is its own line, so missing hours stay blank.
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const path = run.map((i, n) => `${n ? "L" : "M"}${x(i).toFixed(1)} ${y(points[i].average).toFixed(1)}`).join("");
      if (run.length === 1) svg.append(el("circle", { class: "hv-history-dot", cx: x(run[0]), cy: y(points[run[0]].average), r: 4 }));
      else {
        svg.append(el("path", { class: "hv-history-area", d: `${path}L${x(run.at(-1)).toFixed(1)} ${y(0)}L${x(run[0]).toFixed(1)} ${y(0)}Z` }));
        svg.append(el("path", { class: "hv-history-line", d: path }));
      }
      run = [];
    };
    points.forEach((p, i) => { if (p.average == null) flush(); else run.push(i); });
    flush();

    const cross = el("line", { class: "hv-history-cross", y1: PAD.top, y2: PAD.top + innerH, visibility: "hidden" });
    const dot = el("circle", { class: "hv-history-dot", r: 4, visibility: "hidden" });
    svg.append(cross, dot);
    const tip = document.createElement("div");
    tip.className = "hv-history-tip";
    tip.hidden = true;
    tip.setAttribute("role", "status");
    const big = document.createElement("strong");
    const small = document.createElement("span");
    tip.append(big, small);
    let active = points.length - 1;
    const show = (i) => {
      active = Math.max(0, Math.min(points.length - 1, i));
      const p = points[active];
      cross.setAttribute("x1", x(active)); cross.setAttribute("x2", x(active));
      cross.setAttribute("visibility", "visible");
      dot.setAttribute("visibility", p.average == null ? "hidden" : "visible");
      if (p.average != null) { dot.setAttribute("cx", x(active)); dot.setAttribute("cy", y(p.average)); }
      big.textContent = p.average == null ? "No data" : `${p.average} on average`;
      small.textContent = p.average == null ? full(range, p.at) : `${full(range, p.at)}, most at once ${p.peak}`;
      tip.hidden = false;
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.max(half, Math.min(width - half, x(active)))}px`;
    };
    const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); };
    svg.addEventListener("pointermove", (event) => {
      const box = svg.getBoundingClientRect();
      show(Math.round(((event.clientX - box.left - PAD.left) / innerW) * (points.length - 1)));
    });
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => show(active));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      show(active + (event.key === "ArrowLeft" ? -1 : 1));
    });
    plot.replaceChildren(svg, tip);
  }

  function drawTable() {
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const text of ["Time", "Average", "Most at once"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    for (const p of [...current.points].reverse()) {
      const row = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = full(current.range, p.at);
      row.append(th);
      row.insertCell().textContent = p.average == null ? "No data" : String(p.average);
      row.insertCell().textContent = p.peak == null ? "" : String(p.peak);
    }
    tableBox.replaceChildren(table);
  }

  async function load(range) {
    selected = range;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.hvHistoryRange === range));
    plot.classList.add("is-loading");
    try {
      const response = await fetch(`/api/community-activity/player-history?range=${range}`, { credentials: "same-origin" });
      const data = response.ok ? await response.json() : null;
      if (selected !== range) return;
      if (data?.available && Array.isArray(data.points)) {
        current = data;
        note.textContent = `Average players online for each ${UNIT[range]}, in Brisbane time (AEST).`;
        section.hidden = false;
        draw();
        drawTable();
      } else if (current) {
        // Keep the last graph and put its button back.
        const back = current.range;
        selected = back;
        for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.hvHistoryRange === back));
        note.textContent = "There isn't enough history for that range yet.";
      }
    } catch {
      if (current && selected === range) note.textContent = "That range couldn't be loaded. Try again shortly.";
    } finally { if (selected === range || !current || selected === current.range) plot.classList.remove("is-loading"); }
  }

  for (const b of buttons) b.addEventListener("click", () => load(b.dataset.hvHistoryRange));
  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(draw, 120); });
  load("week");
})();

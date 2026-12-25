// "Live in the Valley" on the homepage. Shows the same cards HerbyBot keeps
// in the #live-boards Discord channel (both read /api/live-boards).
(() => {
  "use strict";
  const section = document.getElementById("home-live");
  const grid = document.getElementById("home-live-grid");
  if (!section || !grid) return;
  const REFRESH_MS = 60_000;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = String(text);
    if (className) element.className = className;
    return element;
  }
  function countdown(at, label) {
    const minutes = Math.round((Date.parse(at) - Date.now()) / 60_000);
    if (!Number.isFinite(minutes)) return "";
    if (minutes < 1) return `${label} now`.trim();
    let left = `${minutes} min`;
    if (minutes >= 48 * 60) left = `${Math.round(minutes / 1440)} days`;
    else if (minutes >= 60) left = `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
    return `${label} in ${left}`.trim();
  }
  function card(board) {
    const link = node("a", undefined, "hv-card hv-live-card");
    link.href = String(board.path || "").startsWith("/") ? board.path : "/";
    link.append(node("b", board.title));
    const list = node("ul");
    for (const row of board.lines) {
      const item = node("li");
      item.append(node("span", row.text));
      const side = [row.detail, row.at ? countdown(row.at, row.atLabel || "") : ""].filter(Boolean).join(" · ");
      if (side) item.append(node("small", side));
      list.append(item);
    }
    link.append(list, node("em", `${board.link} →`));
    return link;
  }
  async function load() {
    try {
      const response = await fetch("/api/live-boards", { credentials: "same-origin" });
      if (!response.ok) return;
      const data = await response.json();
      // Boards with nothing in them are left off the homepage.
      const boards = (data.boards || []).filter((board) => board.lines?.length);
      const focused = grid.contains(document.activeElement) ? document.activeElement.getAttribute("href") : null;
      grid.replaceChildren(...boards.map(card));
      if (focused) [...grid.children].find((c) => c.getAttribute("href") === focused)?.focus();
      section.hidden = !boards.length;
    } catch { /* Keep whatever is already shown. */ }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
})();

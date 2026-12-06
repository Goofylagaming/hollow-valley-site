// Heat / Wanted levels on the bounty board. Rough regions only: the server
// turns a Wanted player's last kill into the nearest named region.
(() => {
  "use strict";
  const { api, escapeHtml: safe } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const panel = $("heat-panel");
  if (!panel) return;

  const level = (n, name) => `<span class="heat-level l${Number(n) || 0}">${safe(name)}</span>`;
  const minutes = (ms) => {
    const m = Math.floor(Number(ms || 0) / 60000);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  };

  function render(data) {
    const state = data?.state || {};
    panel.hidden = !state.enabled;
    if (!state.enabled) return;
    const top = Number(state.thresholds?.[3]) || 10;
    $("heat-rules").textContent = `Cools by half every ${state.halfLifeMinutes} min · resets when you die`;
    const you = data.you;
    $("heat-you").hidden = !you;
    if (you) {
      $("heat-you").innerHTML = `<span>Your threat level</span> ${level(you.level, you.levelName)} <b>${safe(you.lifeKills)}</b><small>kills this life</small>` +
        (you.mostWantedForMs ? `<small>Most Wanted for ${safe(minutes(you.mostWantedForMs))}</small>` : "") +
        ((you.honours || []).length ? `<small>Honours: ${you.honours.map((h) => safe(h.title)).join(", ")}</small>` : "");
    }
    const players = data.players || [];
    $("heat-list").innerHTML = players.length ? players.map((p) => {
      const pct = Math.min(100, Math.round((Number(p.heat) / top) * 100));
      const where = p.region ? `last seen near ${safe(p.region.name)}${p.region.minutesAgo != null ? ` · ${safe(p.region.minutesAgo)} min ago` : ""}` : "";
      return `<div class="groups-row"><span><strong>${safe(p.name)}</strong>${p.isYou ? " <small>(you)</small>" : ""} ${level(p.level, p.levelName)}` +
        `<small>${safe(p.lifeKills)} kills this life${where ? " · " + where : ""}${p.mostWantedForMs ? " · Most Wanted for " + safe(minutes(p.mostWantedForMs)) : ""}</small></span>` +
        `<span class="heat-bar" aria-hidden="true"><i style="width:${pct}%"></i></span></div>`;
    }).join("") : '<p class="section-intro auction-empty">Nobody has built up any heat right now.</p>';
    $("heat-note").textContent = `Wanted and above show a rough region from their last kill, at least ${state.regionDelayMinutes} minutes old. Kills of the same player again within an hour add little heat. Heat is cosmetic and gives no stats or coins.`;
    const honours = data.honours || [];
    $("heat-honours").innerHTML = honours.length
      ? '<div class="list-heading"><span>RECENT HONOURS</span><span>Surviving while Most Wanted</span></div>' +
        honours.map((h) => `<div class="groups-row"><span><strong>${safe(h.name)}</strong> earned <strong>${safe(h.title || h.id)}</strong> <small>${safe(h.detail || "")}</small></span><small>${safe(new Date(h.earnedAt).toLocaleString())}</small></div>`).join("")
      : "";
  }

  async function refresh() {
    try { render(await api("/api/heat")); } catch { panel.hidden = true; }
  }

  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
})();

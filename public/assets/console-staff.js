(() => {
  "use strict";
  const { api, el, when, say } = window.HVConsole;
  const $ = (id) => document.getElementById(id);
  let me = null;
  let labels = {};

  function renderDuty(duty) {
    const mine = duty.onDuty.find((d) => d.steamId === me.steamId);
    $("duty-btn").textContent = mine ? "Clock out" : "Clock in";
    $("duty-btn").dataset.on = mine ? "1" : "";
    $("duty-me").textContent = mine ? "You are on duty since " + when(mine.since) + "." : "You are off duty.";
    $("duty-now").replaceChildren(...(duty.onDuty.length ? duty.onDuty.map((d) => el("tr", {}, el("td", {}, d.steamId), el("td", {}, when(d.since))))
      : [el("tr", {}, el("td", { colspan: 2, class: "muted" }, "Nobody is clocked in."))]));
    return duty;
  }

  async function load() {
    const data = await api("/api/console/staff");
    $("off-note").classList.toggle("hidden", data.enabled);
    const duty = renderDuty(data.duty);
    if (me.owner) {
      const hours = new Map(duty.weekHours.map((h) => [h.steamId, h.hours]));
      $("team").replaceChildren(...(data.staff.length ? data.staff.map((s) => el("tr", {},
        el("td", {}, s.name), el("td", {}, s.steamId), el("td", {}, s.role),
        el("td", { class: "muted" }, s.permissions.map((p) => labels[p] || p).join("; ")),
        el("td", {}, String(hours.get(s.steamId) || 0)),
        el("td", {}, el("button", { class: "ghost", onclick: async () => {
          try { await api(`/api/console/staff/${s.steamId}/remove`, { method: "POST", body: {} }); say($("team-msg"), "Removed.", true); await load(); }
          catch (e) { say($("team-msg"), e.message); }
        } }, "Remove")))) : [el("tr", {}, el("td", { colspan: 6, class: "muted" }, "No staff yet."))]));
    }
    if (me.owner || me.permissions.includes("audit.view")) {
      const log = await api("/api/console/audit?limit=100");
      $("audit").replaceChildren(...(log.entries.length ? log.entries.map((a) => el("tr", {},
        el("td", {}, when(a.at)), el("td", {}, a.actor + " (" + a.role + ")"), el("td", {}, a.action),
        el("td", {}, a.target || ""), el("td", { class: "muted" }, a.detail || ""))) : [el("tr", {}, el("td", { colspan: 5, class: "muted" }, "Nothing logged yet."))]));
    }
  }

  $("duty-btn").addEventListener("click", async () => {
    try { renderDuty(await api("/api/console/duty", { method: "POST", body: { on: !$("duty-btn").dataset.on } })); }
    catch (e) { say($("duty-msg"), e.message); }
  });
  $("add").role.addEventListener("change", (e) => $("custom").classList.toggle("hidden", e.target.value !== "custom"));
  $("add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const permissions = [...document.querySelectorAll("#perm-boxes input:checked")].map((i) => i.value);
    try {
      await api("/api/console/staff", { method: "POST", body: { steamId: f.steamId.value.trim(), name: f.name.value, role: f.role.value, permissions } });
      say($("team-msg"), "Saved.", true); f.reset(); $("custom").classList.add("hidden"); await load();
    } catch (err) { say($("team-msg"), err.message); }
  });

  api("/api/console/me").then((m) => {
    me = m;
    labels = m.permissionLabels;
    $("team-panel").hidden = !m.owner;
    $("audit-panel").hidden = !(m.owner || m.permissions.includes("audit.view"));
    $("perm-boxes").replaceChildren(...Object.entries(labels).map(([k, v]) =>
      el("label", { style: "flex-direction:row;align-items:center;gap:6px" }, el("input", { type: "checkbox", value: k }), v)));
    return load();
  }).catch((e) => say($("duty-msg"), e.message));
})();

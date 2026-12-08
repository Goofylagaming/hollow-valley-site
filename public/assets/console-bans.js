(() => {
  "use strict";
  const { api, el, when, say } = window.HVConsole;
  const $ = (id) => document.getElementById(id);
  let me = null;
  let current = null;

  const can = (p) => me && (me.owner || me.permissions.includes(p));
  const until = (b) => (b.permanent ? "Permanent" : when(b.expiresAt));

  function liftButton(ban) {
    if (!ban.active || !can("bans.manage")) return "";
    return el("button", { class: "ghost", onclick: async () => {
      const why = $("record-msg");
      try { await api(`/api/console/bans/${ban.id}/lift`, { method: "POST", body: { reason: "Lifted from the console" } }); say(why, "Ban lifted.", true); await refresh(); }
      catch (e) { say(why, e.message); }
    } }, "Lift");
  }

  async function loadRecord(steamId) {
    const rec = await api(`/api/console/bans/player/${steamId}`);
    current = rec;
    $("record").classList.remove("hidden");
    const ban = rec.activeBan;
    $("record-summary").textContent = `${steamId}: ${rec.activeStrikes} active strike(s). ` + (ban ? `Banned (${until(ban)}): ${ban.reason}` : "Not banned.");
    $("strikes").replaceChildren(...(rec.strikes.length ? rec.strikes.map((s) => el("tr", {},
      el("td", {}, when(s.createdAt)), el("td", {}, s.reason), el("td", {}, s.createdBy),
      el("td", {}, s.active ? when(s.expiresAt) : (s.removedAt ? "Removed" : "Expired")),
      el("td", {}, s.active && can("strikes.manage") ? el("button", { class: "ghost", onclick: async () => {
        try { await api(`/api/console/strikes/${s.id}/remove`, { method: "POST", body: {} }); await refresh(); }
        catch (e) { say($("record-msg"), e.message); }
      } }, "Remove") : ""))) : [el("tr", {}, el("td", { colspan: 5, class: "muted" }, "No strikes."))]));
    $("history").replaceChildren(...(rec.bans.length ? rec.bans.map((b) => el("tr", {},
      el("td", {}, when(b.createdAt)), el("td", {}, until(b)), el("td", {}, b.reason), el("td", {}, b.source === "strikes" ? "Strikes" : b.createdBy),
      el("td", {}, el("span", { class: "tag " + (b.active ? "bad" : "") }, b.active ? "Active" : (b.liftedAt ? "Lifted" : "Ended"))),
      el("td", {}, liftButton(b)))) : [el("tr", {}, el("td", { colspan: 6, class: "muted" }, "No bans."))]));
  }

  async function loadActive() {
    const data = await api("/api/console/bans");
    $("off-note").classList.toggle("hidden", data.enabled);
    $("ladder").textContent = "Strikes last " + data.config.strikeExpiryDays + " days. Automatic bans: " +
      data.config.ladder.map((s) => `${s.strikes} strikes = ${s.minutes === 0 ? "permanent" : (s.minutes >= 1440 ? s.minutes / 1440 + " day(s)" : s.minutes + " min")}`).join(", ") + ".";
    $("active").replaceChildren(...(data.bans.length ? data.bans.map((b) => el("tr", {},
      el("td", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); $("lookup").steamId.value = b.steamId; loadRecord(b.steamId); } }, b.playerName || b.steamId)),
      el("td", {}, b.reason), el("td", {}, until(b)), el("td", {}, b.source === "strikes" ? "Strikes" : b.createdBy),
      el("td", {}, liftButton(b)))) : [el("tr", {}, el("td", { colspan: 5, class: "muted" }, "Nobody is banned."))]));
  }

  async function refresh() {
    await loadActive();
    if (current) await loadRecord(current.steamId);
  }

  $("lookup").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await loadRecord(e.target.steamId.value.trim()); } catch (err) { say($("record-msg"), err.message); }
  });
  $("strike-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/console/strikes", { method: "POST", body: { steamId: current.steamId, reason: e.target.reason.value } });
      say($("record-msg"), r.autoBan ? `Strike given. That is ${r.activeStrikes} active strikes, so a ban was added.` : `Strike given (${r.activeStrikes} active).`, true);
      e.target.reset(); await refresh();
    } catch (err) { say($("record-msg"), err.message); }
  });
  $("ban-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/console/bans", { method: "POST", body: { steamId: current.steamId, reason: e.target.reason.value, minutes: Number(e.target.minutes.value) } });
      say($("record-msg"), r.kickQueued ? "Banned. They are online, so a kick was sent." : "Banned. They will be kicked if they join.", true);
      e.target.reset(); await refresh();
    } catch (err) { say($("record-msg"), err.message); }
  });

  api("/api/console/me").then((m) => {
    me = m;
    document.querySelectorAll("[data-perm]").forEach((n) => n.classList.toggle("hidden", !can(n.dataset.perm)));
    return loadActive();
  }).catch((e) => say($("record-msg"), e.message));
})();
